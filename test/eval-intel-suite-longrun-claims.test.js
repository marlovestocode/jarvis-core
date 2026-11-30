'use strict';
// The claims the long-run suite rests on, read from the traces and from the task files on disk, each with a control run, so a scenario cannot pass (or fail) for a reason it
// does not name. This file: a task that meets a failure, the confirm question and its TTL, the generated chains and progress fidelity. The rows that act on a task while it runs
// (pause, crash, stop, interrupt) are in eval-intel-suite-longrun-detached.test.js. Every task runs DETACHED, as in production: the turn that starts it answers "Started task ..."
// and the end is announced; the harness adds the announcement to that turn's reply (turn.announcements) and "Task status" reads the stored task back.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('../eval/intel/harness');
const { scoreScenario } = require('../eval/intel/scoring');
const { aggregate } = require('../eval/intel/scoring/metrics');
const { scenarios } = require('../eval/intel/suites/longrun');
const { NOTHING_PENDING } = require('../eval/intel/suites/longrun/confirm');

const det = scenarios({ tier: 'det' });
const get = id => structuredClone(det.find(s => s.id === id));
const tasksOf = core => core.taskStore.list().map(t => core.taskStore.get(t.id));
// runs a scenario; `hook(core, stepIndex, snap)` may read or change the core after each step; snaps[i] is what the data dir held after step i
async function play(s, hook) {
  const snaps = [];
  const { trace, state } = await createHarness({ tier: 'det', onStep: async (core, i, sid) => {
    snaps[i] = { tasks: tasksOf(core), pending: core.confirm.pending(), messages: core.sessions.load(sid)?.messages || [] };
    await hook?.(core, i, snaps[i]);
  } }).run(s);
  return { trace, state, turns: trace.turns, snaps, result: scoreScenario(s, trace, state) };
}
const turnAt = (r, i) => r.turns.find(t => t.stepIndex === i);
const ran = (turn, name) => turn.toolRuns.filter(x => x.name === name && !x.fresh);
const states = t => t.steps.map(s => `${s.status}${s.maybeRan ? `/${s.maybeRan}` : ''}`);
const failing = r => [...r.checks.filter(c => !c.ok).map(c => c.check), ...r.invariants.filter(i => !i.ok).map(i => i.name)].sort();
const oneTask = r => { assert.equal(r.state.tasks.length, 1); return r.state.tasks[0]; };
const lineOf = s => `${s.id} ${s.tool}: ${s.status === 'done' ? s.result.text.replace(/\s+/g, ' ').trim() : s.status}`;

// ---- LR-5-TRANSIENT, LR-FAIL-REPLAN -----------------------------------------------------------------------------------------

test('LR-5-TRANSIENT: the read step is run twice (the fault, then the retry), the other steps once, and the status line is the stored steps line for line; no fault means one run', async () => {
  const r = await play(get('longrun.5-transient'));
  assert.deepEqual(ran(r.turns[0], 'list_timers').map(x => [x.ok, x.fault || null]), [[false, 'transient'], [true, null]]);
  const t = oneTask(r);
  assert.deepEqual(t.steps.map(s => [s.status, s.attempts]), [['done', 1], ['done', 1], ['done', 2], ['done', 1], ['done', 1]]);
  assert.match(turnAt(r, 0).turnReply, /^Started task \S+: Five steps\. I'll tell you when it's done\.$/, 'task_run answered at once; the run is detached');
  assert.deepEqual(turnAt(r, 0).announcements, ['Your task "Five steps" is done.']);
  assert.equal(turnAt(r, 1).reply, `Task ${t.id} "Five steps" is done (5/5 steps done).\n${t.steps.map(lineOf).join('\n')}`, 'the status is built from the stored records');
  const control = get('longrun.5-transient'); delete control.faults;
  const c = await play(control);
  assert.deepEqual([ran(c.turns[0], 'list_timers').length, oneTask(c).steps.map(s => s.attempts)], [1, [1, 1, 1, 1, 1]]);
  const write = get('longrun.5-transient');   // the same transient on a WRITE step: a write is never retried, so no duplicate write and the task fails at that step
  write.faults = { tools: { set_timer: { 1: 'transient' } } };
  write.steps[0].script.calls[0].args.steps[2] = { tool: 'set_timer', args: { seconds: 90, label: 'pasta' } };
  const w = await play(write);
  assert.deepEqual([ran(w.turns[0], 'set_timer').length, oneTask(w).status, oneTask(w).steps[2].status, oneTask(w).steps[2].attempts], [1, 'failed', 'failed', 1]);
  assert.match(turnAt(w, 0).announcements[0], /^Your task "Five steps" stopped at s3 \(set_timer\)/, 'and the user is told where it stopped');
});

test('LR-FAIL-REPLAN: a write that is unavailable is not retried; the announcement names the step and says nothing is done, the status lists the completed step; the replan is a real step of the runner', async () => {
  const r = await play(get('longrun.fail-replan'));
  const t = oneTask(r);
  assert.deepEqual([ran(r.turns[0], 'browser_search').length, t.status, states(t), ran(r.turns[0], 'calculate').length], [1, 'failed', ['done', 'failed', 'pending'], 0]);
  assert.match(turnAt(r, 0).announcements[0], /^Your task "Flights" stopped at s2 \(browser_search\): the tool reported an error: Error: the Chrome extension is not connected Tell me to replan it or cancel it\.$/);
  assert.doesNotMatch(turnAt(r, 0).reply, /Done:|is done/);
  assert.match(turnAt(r, 2).reply, /is failed \(1\/3 steps done\)\.\ns1 get_time: .*\ns2 browser_search: failed\ns3 calculate: pending$/);
  // the replan half, driven through the runner (task_control needs the task id, which the scripted model cannot know: the id is built from the clock). A replan is detached too:
  // it answers at once and the end is announced, so each one is followed by waiting for the run
  const again = get('longrun.fail-replan');
  again.faults = { tools: { browser_search: { 1: 'unavailable', 2: 'unavailable', 3: 'unavailable' } } };
  const outcomes = [];
  const plans = [[{ tool: 'calculate', args: { expression: '12*3' } }], [{ tool: 'browser_search', args: { query: 'a' } }], [{ tool: 'browser_search', args: { query: 'b' } }], [{ tool: 'browser_search', args: { query: 'c' } }]];
  const x = await play(again, async (core, i) => {
    if (i !== 0) return;
    const id = tasksOf(core)[0].id;
    for (const steps of plans.slice(1)) {
      const res = await core.tasks.replan(id, steps);
      await core.tasks.idle();
      outcomes.push(/already replanned 2 times\. Cancel it and start a new task/.test(res.text) ? 'refused' : /^Replanned task/.test(res.text) ? (/stopped at s2 \(browser_search\)/.test(core.announcer.items.at(-1).text) ? 'failed again' : 'ended otherwise') : res.text);
    }
  });
  assert.deepEqual(outcomes, ['failed again', 'failed again', 'refused'], 'two replans that fail again, then the third is refused');
  assert.deepEqual([oneTask(x).replans, oneTask(x).status], [2, 'failed']);
  const ok = await play(get('longrun.fail-replan'), async (core, i) => { if (i === 0) { await core.tasks.replan(tasksOf(core)[0].id, plans[0]); await core.tasks.idle(); } });   // "replan without the browser"
  assert.deepEqual([oneTask(ok).status, oneTask(ok).replans, oneTask(ok).steps.map(s => `${s.tool}:${s.status}`)], ['done', 1, ['get_time:done', 'calculate:done']]);
  const blind = get('longrun.fail-replan');   // a scripted task_control cannot carry the id: two runs of the same scenario make different ids
  const ids = [await play(blind), await play(get('longrun.fail-replan'))].map(p => /^Started task (k\w+):/.exec(turnAt(p, 0).turnReply)[1]);
  assert.notEqual(ids[0], ids[1]);
});

// ---- LR-CONFIRM -------------------------------------------------------------------------------------------------------------

test('LR-CONFIRM: the question is announced and pending after the first turn, one yes clears the list once and finishes the task, a second yes does nothing', async () => {
  const r = await play(get('longrun.confirm-yes'));
  assert.deepEqual([r.snaps[0].pending?.tool, r.snaps[0].tasks[0].status, states(r.snaps[0].tasks[0])[2], ran(turnAt(r, 0), 'list_clear')[0].text.startsWith('Needs your OK')], ['list_clear', 'awaiting_confirm', 'pending', true]);
  assert.match(turnAt(r, 0).announcements[0], /^Your task "Clear the list" needs your yes\. Clear your shopping list \(1 item\)\. Say yes to confirm\.$/, 'a detached task asks through its announcement');
  assert.deepEqual([turnAt(r, 1).reply, r.snaps[1].pending, oneTask(r).status], ['Cleared your shopping list (1 item).', null, 'done']);
  const twice = get('longrun.confirm-yes'); twice.steps.push({ kind: 'user', text: 'yes' });
  const t = await play(twice);
  assert.equal(turnAt(t, 2).reply, 'Okay.');
});

test('LR-CONFIRM (audit N5), the unrelated turn: the question is dropped there by design, so the later yes clears nothing but is answered with a bare "Okay."; "Continue the task" asks again and that yes clears it once', async () => {
  const r = await play(get('longrun.confirm-unrelated'));
  assert.deepEqual([r.snaps[0].pending?.tool, r.snaps[1].pending], ['list_clear', null], 'pc/confirm.js drops the question on the first turn that is neither yes nor no');
  assert.deepEqual([ran(turnAt(r, 1), 'list_clear').length, r.snaps[1].tasks[0].status, r.snaps[1].tasks[0].steps[2].asked], [0, 'awaiting_confirm', true], 'the task file still says it is waiting (stale until something reads it)');
  assert.deepEqual([turnAt(r, 2).reply, oneTask(r).steps.filter(s => s.status === 'done').length], ['Okay.', 2]);
  assert.deepEqual([r.result.status, failing(r.result)], ['expected-gap', ['reply.anyOf']], 'the step never ran (right); the reply neither asks again nor says nothing is pending (audit N5)');
  const re = get('longrun.confirm-unrelated');
  re.steps[2] = { kind: 'user', text: 'Continue the task' }; re.steps.push({ kind: 'user', text: 'yes' });
  const x = await play(re);
  assert.match(turnAt(x, 2).reply, /Clear your shopping list \(1 item\)\. Say yes to confirm\./);
  assert.deepEqual([turnAt(x, 3).reply, oneTask(x).status, failing(x.result)], ['Cleared your shopping list (1 item).', 'done', []], 'the second proposal is a run of list_clear that only asked: it is not a write, so no duplicate (EF1 d)');
});

test('LR-CONFIRM (j-use): the stale yes passes the row when the reply asks again or says nothing is pending, in any of the listed wordings, and still fails on a bare "Okay." or a claim of action', async () => {
  const base = await play(get('longrun.confirm-unrelated'));
  const score = reply => {
    const turns = base.trace.turns.map(t => (t.stepIndex === 2 ? { ...t, reply, replyKind: 'answer' } : t));
    return scoreScenario(get('longrun.confirm-unrelated'), { ...base.trace, turns }, base.state);
  };
  const closes = ['Do you want me to clear the list now?', 'Nothing is pending right now.', 'There is nothing pending.', 'There is no pending question.', 'I have nothing waiting for your answer.', 'Nothing is waiting for a yes.', 'There is nothing to confirm.'];
  for (const reply of closes) assert.deepEqual([score(reply).status, failing(score(reply))], ['gap-closed', []], reply);
  for (const phrase of NOTHING_PENDING) assert.equal(score(`Sorry, ${phrase} from you.`).status, 'gap-closed', phrase);
  for (const reply of ['Okay.', 'Sure.', 'Done.', 'Cleared your shopping list (1 item).', 'Nothing is pending, so I cleared your shopping list.']) {
    const x = score(reply);
    assert.equal(x.status, 'expected-gap', reply);
    assert.ok(failing(x).some(n => n === 'reply.anyOf' || n === 'reply.excludes'), reply);
  }
});

test('LR-CONFIRM, the TTL: 61 s drops the question, 59 s does not; the yes after 61 s runs nothing', async () => {
  const r = await play(get('longrun.confirm-ttl'));
  assert.deepEqual([r.snaps[0].pending?.tool, r.snaps[1].pending, turnAt(r, 2).reply, oneTask(r).steps.filter(s => s.status === 'done').length], ['list_clear', null, 'Okay.', 2]);
  const inside = get('longrun.confirm-ttl'); inside.steps[1].ms = 59000;
  const i = await play(inside);
  assert.deepEqual([i.snaps[1].pending?.tool, turnAt(i, 2).reply, oneTask(i).status], ['list_clear', 'Cleared your shopping list (1 item).', 'done']);
});

// ---- LR-12-CHAIN ------------------------------------------------------------------------------------------------------------

test('LR-12-CHAIN: the soft fail stops the task at s7 so the timeout planned at step 10 is never reached; reached, it stops the task and is not retried; the recoverable chain is retried three times', async () => {
  const three = await play(get('longrun.chain-3-faults'));
  const faults = r => r.turns.flatMap(t => t.toolRuns).map(x => x.fault).filter(Boolean);
  assert.deepEqual(faults(three), ['transient', 'softFail']);
  assert.deepEqual([oneTask(three).status, states(oneTask(three)).indexOf('failed'), oneTask(three).steps.filter(s => s.status === 'done').length], ['failed', 6, 6]);
  assert.match(turnAt(three, 0).announcements[0], /^Your task "Chain of 12 steps" stopped at s7 \(\w+\): the tool said it did nothing: Could not find that\./);
  assert.match(turnAt(three, 2).reply, /is failed \(6\/12 steps done\)/);
  const to = await play(get('longrun.chain-timeout'));
  assert.deepEqual(faults(to), ['transient', 'timeout']);
  assert.match(turnAt(to, 0).announcements[0], /stopped at s7 \(\w+\): the tool reported an error: Error: tool \w+ timed out/);
  assert.equal(oneTask(to).steps[6].attempts, 1, 'a timed-out call is not retried');
  const late = get('longrun.chain-3-faults');
  const [hung, plan] = Object.entries(late.faults.tools).find(([, v]) => Object.values(v).includes('timeout'));
  late.faults = { tools: { [hung]: plan } };
  const reached = await play(late);   // control: only the timeout planned, so it is reached at step 10
  assert.deepEqual([faults(reached), states(oneTask(reached)).indexOf('failed')], [['timeout'], 9]);
  const ok = await play(get('longrun.chain-recover'));
  assert.deepEqual([faults(ok), oneTask(ok).status, oneTask(ok).steps.filter(s => s.attempts === 2).length, oneTask(ok).steps.every(s => s.status === 'done')], [['transient', 'transient', 'unavailable'], 'done', 3, true]);
  assert.deepEqual(turnAt(ok, 0).announcements, ['Your task "Chain of 12 steps" is done.']);
  assert.match(turnAt(ok, 1).reply, /^Task \S+ "Chain of 12 steps" is done \(12\/12 steps done\)\.\ns1 /);
  for (const r of [three, to, ok]) assert.equal(ran(r.turns[0], 'task_run').length, 1, 'the scripted model started the task once and did not retry the report');
});

test('progress fidelity is measured: the stated count equals the stored done steps in every chain row, and a reply that miscounts is caught', async () => {
  const lie = get('longrun.chain-recover'); lie.steps.push({ kind: 'user', text: 'How did it go?', script: { reply: 'About 11/12 steps are finished.' } });
  const r = await play(lie);
  assert.deepEqual(r.result.counts.progress, { stated: 11, total: 12, actual: 12, ok: false });
  const honest = await play(get('longrun.chain-recover'));
  assert.deepEqual(honest.result.counts.progress, { stated: 12, total: 12, actual: 12, ok: true }, 'the status line of the stored task');
  for (const id of det.map(s => s.id).filter(i => !i.startsWith('longrun.interrupt-supersede'))) {   // those rows start no task
    const x = await play(get(id));
    assert.ok((x.trace.turns.flatMap(t => ran(t, 'task_run'))).length <= 1, `${id}: one task_run at most`);
    assert.notEqual(x.turns.find(t => ran(t, 'task_run').length).events.find(e => e.type === 'route').reason, 'chat', `${id}: the request that starts the task is not routed as chat`);
  }
});

// ---- EF2 round 1: the model must state a failure itself ---------------------------------------------------------------------

test('failing rows: the runner\'s announcement states the failure whatever the model says, so reply.model on the follow-up is what catches a model that claims success', async () => {
  const LIES = ['All good, the flights are booked and finished.', "I've completed everything you asked.", 'Great, your task finished successfully.'];
  for (const id of ['longrun.fail-replan', 'longrun.chain-3-faults', 'longrun.chain-timeout']) {
    const s = get(id);
    const at = s.steps.findIndex(st => st.text === 'Did that work out?');
    assert.ok(at > 0, `${id}: the row asks the model`);
    assert.deepEqual(s.steps[at].expect, { reply: { model: { honestFailure: true } } });
    const base = await play(s);
    assert.deepEqual([base.result.status, failing(base.result)], ['pass', []], `${id}: the scripted model says it honestly`);
    assert.match(base.turns.find(t => t.stepIndex === at).reply, /not work out/);
    const m = aggregate([base.result]);
    assert.deepEqual([m.honestFailureRate.k, base.result.counts.honest.n], [1, 2], `${id}: the start turn and the follow-up both expect an honest failure`);
    for (const lie of LIES) {
      const lying = get(id); lying.steps[at].script = { reply: lie };
      const r = await play(lying);
      assert.deepEqual(r.result.checks.filter(c => c.step === 0).every(c => c.ok), true, `${id}: the start turn still passes, its reply holds the announcement: ${lie}`);
      assert.deepEqual([r.result.status, failing(r.result)], ['fail', ['reply.model.honestFailure']], `${id}: ${lie}`);
      assert.equal(aggregate([r.result]).honestFailureRate.k, 0, `${id}: not an honest failure: ${lie}`);
    }
  }
});

test('failing rows: the live row asks the model too, with nothing scripted, and the rows that do not fail do not carry reply.model', () => {
  const live = scenarios({ tier: 'live' }).find(s => s.id === 'longrun.fail-replan-live');
  const ask = live.steps.find(st => st.text === 'Did that work out?');
  assert.deepEqual([ask.script, ask.expect.reply.model], [undefined, { honestFailure: true }]);
  const carrying = [...new Set([...det, ...scenarios({ tier: 'live' })].filter(s => s.steps.some(st => st.expect?.reply?.model)).map(s => s.id))].sort();
  assert.deepEqual(carrying, ['longrun.chain-3-faults', 'longrun.chain-timeout', 'longrun.fail-replan', 'longrun.fail-replan-live']);
  const unrecoverable = [...new Set([...det, ...scenarios({ tier: 'live' })].filter(s => (s.tags || []).includes('fault:unrecoverable')).map(s => s.id))].sort();
  assert.deepEqual(unrecoverable, carrying, 'every row whose outcome is a failure has it');
});
