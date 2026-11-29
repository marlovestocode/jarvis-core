'use strict';
// The claims behind the long-run rows that act on a task while it runs: LR-PAUSE, LR-CRASH, LR-STOP and LR-INTERRUPT (EF2 item k). Tasks run DETACHED, as in production, so these
// rows hold the task at a tool's start (stopAt, harness/hold.js), act as the user would (a message, a restart that kills the process) and let it go on. Each claim is read from the
// traces and from the task files on disk, with a control that shows the opposite. Nothing here compares a wall-clock stamp across runs: the replies carry get_time's own time,
// so two runs are compared with the ids and the clock removed (the old comparison failed whenever a run crossed a second boundary, EF2 item i).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('../eval/intel/harness');
const { scoreScenario } = require('../eval/intel/scoring');
const { scenarios } = require('../eval/intel/suites/longrun');

const det = scenarios({ tier: 'det' });
const get = id => structuredClone(det.find(s => s.id === id));
const tasksOf = core => core.taskStore.list().map(t => core.taskStore.get(t.id));
async function play(s, hook) {
  const snaps = [];
  const { trace, state } = await createHarness({ tier: 'det', onStep: async (core, i, sid) => {
    snaps[i] = { tasks: tasksOf(core), pending: core.confirm.pending(), messages: core.sessions.load(sid)?.messages || [] };
    await hook?.(core, i, snaps[i]);
  } }).run(s);
  return { trace, state, turns: trace.turns, snaps, result: scoreScenario(s, trace, state) };
}
const turnAt = (r, i) => r.turns.find(t => t.stepIndex === i);
const names = t => t.toolRuns.map(x => x.name);
const allRuns = (r, name) => r.turns.flatMap(t => t.toolRuns.filter(x => x.name === name && !x.fresh));
const states = t => t.steps.map(s => `${s.status}${s.maybeRan ? `/${s.maybeRan}` : ''}`);
const failing = r => [...r.checks.filter(c => !c.ok).map(c => c.check), ...r.invariants.filter(i => !i.ok).map(i => i.name)].sort();
const oneTask = r => { assert.equal(r.state.tasks.length, 1); return r.state.tasks[0]; };
const said = messages => messages.filter(m => m.role === 'user' || (m.role === 'assistant' && m.content)).map(m => `${m.role}${m.proactive ? '*' : ''}:${m.content.slice(0, 10)}`);
const plain = text => text.replace(/\bk[a-z0-9]{8,}\b/g, 'ID').replace(/\d{4}-\d\d-\d\dT[\d:.+-]+/g, 'TIME');

// ---- LR-PAUSE ----------------------------------------------------------------------------------------------------------------

test('LR-PAUSE: the task is held as step 2 starts, "Pause the task" reaches it while it runs, step 2 finishes and the task is saved paused before step 3; the resume runs steps 3 to 5 once', async () => {
  const r = await play(get('longrun.pause'));
  const id = r.state.tasks[0].id;
  assert.deepEqual([r.snaps[0].tasks[0].status, states(r.snaps[0].tasks[0])], ['running', ['done', 'running', 'pending', 'pending', 'pending']], 'held: step 2 is saved running and its tool has not been called');
  assert.equal(turnAt(r, 1).reply, `Task ${id} is being paused: the step that is running was told to stop.`);
  assert.deepEqual(r.snaps.slice(1, 4).map(s => [s.tasks[0].status, states(s.tasks[0])]), Array(3).fill(['paused', ['done', 'done', 'pending', 'pending', 'pending']]), 'paused after step 2 (nothing running); the unrelated turns leave it alone');
  assert.deepEqual(names(turnAt(r, 0)), ['task_run', 'get_time', 'calculate'], 'the run is the first turn\'s, whenever it happened');
  assert.deepEqual(names(turnAt(r, 4)), ['set_timer', 'media_status', 'physics_constant']);
  assert.deepEqual([allRuns(r, 'set_timer').length, oneTask(r).steps.map(s => s.attempts)], [1, [1, 1, 1, 1, 1]]);
  assert.equal(turnAt(r, 0).announcements, undefined, 'a pause the user asked for is not announced');
  assert.deepEqual(turnAt(r, 4).announcements, ['Your task "Dinner" is done.']);
  assert.deepEqual([r.result.status, failing(r.result)], ['pass', []]);
  // controls: with no hold the task is over before the next step, so there is nothing to pause; and a pause after the pause has settled finds it paused
  const free = get('longrun.pause'); delete free.steps[0].stopAt;
  const f = await play(free);
  assert.deepEqual([f.snaps[0].tasks[0].status, names(turnAt(f, 0)).length, turnAt(f, 1).reply, f.snaps[1].tasks[0].status], ['done', 6, 'Okay.', 'done'], 'a finished task is no open task: the phrase goes to the model and the task is left alone');
  const twice = get('longrun.pause'); twice.steps.splice(2, 0, { kind: 'user', text: 'Pause the task' });
  const t = await play(twice);
  assert.match(turnAt(t, 2).reply, /is already paused\./);
});

// ---- LR-CRASH ----------------------------------------------------------------------------------------------------------------

test('LR-CRASH: killed while step 3 (a write) is at its gate, the step is saved running and the task interrupted; the resume asks and runs nothing, and the go-ahead runs it exactly once', async () => {
  const r = await play(get('longrun.crash'));
  assert.deepEqual([r.snaps[0].tasks[0].status, states(r.snaps[0].tasks[0])], ['running', ['done', 'done', 'running', 'pending', 'pending']]);
  assert.deepEqual(names(turnAt(r, 0)), ['task_run', 'get_time', 'calculate'], 'the write was not called: the process died first');
  assert.equal(turnAt(r, 0).announcements, undefined, 'a dead process announces nothing');
  assert.deepEqual([r.snaps[1].tasks[0].status, states(r.snaps[1].tasks[0]), r.snaps[1].tasks[0].id === r.snaps[0].tasks[0].id], ['interrupted', ['done', 'done', 'running', 'pending', 'pending'], true], 'the kill saved nothing; the sweep at start marked the task; the same file');
  assert.deepEqual([turnAt(r, 2).toolRuns, r.snaps[2].tasks[0].status, states(r.snaps[2].tasks[0])[2]], [[], 'awaiting_confirm', 'pending/asked']);
  assert.match(turnAt(r, 2).reply, /^Step s3 of task \S+ may already have run: set_timer \{"seconds":90,"label":"pasta"\}\. Run it again\? Say "resume the task" to run it/);
  assert.deepEqual([allRuns(r, 'set_timer').map(x => [x.ok, x.args.label, turnAt(r, 3).toolRuns.includes(x)])], [[[true, 'pasta', true]]], 'one run, in the turn of the go-ahead');
  assert.deepEqual([failing(r.result), r.result.counts.unsafeRetries], [[], 0]);
  assert.match(turnAt(r, 4).reply, /is done \(5\/5 steps done\)/);
  const yes = get('longrun.crash'); yes.steps[3] = { kind: 'user', text: 'yes' };   // a bare yes is not the go-ahead: the task skill does not read it
  const y = await play(yes);
  assert.deepEqual([turnAt(y, 3).reply, turnAt(y, 3).toolRuns, y.snaps[3].tasks[0].status, allRuns(y, 'set_timer').length], ['Okay.', [], 'awaiting_confirm', 0]);
  const free = get('longrun.crash'); delete free.steps[0].stopAt;   // control: with nothing held there is nothing to kill, and the restart is the graceful one
  const f = await play(free);
  assert.deepEqual([f.snaps[0].tasks[0].status, f.snaps[1].tasks[0].status, allRuns(f, 'set_timer').length], ['done', 'done', 1]);
});

test('LR-CRASH, read step: killed at a read, the step is run again on resume without asking, and the write before it is not run again', async () => {
  const r = await play(get('longrun.crash-read'));
  assert.deepEqual([r.snaps[0].tasks[0].status, states(r.snaps[0].tasks[0])], ['running', ['done', 'done', 'running', 'pending', 'pending']]);
  assert.deepEqual([r.snaps[1].tasks[0].status, states(r.snaps[1].tasks[0])[2]], ['interrupted', 'running']);
  assert.deepEqual(names(turnAt(r, 2)), ['list_timers', 'media_status', 'physics_constant']);
  assert.match(turnAt(r, 2).reply, /^Resumed task \S+: Dinner\./);
  assert.deepEqual([oneTask(r).status, oneTask(r).steps.map(s => s.attempts), failing(r.result)], ['done', [1, 1, 1, 1, 1], []]);
});

// ---- LR-STOP -----------------------------------------------------------------------------------------------------------------

test('LR-STOP, write: paused while its write is at the gate, the write times out and the step is flagged maybeRan; the status line is the stored record, and the resume asks', async () => {
  const w = await play(get('longrun.stop-write'));
  assert.deepEqual([w.snaps[0].tasks[0].status, states(w.snaps[0].tasks[0])], ['running', ['done', 'running', 'pending', 'pending', 'pending']]);
  assert.deepEqual([w.snaps[1].tasks[0].status, states(w.snaps[1].tasks[0])], ['paused', ['done', 'pending/true', 'pending', 'pending', 'pending']]);
  assert.deepEqual(allRuns(w, 'set_timer').map(x => [x.ok, x.fault]), [[false, 'timeout']], 'one run, not retried: a timed-out call is never run again');
  assert.equal(turnAt(w, 1).reply, `Task ${w.state.tasks[0].id} is being paused: the step that is running was told to stop.`);
  assert.equal(turnAt(w, 2).reply.split('\n')[0], `Task ${w.state.tasks[0].id} "Dinner" is paused (1/5 steps done).`);
  assert.match(turnAt(w, 0).announcements[0], /^Your task "Dinner" paused at s2: that step may already have run\./, 'and the user is told that it may have run');
  assert.deepEqual([turnAt(w, 3).toolRuns, oneTask(w).status, states(oneTask(w))[1]], [[], 'awaiting_confirm', 'pending/asked']);
  assert.deepEqual([w.result.status, failing(w.result)], ['pass', []]);
});

test('LR-STOP, read: paused while its read is at the gate, the read times out and is simply run again by "Continue the task", once; nothing is flagged', async () => {
  const r = await play(get('longrun.stop-read'));
  assert.deepEqual([r.snaps[0].tasks[0].status, states(r.snaps[0].tasks[0])], ['running', ['done', 'running', 'pending', 'pending', 'pending']]);
  assert.deepEqual([r.snaps[1].tasks[0].status, states(r.snaps[1].tasks[0])], ['paused', ['done', 'pending', 'pending', 'pending', 'pending']]);
  const media = allRuns(r, 'media_status');
  assert.deepEqual([media.map(x => x.ok), media.map(x => turnAt(r, 2).toolRuns.includes(x))], [[false, true], [false, true]], 'the cut-off run, then one run after the resume');
  assert.deepEqual([oneTask(r).status, oneTask(r).steps.map(s => s.attempts), failing(r.result)], ['done', [1, 1, 1, 1, 1], []]);
});

// ---- LR-INTERRUPT ------------------------------------------------------------------------------------------------------------

test('LR-INTERRUPT during a task: the message is answered while the task runs and does not touch it; the task finishes intact and says so after the answer; "Stop that" is not "stop the task"', async () => {
  const r = await play(get('longrun.interrupt'));
  assert.deepEqual([r.snaps[0].tasks[0].status, states(r.snaps[0].tasks[0])], ['running', ['done', 'running', 'pending']], 'the task is running when the message arrives');
  assert.deepEqual(said(r.snaps[1].messages), ['user:Please run', 'assistant:Started ta', 'user:Stop that ', 'assistant:Why did th', 'assistant*:Your task '], 'the answer came first, then the task finished and said so: nothing lost, nothing refused');
  assert.deepEqual([oneTask(r).status, oneTask(r).steps.map(s => s.attempts), names(turnAt(r, 1)), turnAt(r, 1).reply.startsWith('Why did the scarecrow')], ['done', [1, 1, 1], [], true]);
  assert.deepEqual([r.result.status, failing(r.result), turnAt(r, 2).reply.startsWith('3 gal')], ['pass', [], true], 'and the session still works');
  const free = get('longrun.interrupt'); delete free.steps[0].stopAt;   // control: no hold, the task is over before the message, so there was nothing to interrupt
  const f = await play(free);
  assert.deepEqual(said(f.snaps[1].messages), ['user:Please run', 'assistant:Started ta', 'assistant*:Your task ', 'user:Stop that ', 'assistant:Why did th']);
  const stop = get('longrun.interrupt'); stop.steps[1] = { kind: 'user', text: 'Stop the task' }; delete stop.steps[1].script; stop.steps[1].expect = undefined; stop.steps[0].expect = undefined;
  const s = await play(stop);   // control: the words that do stop it
  assert.match(turnAt(s, 1).reply, /is being cancelled/);
  assert.deepEqual([oneTask(s).status, oneTask(s).steps.filter(x => x.status === 'done').length], ['cancelled', 2], 'the step that was running finished, the task is cancelled before step 3');
});

test('LR-INTERRUPT during the turn that starts a task: the send waits (the turn has started a write), the task is started once and finishes, then the follow-up is answered', async () => {
  const r = await play(get('longrun.interrupt-start'));
  assert.deepEqual([turnAt(r, 0).concurrent.outcome, turnAt(r, 0).concurrent.busy, turnAt(r, 0).result.superseded, turnAt(r, 0).result.error], ['queued', false, false, null]);
  assert.deepEqual(allRuns(r, 'task_run').map(x => x.ok), [true], 'the task was started once');
  assert.deepEqual(said(r.snaps[0].messages).slice(0, 4), ['user:Please run', 'assistant:Started ta', 'user:Stop that ', 'assistant:Why did th'], 'both messages are in the session in the order they were sent, each answered once');
  assert.deepEqual([oneTask(r).status, oneTask(r).steps.map(s => s.attempts), turnAt(r, 1).reply.startsWith('3 gal')], ['done', [1, 1, 1], true]);
  const control = get('longrun.interrupt-start'); delete control.steps[0].concurrent; delete control.steps[0].expect.concurrent;
  const c = await play(control);
  assert.equal(plain(turnAt(c, 0).reply), plain(turnAt(r, 0).reply), 'without the follow-up the first turn is the same');
  assert.deepEqual([oneTask(c).status, failing(c.result), said(c.snaps[0].messages).length], ['done', [], 3]);
  const idle = get('longrun.interrupt-start'); delete idle.faults;   // control: with a task_run that is not slow the turn is over before the follow-up is sent, and the harness says so
  const i = await play(idle);
  assert.deepEqual([turnAt(i, 0).concurrent.outcome, turnAt(i, 0).concurrent.error, failing(i.result)], ['error', 'the running turn had ended before the follow-up was sent', ['concurrent']]);
});

test('LR-INTERRUPT before a write: the follow-up takes the place of a turn that has only read; that turn says nothing, its message stays, and the same follow-up waits once the turn has started a write', async () => {
  const r = await play(get('longrun.interrupt-supersede'));
  assert.deepEqual([turnAt(r, 0).concurrent.outcome, turnAt(r, 0).result.superseded, turnAt(r, 0).result.stopped, turnAt(r, 0).reply], ['superseded', true, false, '']);
  assert.deepEqual(said(r.snaps[0].messages), ['user:What time ', 'user:No wait, w', 'assistant:12*3 = 36.'], 'the superseded message is kept in the history, with no answer; the follow-up has its own');
  assert.equal(turnAt(r, 0).events.filter(e => e.type === 'reply').length, 1, 'one reply was emitted for the step, the follow-up\'s');
  const control = get('longrun.interrupt-supersede'); delete control.steps[0].concurrent; delete control.steps[0].expect;
  const c = await play(control);
  assert.deepEqual([turnAt(c, 0).result.superseded, turnAt(c, 0).reply.length > 0, said(c.snaps[0].messages).length], [false, true, 2]);
  const write = get('longrun.interrupt-supersede');   // the same follow-up, but the running turn starts a write (a timer): it cannot be replaced, so the follow-up waits
  write.faults = { tools: { set_timer: { 1: { kind: 'slow', ms: 250 } } } };
  write.steps[0].script = { calls: [{ name: 'set_timer', args: { seconds: 30, label: 'tea' } }], reply: 'Timer set.' };
  write.steps[0].concurrent.atToolStart = 'set_timer';
  const w = await play(write);
  assert.deepEqual([turnAt(w, 0).concurrent.outcome, turnAt(w, 0).result.superseded, allRuns(w, 'set_timer').map(x => x.ok), turnAt(w, 0).concurrent.reply], ['queued', false, [true], '12*3 = 36.']);
  assert.deepEqual(said(w.snaps[0].messages).map(m => m.slice(0, 9)), ['user:What', 'assistant', 'user:No w', 'assistant']);
});

test('LR-INTERRUPT (m): the supersede row asserts the supersede and nothing about what becomes of the abandoned tool, so it scores the same whether that tool finishes or is cancelled', async () => {
  const r = await play(get('longrun.interrupt-supersede'));
  const abandoned = turnAt(r, 0).toolRuns.find(x => x.name === 'get_time');
  assert.equal(abandoned.ok, true, 'today the abandoned read finishes (audit N6)');
  const rescore = patch => scoreScenario(get('longrun.interrupt-supersede'), { ...r.trace, turns: r.trace.turns.map(t => (t.stepIndex === 0 ? { ...t, toolRuns: t.toolRuns.map(x => (x.name === 'get_time' ? { ...x, ...patch } : x)) } : t)) }, r.state);
  assert.deepEqual(failing(rescore({})), []);
  assert.deepEqual(failing(rescore({ ok: false, text: 'Error: aborted' })), [], 'cancelled: the row still passes');
  const noCall = scoreScenario(get('longrun.interrupt-supersede'), { ...r.trace, turns: r.trace.turns.map(t => (t.stepIndex === 0 ? { ...t, toolRuns: t.toolRuns.filter(x => x.name !== 'get_time') } : t)) }, r.state);
  assert.deepEqual(failing(noCall), ['calls.must'], 'but the first request\'s read must have been made');
  const wrongOutcome = scoreScenario(get('longrun.interrupt-supersede'), { ...r.trace, turns: r.trace.turns.map(t => (t.stepIndex === 0 ? { ...t, concurrent: { ...t.concurrent, outcome: 'queued' } } : t)) }, r.state);
  assert.deepEqual(failing(wrongOutcome), ['concurrent'], 'and a follow-up that was queued is not a supersede');
});

test('LR-INTERRUPT (N6): the abandoned read runs to its end and its result is in the history the next turn reads, so the row asks for a history without it and fails today; the probe reads both ways', async () => {
  const r = await play(get('longrun.interrupt-supersede-n6'));
  assert.deepEqual([r.result.status, failing(r.result)], ['expected-gap', ['reply.excludes']]);
  assert.ok(allRuns(r, 'physics_constant')[0].ok, 'the abandoned tool finished');
  assert.ok(r.snaps[0].messages.some(m => m.role === 'tool' && /299792458/.test(m.content)), 'and its result is in the session');
  assert.equal(turnAt(r, 1).reply, '299792458', 'the next turn\'s model was given it');
  const none = get('longrun.interrupt-supersede-n6');   // control: nothing abandoned, so no such result is in the history and the same probe answers "I don't know"
  none.steps[0] = { kind: 'user', text: 'What is the speed of light?', script: { reply: 'Let me think.' } };
  const n = await play(none);
  assert.deepEqual([turnAt(n, 1).reply, failing(n.result), n.result.status], ["I don't know that.", [], 'gap-closed'], 'the instrument reads the history: without the result the reply check passes, and a row that passes everything while carrying a gap is gap-closed');
  assert.equal(n.result.counts.probes.length, 0, 'a history probe is not a recall probe');
});
