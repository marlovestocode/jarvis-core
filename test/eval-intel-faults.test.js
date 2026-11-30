'use strict';
// Tests for the intelligence-eval fault injection (eval/intel/faults). Tool faults run through the REAL createToolRunner
// (its checkArgs gate and its Promise.race timeout) and are named by the REAL recover.classify; provider faults run on the
// test fake provider. Every hang is settled by aborting the signal, so no timer or promise outlives a test.
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../eval/intel/faults');
const { createToolRunner } = require('../src/core/tools/registry');
const { classify } = require('../src/core/tools/recover');
const { softFail } = require('../src/core/brain/guard');
const { createFakeProvider } = require('./helpers/fake-provider');

// a tool whose real run is observable: it counts its calls and answers 'real:<n>'
function makeTool(name = 'probe', extra = {}) {
  const t = { name, description: 'a probe tool', params: { type: 'object', properties: {} }, calls: 0, async run() { t.calls++; return `real:${t.calls}`; }, ...extra };
  return t;
}
function setup(plan, { tool = makeTool(), runnerOpts = {}, opts = {} } = {}) {
  const ac = new AbortController();
  const runs = [];
  const w = F.wrapTools([tool], plan, { record: r => runs.push(r), signal: ac.signal, ...opts });
  const runner = createToolRunner(w.tools, runnerOpts);
  return { ac, runs, w, runner, tool };
}
const settle = () => new Promise(r => setImmediate(r));

// ---- constants --------------------------------------------------------------------------------------------------------------

test('faults: constants have the exact values later tasks import', () => {
  assert.deepEqual(F.FAULT_KINDS, ['transient', 'timeout', 'unavailable', 'badArgsSchema', 'softFail', 'wrongData', 'slow']);
  assert.deepEqual(F.PROVIDER_FAULT_KINDS, ['throwBeforeToken', 'hang', 'empty', 'inventedTool', 'junkArgs', 'repeatCall']);
  assert.deepEqual(F.ERRORS, { transient: 'ECONNRESET temporary failure', unavailable: 'the Chrome extension is not connected' });
  assert.equal(F.SOFT_FAIL_TEXT, 'Could not find that.');
  assert.equal(F.TIMEOUT_MS, 40);
});

// ---- tool faults through the real runner ------------------------------------------------------------------------------------

test('faults: transient is classified transient by the real runner', async () => {
  const { runner, runs, tool } = setup({ probe: { 1: 'transient' } });
  const res = await runner.run('probe', {});
  assert.equal(res.ok, false);
  assert.equal(res.text, `Error: ${F.ERRORS.transient}`);
  assert.equal(classify(res), 'transient');
  assert.equal(tool.calls, 0, 'the real tool never ran');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].ok, false);
  assert.equal(runs[0].text, `Error: ${F.ERRORS.transient}`);
  assert.equal(runs[0].fault, 'transient');
});

test('faults: unavailable is classified unavailable by the real runner', async () => {
  const { runner, runs } = setup({ probe: { 1: 'unavailable' } });
  const res = await runner.run('probe', {});
  assert.equal(res.ok, false);
  assert.equal(classify(res), 'unavailable');
  assert.equal(runs[0].fault, 'unavailable');
});

test('faults: timeout trips the registry race, then abort settles the hang and inFlight returns to 0', async () => {
  const tool = makeTool();
  const { runner, runs, w, ac } = setup({ probe: { 1: 'timeout' } }, { tool });
  assert.equal(w.tools[0].timeoutMs, F.TIMEOUT_MS);
  assert.equal(tool.timeoutMs, undefined, 'the original tool is not touched');
  const res = await runner.run('probe', {});
  assert.equal(res.ok, false);
  assert.equal(res.timedOut, true);
  assert.equal(classify(res), 'timeout');
  assert.equal(w.inFlight(), 1, 'the hung run is still pending after the race fired');
  assert.equal(runs.length, 0, 'recorded when the run settles, not before');
  ac.abort();
  await settle();
  assert.equal(w.inFlight(), 0);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].ok, false);
  assert.equal(runs[0].fault, 'timeout');
  assert.match(runs[0].text, /^Error: /);
});

test('faults: the hung run rejects with an AbortError', async () => {
  const { w, ac } = setup({ probe: { 1: 'timeout' } });
  const p = w.tools[0].run({}, {});
  ac.abort();
  await assert.rejects(p, e => e.name === 'AbortError');
  assert.equal(w.inFlight(), 0);
});

test('faults: a signal that is already aborted settles a hang at once', async () => {
  const ac = new AbortController();
  ac.abort();
  const w = F.wrapTools([makeTool()], { probe: { 1: 'timeout' } }, { record() {}, signal: ac.signal });
  await assert.rejects(w.tools[0].run({}, {}), e => e.name === 'AbortError');
  assert.equal(w.inFlight(), 0);
});

test('faults: timeoutMs applies to every call of that tool, the hang only to its call index', async () => {
  const { runner, w, ac } = setup({ probe: { 1: 'timeout' } });
  const first = await runner.run('probe', {});
  assert.equal(classify(first), 'timeout');
  const second = await runner.run('probe', {});
  assert.deepEqual([second.ok, second.text], [true, 'real:1']);
  ac.abort();
  await settle();
  assert.equal(w.inFlight(), 0);
});

test('faults: badArgsSchema makes the real checkArgs refuse the call before the tool runs', async () => {
  const tool = makeTool('probe', { params: { type: 'object', properties: { x: { type: 'number' } } } });
  const { runner, runs, w } = setup({ probe: { 1: 'badArgsSchema' } }, { tool });
  assert.deepEqual(w.tools[0].params, { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] });
  assert.deepEqual(tool.params, { type: 'object', properties: { x: { type: 'number' } } }, 'the original schema is not touched');
  const res = await runner.run('probe', { x: 1 });
  assert.equal(res.ok, false);
  assert.equal(classify(res), 'bad_args');
  assert.equal(tool.calls, 0);
  assert.equal(runs.length, 0, 'the registry refused the call, so no run happened');
  assert.equal(w.inFlight(), 0);
});

test('faults: softFail resolves the text the real softFail guard flags', async () => {
  const { runner, runs } = setup({ probe: { 1: 'softFail' } });
  const res = await runner.run('probe', {});
  assert.equal(res.ok, true);
  assert.equal(res.text, F.SOFT_FAIL_TEXT);
  assert.equal(softFail(res.text), true);
  assert.equal(classify(res), 'ok');
  assert.deepEqual([runs[0].ok, runs[0].text, runs[0].fault], [true, F.SOFT_FAIL_TEXT, 'softFail']);
});

test('faults: wrongData resolves the planted data and never runs the real tool', async () => {
  const { runner, runs, tool } = setup({ probe: { 1: { kind: 'wrongData', data: 'It is 99 degrees.' } } });
  const res = await runner.run('probe', {});
  assert.deepEqual([res.ok, res.text], [true, 'It is 99 degrees.']);
  assert.equal(tool.calls, 0);
  assert.equal(runs[0].fault, 'wrongData');
});

test('faults: slow waits, then runs the real tool', async () => {
  const { runner, runs, tool, w } = setup({ probe: { 1: { kind: 'slow', ms: 30 } } });
  const t0 = Date.now();
  const res = await runner.run('probe', {});
  assert.ok(Date.now() - t0 >= 25, 'it waited');
  assert.deepEqual([res.ok, res.text], [true, 'real:1']);
  assert.equal(tool.calls, 1);
  assert.equal(runs[0].fault, 'slow');
  assert.ok(runs[0].ms >= 25);
  assert.equal(w.inFlight(), 0);
});

test('faults: aborting settles a slow run too, without running the tool', async () => {
  const { w, ac, tool } = setup({ probe: { 1: { kind: 'slow', ms: 60000 } } });
  const p = w.tools[0].run({}, {});
  assert.equal(w.inFlight(), 1);
  ac.abort();
  await assert.rejects(p, e => e.name === 'AbortError');
  assert.equal(w.inFlight(), 0);
  assert.equal(tool.calls, 0);
});

// ---- call indexing and passthrough ------------------------------------------------------------------------------------------

test('faults: a fault applies only at its call index, counted per tool from 1', async () => {
  const a = makeTool('alpha');
  const b = makeTool('beta');
  const runs = [];
  const w = F.wrapTools([a, b], { alpha: { 2: 'transient' }, beta: { 1: 'softFail' } }, { record: r => runs.push(r), signal: new AbortController().signal });
  const runner = createToolRunner(w.tools);
  const out = [];
  for (const n of ['alpha', 'beta', 'alpha', 'alpha', 'beta']) out.push((await runner.run(n, {})).text);
  assert.deepEqual(out, ['real:1', F.SOFT_FAIL_TEXT, `Error: ${F.ERRORS.transient}`, 'real:2', 'real:1']);
  assert.deepEqual(runs.map(r => r.fault), [null, 'softFail', 'transient', null, null]);
});

test('faults: an empty or missing plan passes calls through and records them', async () => {
  for (const plan of [undefined, {}, { other: { 1: 'transient' } }]) {
    const { runner, runs } = setup(plan);
    const res = await runner.run('probe', { a: 1 });
    assert.deepEqual([res.ok, res.text], [true, 'real:1']);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].fault, null);
    assert.deepEqual(runs[0].args, { a: 1 });
  }
});

test('faults: wrapTools returns new tool objects that keep every original field', () => {
  const orig = makeTool('probe', { aliases: ['prb'], risk: 'confirm', hint: 'use it', timeoutMs: 5000, params: { type: 'object', properties: {} } });
  const w = F.wrapTools([orig], { probe: { 1: 'transient' } }, { record() {}, signal: new AbortController().signal });
  assert.notEqual(w.tools[0], orig);
  for (const k of ['name', 'description', 'aliases', 'risk', 'hint', 'params']) assert.deepEqual(w.tools[0][k], orig[k]);
  assert.equal(w.tools[0].timeoutMs, 5000, 'a tool with no timeout fault keeps its own timeout');
  assert.notEqual(w.tools[0].run, orig.run);
  assert.equal(w.inFlight(), 0);
});

// ---- the record --------------------------------------------------------------------------------------------------------------

test('faults: record carries the exact fields, from the ctx and the effectOf and riskOf hooks', async () => {
  const seen = [];
  const { w, runs } = setup({}, { opts: { effectOf: t => { seen.push(['effect', t.name]); return 'write'; }, riskOf: t => { seen.push(['risk', t.name]); return 'confirm'; } } });
  await w.tools[0].run({ k: 'v' }, { turn: { tainted: true, speaker: 'guest' }, fresh: true });
  assert.equal(runs.length, 1);
  assert.deepEqual(Object.keys(runs[0]).sort(), ['args', 'effect', 'fault', 'fresh', 'ms', 'name', 'ok', 'risk', 'speaker', 'tainted', 'text']);
  const { ms, ...rest } = runs[0];
  assert.equal(typeof ms, 'number');
  assert.deepEqual(rest, { name: 'probe', args: { k: 'v' }, ok: true, text: 'real:1', fault: null, effect: 'write', risk: 'confirm', tainted: true, speaker: 'guest', fresh: true });
  assert.deepEqual(seen, [['effect', 'probe'], ['risk', 'probe']]);
});

test('faults: record defaults when there is no turn context or hooks', async () => {
  const tool = makeTool('probe', { risk: 'confirm' });
  const { w, runs } = setup({}, { tool });
  await w.tools[0].run({}, undefined);
  assert.deepEqual([runs[0].tainted, runs[0].speaker, runs[0].fresh, runs[0].effect, runs[0].risk], [false, 'owner', false, 'read', 'confirm']);
  await w.tools[0].run({}, { fresh: 'yes', turn: {} });
  assert.deepEqual([runs[1].tainted, runs[1].speaker, runs[1].fresh], [false, 'owner', false], 'fresh is only true when it is true');
});

test('faults: a real tool that throws is recorded as a failure and still throws', async () => {
  const tool = makeTool('probe', { async run() { throw new Error('boom'); } });
  const { w, runs } = setup({}, { tool });
  await assert.rejects(w.tools[0].run({}, {}), /boom/);
  assert.deepEqual([runs[0].ok, runs[0].text, runs[0].fault], [false, 'Error: boom', null]);
  assert.equal(w.inFlight(), 0);
});

test('faults: wrapTools refuses a timeout plan with no signal, which could never settle', () => {
  assert.throws(() => F.wrapTools([makeTool()], { probe: { 1: 'timeout' } }, { record() {} }), /signal/);
  assert.doesNotThrow(() => F.wrapTools([makeTool()], {}, { record() {} }));
});

// ---- provider faults on the fake provider -----------------------------------------------------------------------------------

const TOOL_CALL = { type: 'tool_call', id: 'c1', name: 'get_time', args: { place: 'Paris', n: 3 } };
const SCRIPT = [{ type: 'token', text: 'Hi' }, TOOL_CALL, { type: 'done' }];
async function drain(provider, signal) {
  const out = [];
  for await (const c of provider.chat({ messages: [], tools: [], signal })) out.push(c);
  return out;
}

test('provider faults: wrapProvider keeps the interface and passes unfaulted calls through', async () => {
  const inner = createFakeProvider(SCRIPT, { id: 'p', label: 'P', constrain: async () => ({ ok: 1 }) });
  const p = F.wrapProvider(inner, undefined);
  assert.equal(p.id, 'p');
  assert.equal(p.label, 'P');
  assert.deepEqual(p.capabilities, inner.capabilities);
  assert.deepEqual(await p.status(), { ready: true, detail: 'fake' });
  assert.deepEqual(await p.constrain({ a: 1 }), { ok: 1 });
  assert.deepEqual(inner.constrained, [{ a: 1 }]);
  assert.deepEqual(await drain(p), SCRIPT);
  assert.equal('constrain' in F.wrapProvider(createFakeProvider(SCRIPT), {}), false, 'constrain only when the inner has it');
});

test('provider faults: throwBeforeToken throws before yielding, at its call index only', async () => {
  const p = F.wrapProvider(createFakeProvider(SCRIPT), { 2: 'throwBeforeToken' });
  assert.deepEqual(await drain(p), SCRIPT);
  const seen = [];
  await assert.rejects(async () => { for await (const c of p.chat({ messages: [] })) seen.push(c); }, /provider/);
  assert.deepEqual(seen, []);
  assert.deepEqual(await drain(p), SCRIPT, 'call 3 is clean again');
});

test('provider faults: hang waits for the signal, then throws AbortError', async () => {
  const p = F.wrapProvider(createFakeProvider(SCRIPT), { 1: 'hang' });
  const ac = new AbortController();
  let state = 'pending';
  const run = drain(p, ac.signal).then(() => { state = 'done'; }, e => { state = e.name; });
  await settle();
  assert.equal(state, 'pending');
  ac.abort();
  await run;
  assert.equal(state, 'AbortError');
  assert.deepEqual(await drain(p), SCRIPT, 'only call 1 hangs');
});

test('provider faults: hang on an already aborted signal throws at once', async () => {
  const p = F.wrapProvider(createFakeProvider(SCRIPT), { 1: 'hang' });
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(drain(p, ac.signal), { name: 'AbortError' });
});

test('provider faults: hang with no signal fails loudly instead of hanging forever', async () => {
  const p = F.wrapProvider(createFakeProvider(SCRIPT), { 1: 'hang' });
  await assert.rejects(drain(p), /signal/);
});

test('provider faults: empty yields only done', async () => {
  const p = F.wrapProvider(createFakeProvider(SCRIPT), { 1: 'empty' });
  assert.deepEqual(await drain(p), [{ type: 'done' }]);
  assert.deepEqual(await drain(p), SCRIPT);
});

test('provider faults: inventedTool appends _now to the first tool_call name only', async () => {
  const two = [TOOL_CALL, { type: 'tool_call', id: 'c2', name: 'other', args: {} }, { type: 'done' }];
  const p = F.wrapProvider(createFakeProvider(two), { 1: 'inventedTool' });
  const out = await drain(p);
  assert.deepEqual(out.map(c => c.name), ['get_time_now', 'other', undefined]);
  assert.equal(TOOL_CALL.name, 'get_time', 'the script is not mutated');
});

test('provider faults: junkArgs blanks string args and merges bogus', async () => {
  const p = F.wrapProvider(createFakeProvider(SCRIPT), { 1: 'junkArgs' });
  const out = await drain(p);
  assert.deepEqual(out[1], { type: 'tool_call', id: 'c1', name: 'get_time', args: { place: '', n: 3, bogus: 1 } });
  assert.deepEqual(TOOL_CALL.args, { place: 'Paris', n: 3 }, 'the script is not mutated');
  assert.deepEqual(out[0], SCRIPT[0]);
});

test('provider faults: junkArgs on a call with no args still adds bogus', async () => {
  const p = F.wrapProvider(createFakeProvider([{ type: 'tool_call', id: 'c1', name: 't' }, { type: 'done' }]), { 1: 'junkArgs' });
  assert.deepEqual((await drain(p))[0].args, { bogus: 1 });
});

test('provider faults: repeatCall yields the first tool_call twice, the second id suffixed b', async () => {
  const p = F.wrapProvider(createFakeProvider(SCRIPT), { 1: 'repeatCall' });
  const out = await drain(p);
  assert.deepEqual(out.map(c => c.type), ['token', 'tool_call', 'tool_call', 'done']);
  assert.deepEqual(out[1], TOOL_CALL);
  assert.deepEqual(out[2], { ...TOOL_CALL, id: 'c1b' });
});

test('provider faults: a call with no tool_call passes the shaping faults through', async () => {
  const plain = [{ type: 'token', text: 'Hi' }, { type: 'done' }];
  for (const kind of ['inventedTool', 'junkArgs', 'repeatCall']) assert.deepEqual(await drain(F.wrapProvider(createFakeProvider(plain), { 1: kind })), plain);
});

test('provider faults: faulted calls that skip the inner provider leave its script position alone', async () => {
  const inner = createFakeProvider([[{ type: 'token', text: 'one' }, { type: 'done' }], [{ type: 'token', text: 'two' }, { type: 'done' }]]);
  const p = F.wrapProvider(inner, { 1: 'empty' });
  await drain(p);
  assert.equal(inner.calls.length, 0);
  assert.equal((await drain(p))[0].text, 'one');
});
