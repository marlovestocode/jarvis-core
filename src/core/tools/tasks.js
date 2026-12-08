// task_run and task_control: the model plans a multi-step job as a stored task and steers it later.
// Both return the runner's text; a NEEDS_OK question passes through untouched so the orchestrator asks it.
const ACTIONS = ['status', 'pause', 'resume', 'cancel', 'replan'];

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
    description: 'Run a multi-step job as a saved task (max 12 steps). It runs in the background: this returns at once and JARVIS announces when it is done, failed or needs a yes, so just say it started. steps: [{tool,args,expect?}]; ids are s1, s2... in order. A later step may use an earlier result in args: {"$ref":"s1"} or {"$ref":"s1","pick":"a.b[0]"} (JSON path), or {"$ref":"s1","after":"Total:"} (text after that marker to the end of its line). Do not write regexes. expect is optional, one of: nonEmpty, contains, startsWith.',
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

  return [taskRun, taskControl];
}

module.exports = { createTaskTools };
