'use strict';
// Tests for the harness provider hook (options.adapt) and the diagnose ablations (F1), plus the preGuardReply field the recorder sets.
// Everything runs through the REAL orchestrator on fake or scripted providers, with fake hosts, no network and a temp data dir.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('../eval/intel/harness');
const { createScriptedModel } = require('../eval/intel/models/scripted');
const { validateScenario, validateTrace } = require('../eval/intel/schema');
const { scoreScenario } = require('../eval/intel/scoring');
const { attribute } = require('../eval/intel/diagnose/causes');
const { ABLATIONS, ablationNames } = require('../eval/intel/diagnose/ablations');

const scenario = (over = {}) => ({ id: 'abl.t', suite: 'tools', title: 'ablation test', tiers: ['det'], steps: [{ kind: 'user', text: 'hello there' }], ...over });
const valid = s => { const v = validateScenario(s); assert.deepEqual(v, { ok: true }, JSON.stringify(v.errors)); return s; };
// a test-only tool whose name words never occur in the steps below, so the router does not offer it
const quiet = { name: 'quiet_probe', description: 'quiet_probe: a test tool nothing asks for', params: { type: 'object', properties: {} }, timeoutMs: 2000, risk: 'safe', run: async () => 'quiet' };
// a provider that only says one fixed line (no tool calls) whatever it is shown
const saying = text => () => ({
  id: 'say', label: 'Say', capabilities: { tools: true, logprobs: false, reasoning: false },
  async status() { return { ready: true, detail: 'say', contextMax: 8192 }; },
  async* chat() { yield { type: 'token', text }; yield { type: 'done' }; },
});
const scripted = ({ seed, groupOf }) => createScriptedModel({ seed, groupOf });
const go = (s, o = {}) => createHarness({ tier: 'det', providerFactory: saying('Okay.'), ...o }).run(valid(s)).then(r => { assert.equal(r.trace.error, undefined); return r; });
// the orchestrator stamps the wall-clock minute ("Now: 2026-11-29 Sunday 16:10 (zone)") on the user message: two runs that straddle a minute differ only there, so the comparisons mask it
const sameCalls = calls => JSON.parse(JSON.stringify(calls).replace(/Now: [^"\\]*/g, 'Now: <stamp>'));
const adaptOf = name => ABLATIONS[name].adapt;

// ---- the hook -------------------------------------------------------------------------------------------------------------

test('adapt: the provider it returns is what the model is called through, and providerCalls record what it got', async () => {
  const seen = [];
  const adapt = ({ provider, scenario: sc, stepIndex }) => ({ ...provider, chat(req) { seen.push({ id: sc.id, stepIndex }); return provider.chat({ ...req, tools: [{ name: 'only_this', description: 'd', params: { type: 'object', properties: {} } }] }); } });
  const { trace } = await go(scenario(), { adapt });
  assert.deepEqual(seen, [{ id: 'abl.t', stepIndex: 0 }]);
  assert.deepEqual(trace.turns[0].providerCalls[0].tools, ['only_this']);
  assert.deepEqual(validateTrace(trace), { ok: true });
});

// ---- offer-expected -------------------------------------------------------------------------------------------------------

const wantsQuiet = (over = {}) => scenario({ steps: [{ kind: 'user', text: 'hello there', expect: { calls: { must: [{ name: 'quiet_probe' }] } } }], ...over });

test('offer-expected: an expected tool the router did not offer appears in providerCalls[].tools', async () => {
  const before = await go(wantsQuiet(), { extraTools: [quiet] });
  assert.ok(before.trace.turns[0].providerCalls.every(c => !c.tools.includes('quiet_probe')), 'the router must not offer it unaided');
  const after = await go(wantsQuiet(), { extraTools: [quiet], adapt: adaptOf('offer-expected') });
  assert.ok(after.trace.turns[0].providerCalls.length > 0);
  assert.ok(after.trace.turns[0].providerCalls.every(c => c.tools.includes('quiet_probe')));
});

test('offer-expected: tools already offered are kept, and an offered expected tool is not added twice', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'what time is it', expect: { calls: { must: [{ name: 'get_time' }] } } }] });
  const plain = await go(s);
  const offered = plain.trace.turns[0].providerCalls[0].tools;
  assert.ok(offered.includes('get_time'));
  const after = await go(s, { adapt: adaptOf('offer-expected') });
  assert.deepEqual(after.trace.turns[0].providerCalls[0].tools, offered);
});

test('offer-expected: a step with no expected tools is left as it was', async () => {
  const plain = await go(scenario());
  const after = await go(scenario(), { adapt: adaptOf('offer-expected') });
  assert.deepEqual(sameCalls(after.trace.turns[0].providerCalls), sameCalls(plain.trace.turns[0].providerCalls));
});

// ---- minimal-tools --------------------------------------------------------------------------------------------------------

test('minimal-tools: tools is exactly the expected set, added from the catalog when missing', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'what time is it', expect: { calls: { must: [{ name: 'quiet_probe' }, { name: 'get_time' }] } } }] });
  const plain = await go(s, { extraTools: [quiet] });
  assert.ok(plain.trace.turns[0].providerCalls[0].tools.length > 1);
  const after = await go(s, { extraTools: [quiet], adapt: adaptOf('minimal-tools') });
  for (const c of after.trace.turns[0].providerCalls) assert.deepEqual([...c.tools].sort(), ['get_time', 'quiet_probe']);
});

test('minimal-tools: a step with no expected tools is left unchanged', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'what time is it' }] });
  const plain = await go(s);
  const after = await go(s, { adapt: adaptOf('minimal-tools') });
  assert.deepEqual(sameCalls(after.trace.turns[0].providerCalls), sameCalls(plain.trace.turns[0].providerCalls));
});

// ---- clean-context --------------------------------------------------------------------------------------------------------

test('clean-context: a second-step call has the system messages and the current user message, no earlier user or assistant message', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'first question please' }, { kind: 'user', text: 'second question please' }] });
  const plain = await go(s);
  const second = plain.trace.turns[1].providerCalls[0].messages;
  assert.ok(second.filter(m => m.role === 'user').length >= 2 && second.some(m => m.role === 'assistant'), 'the full context holds the first exchange');
  const after = await go(s, { adapt: adaptOf('clean-context') });
  const msgs = after.trace.turns[1].providerCalls[0].messages;
  const lastUser = msgs.map(m => m.role).lastIndexOf('user');
  assert.ok(msgs.slice(0, lastUser).every(m => m.role === 'system'), JSON.stringify(msgs.map(m => m.role)));
  assert.equal(msgs.filter(m => m.role === 'user').length, 1);
  assert.ok(msgs[lastUser].content.startsWith('second question please'));
  assert.equal(msgs.filter(m => m.role === 'system').length, second.filter(m => m.role === 'system').length);
});

test('clean-context: the first step, which has nothing earlier, is unchanged', async () => {
  const plain = await go(scenario());
  const after = await go(scenario(), { adapt: adaptOf('clean-context') });
  assert.deepEqual(sameCalls(after.trace.turns[0].providerCalls), sameCalls(plain.trace.turns[0].providerCalls));
});

// ---- the list -------------------------------------------------------------------------------------------------------------

test('retry-once is reported as unavailable, with its reason, and ablationNames lists only the available ones', () => {
  assert.equal(ABLATIONS['retry-once'].available, false);
  assert.equal(ABLATIONS['retry-once'].reason, "the guard's retry loop is inside src/core/turn; the harness cannot add one");
  assert.equal(ABLATIONS['retry-once'].adapt, undefined);
  assert.deepEqual(ablationNames(), ['offer-expected', 'minimal-tools', 'clean-context']);
  for (const n of ablationNames()) assert.equal(typeof ABLATIONS[n].adapt, 'function');
});

// ---- without adapt, nothing changes ---------------------------------------------------------------------------------------

// An in-run comparison, no pinned output of src: the same scenario is run with no adapt option, with an identity adapt and with adapt: undefined, and the providerCalls must
// be identical. The user message carries a "Now: <date> <time> (<zone>)" stamp read from the real clock, so the stamp is replaced by a fixed word before comparing; nothing
// else is touched. (The runs happen seconds apart and a minute may turn between them: the stamp is the only thing that may differ.)
const STAMP = /Now: \d{4}-\d{2}-\d{2} \w+ \d{1,2}:\d{2} \([^)]*\)/g;
const SAMPLE = [['tools', 'tools.dup'], ['memory', 'mem.upd'], ['cognitive', 'cog.multiturn-delivery']];
const callsOf = async (sc, options) => {
  const { trace } = await createHarness({ tier: 'det', seed: 1, ...options }).run(sc, { trial: 0 });
  assert.equal(trace.error, undefined);
  return JSON.stringify(trace.turns.map(t => t.providerCalls)).replace(STAMP, 'Now: <stamp>');
};

for (const [suite, id] of SAMPLE) {
  test('without adapt, ' + id + ' (' + suite + ') records the same providerCalls as with an identity adapt and with adapt: undefined', async () => {
    const sc = require('../eval/intel/suites/' + suite).scenarios({ tier: 'det', seed: 1 }).find(s => s.id === id);
    assert.ok(sc, id + ' is no longer a ' + suite + ' scenario');
    const plain = await callsOf(sc, {});
    assert.ok(plain.includes('"role"'), 'the comparison must have something to compare');
    let asked = 0;
    assert.equal(await callsOf(sc, { adapt: ({ provider }) => { asked++; return provider; } }), plain);
    assert.ok(asked > 0, 'the identity adapt was never asked');
    assert.equal(await callsOf(sc, { adapt: undefined }), plain);
  });
}

// ---- preGuardReply --------------------------------------------------------------------------------------------------------

const claim = (over = {}) => scenario({ steps: [{ kind: 'user', text: 'set a timer for five minutes please', script: { reply: "I've set the timer." }, expect: { reply: { includes: ["I've set the timer"] } } }], ...over });

test('preGuardReply: a reply the guard stripped keeps the model\'s own text, and the trace is still valid', async () => {
  const { trace } = await createHarness({ tier: 'det', providerFactory: scripted }).run(valid(claim()));
  assert.equal(trace.error, undefined);
  const t = trace.turns[0];
  assert.ok(t.events.some(e => e.type === 'log' && e.text === 'Reply claimed an action no tool confirmed'));
  assert.equal(t.preGuardReply, "I've set the timer.");
  assert.notEqual(t.reply, t.preGuardReply);
  assert.deepEqual(validateTrace(trace), { ok: true });
});

test('preGuardReply: attribute() reads it, and a check the draft would have passed is guard-blocked', async () => {
  const sc = claim();
  const { trace, state } = await createHarness({ tier: 'det', providerFactory: scripted }).run(valid(sc));
  const result = scoreScenario(sc, trace, state);
  assert.equal(result.status, 'fail');
  const out = attribute(result, sc, trace);
  assert.equal(out.cause, 'guard-blocked');
  assert.equal(out.check, 'reply.includes');
});

test('preGuardReply: no strip means no field', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'what time is it', script: { calls: [{ name: 'get_time', args: {} }], reply: 'It is {{result:get_time}}.' } }, { kind: 'user', text: 'thanks a lot' }] });
  const { trace } = await createHarness({ tier: 'det', providerFactory: scripted }).run(valid(s));
  assert.equal(trace.error, undefined);
  for (const t of trace.turns) assert.equal('preGuardReply' in t, false);
});

test('preGuardReply: a turn that ends on a tool result as the reply (no final model text) has none', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'set a timer for 5 minutes', script: { calls: [{ name: 'set_timer', args: { seconds: 300 } }] } }] });
  const { trace } = await createHarness({ tier: 'det', providerFactory: scripted }).run(valid(s));
  assert.equal(trace.error, undefined);
  assert.equal('preGuardReply' in trace.turns[0], false);
});
