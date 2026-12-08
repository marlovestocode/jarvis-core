// task_run and task_control: the model plans a multi-step job as a stored task and steers it later.
// Both return the runner's text; a NEEDS_OK question passes through untouched so the orchestrator asks it.
// phone_ask: a task step that borrows the owner's phone (a texted code, a photo, where he is, or his OK); the runner parks the task
// in awaiting_phone until he answers on the phone (docs/superpowers/specs/2026-12-08-phone-borrow-design.md).
const { NEEDS_PHONE } = require('../brain/guard');
const ACTIONS = ['status', 'pause', 'resume', 'cancel', 'replan'];
const PHONE_KINDS = ['code', 'photo', 'location', 'ok'];
/** @param {unknown} v @param {number} n */
const line = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

const STEPS = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      tool: { type: 'string' },
      args: { type: 'object' },
      label: { type: 'string', description: 'a few plain words the user sees for this step on their checklist, e.g. "Check Saturday\'s weather"' },
      expect: { type: 'object', description: 'optional check on the result, exactly one of: nonEmpty:true, contains:"text" (anywhere), startsWith:"text" (result begins with it). Prefer these. matches (regex) is refused if long or risky.' },
    },
    required: ['tool'],
  },
};

function createTaskTools({ runner }) {
  const taskRun = {
    name: 'task_run',
    hint: 'task_run: a job of several dependent tool calls that must survive a restart; give title and steps. Step ids are s1, s2 in order. task_control: status, pause, resume, cancel or replan it.',
    description: 'Run a multi-step job as a saved task (max 12 steps). It runs in the background: this returns at once and JARVIS announces when it is done, failed or needs a yes, so just say it started. steps: [{tool,args,expect?}]; ids are s1, s2... in order. A later step may use an earlier result in args: {"$ref":"s1"} or {"$ref":"s1","pick":"a.b[0]"} (JSON path), or {"$ref":"s1","after":"Total:"} (text after that marker to the end of its line). Do not write regexes. expect is optional, one of: nonEmpty, contains, startsWith. When a step needs something only the owner\'s phone has, add a phone_ask step before it: a site texts him a verification code (kind code), it needs a photo of something (kind photo), it needs where he is right now (kind location), or he should OK a risky next step (kind ok). The task waits until he answers on the phone, then later steps read the answer with {"$ref":"sN"} (the code, "lat,lon", or the photo\'s file path then a line "Shows: ...").',
    params: { type: 'object', properties: { title: { type: 'string' }, steps: STEPS }, required: ['title', 'steps'], additionalProperties: false },
    risk: 'safe',   // the steps themselves are checked by the tool runner
    timeoutMs: 30000,   // starts the task and returns; the run itself is not under this timer
    async run({ title, steps } = {}, ctx = {}) {
      // planned in the owner's phone chat: saved as a checklist on the phone's agent screen and run only after he taps Approve there
      const hold = ctx.turn?.channel === 'phone';
      const res = await runner.start({ title, steps, turn: ctx.turn, signal: ctx.signal, sessionId: ctx.sessionId, ...(hold ? { hold: true } : {}) });
      return res.text;
    },
  };

  const taskControl = {
    name: 'task_control',
    hint: 'task_control: status, pause, resume, cancel or replan a saved task; id is optional for status. After a failure, replan with new steps (ids s1, s2 in order, max 12) or cancel.',
    description: 'Control a saved task. action: status, pause, resume, cancel or replan. id is the task id (optional for status). replan needs steps [{tool,args,expect?}] to replace the failed step and the rest; refs look like {"$ref":"s1"}.',
    params: { type: 'object', properties: { id: { type: 'string' }, action: { type: 'string', enum: ACTIONS }, steps: STEPS }, required: ['action'], additionalProperties: false },
    risk: 'safe',
    timeoutMs: 30000,
    async run({ id, action, steps } = {}, ctx = {}) {
      // from the phone chat nothing starts a run: the owner's Approve tap on the agent screen does (phone server /api/task/approve)
      if (ctx.turn?.channel === 'phone' && (action === 'resume' || action === 'replan')) return 'From the phone, a task runs only when the owner taps Approve on its checklist in the Agent screen. Tell him that; for a failed task, plan a new one with task_run.';
      const opts = { turn: ctx.turn, signal: ctx.signal, sessionId: ctx.sessionId };
      let res;
      switch (action) {
        case 'status': res = runner.status(id, { turn: ctx.turn }); break;   // a tainted task's report taints this turn
        case 'pause': res = runner.pause(id); break;
        case 'cancel': res = runner.cancel(id); break;
        case 'resume': res = await runner.resume(id, opts); break;
        case 'replan':
          if (!Array.isArray(steps) || !steps.length) return 'Replan needs steps: the new steps for the failed step and the rest.';
          res = await runner.replan(id, steps, opts);
          break;
        default: return `Unknown action "${action}". Use one of: ${ACTIONS.join(', ')}.`;
      }
      return res.text;
    },
  };

  const phoneAsk = {
    name: 'phone_ask',
    hint: 'phone_ask: only as a step of task_run: asks the owner\'s phone for a texted code, a photo, its location or his OK; later steps read the answer with $ref.',
    description: 'Only as a step inside task_run. Asks the owner\'s phone for one thing and the task waits until he answers there with his fingerprint. kind: code (a verification code texted to him; from: the expected sender), photo (of: what to photograph), location (where the phone is now), ok (his OK before the next step). why: one plain sentence he sees as a quote. A later step reads the answer with {"$ref":"sN"}.',
    params: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: PHONE_KINDS },
        why: { type: 'string', description: 'one plain sentence, at most 160 characters' },
        from: { type: 'string', description: 'code only: the expected sender, at most 40 characters' },
        of: { type: 'string', description: 'photo only: what to photograph, at most 60 characters' },
      },
      required: ['kind', 'why'],
      additionalProperties: false,
    },
    risk: 'safe',
    effect: 'read',   // nothing changes on the PC: it only asks the owner's own phone, and nothing is read until he sends it
    timeoutMs: 5000,
    async run({ kind, why, from, of } = {}, ctx = {}) {
      // the runner calls a step with turnId = the task id and stepKey = taskId:stepId:n; a chat turn has no step key
      if (typeof ctx.stepKey !== 'string' || !ctx.turnId || !ctx.stepKey.startsWith(`${ctx.turnId}:`)) return 'phone_ask only works as a step of a task.';
      if (!PHONE_KINDS.includes(kind)) return `Error: kind must be one of ${PHONE_KINDS.join(', ')}.`;
      const w = line(why, 160);
      if (!w) return 'Error: why is needed: one plain sentence he sees on the phone.';
      const req = { kind, why: w };
      if (kind === 'code' && line(from, 40)) req.from = line(from, 40);
      if (kind === 'photo' && line(of, 60)) req.of = line(of, 60);
      return NEEDS_PHONE + JSON.stringify(req);
    },
  };

  return [taskRun, taskControl, phoneAsk];
}

module.exports = { createTaskTools };
