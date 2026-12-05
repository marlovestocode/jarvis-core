'use strict';
// Tests for the live runner of the intelligence eval (Phase 3 task 12): preflight, the smoke subset, the model pin, resume and the report.
// NOTHING here may reach Ollama: preflight gets a fake fetch, runs get a fake provider (or the real Ollama provider over a fake fetch), and a guard replaces
// globalThis.fetch for the whole file and fails the file if anything calls it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { preflight } = require('../eval/intel/live/preflight');
const { selectScenarios, smokeOf } = require('../eval/intel/live/select');
const { pinProvider, pinFetch } = require('../eval/intel/live/pin');
const { runLive, stopMessage } = require('../eval/intel/live/run');
const { SCHEMA_VERSION } = require('../eval/intel/schema');

// ---- no network: any call of the global fetch is recorded and refused, and the file fails at the end -----------------------------
const realFetch = globalThis.fetch;
const leaked = [];
test.before(() => { globalThis.fetch = async url => { leaked.push(String(url)); throw new Error('test fetch guard: the live tests must not use the network'); }; });
test.after(() => { globalThis.fetch = realFetch; assert.deepEqual(leaked, [], 'something used the global fetch'); });

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jc-live-'));
const withTmp = async fn => { const dir = tmp(); try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };

// ---- a fake Ollama ------------------------------------------------------------------------------------------------------------
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ndjson = lines => new Response(new ReadableStream({ start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(`${JSON.stringify(l)}\n`)); c.close(); } }), { status: 200 });
const TAGS = { models: [
  { name: 'jarvis-worker:latest', digest: 'sha256:aaaa1111', capabilities: ['completion', 'tools'], details: { parameter_size: '8B' } },
  { name: 'other:latest', digest: 'sha256:bbbb2222', capabilities: ['completion', 'tools'], details: { parameter_size: '8B' } },
] };
// handlers: tags, ps (a body or a function that answers), chat(body, calls); every call is recorded in fn.calls
function fakeOllama({ tags = TAGS, ps = { models: [] }, chat, down = false } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ path: u.pathname, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (down) throw new TypeError('fetch failed');
    if (u.pathname === '/api/tags') return typeof tags === 'function' ? tags() : json(tags);
    if (u.pathname === '/api/ps') return typeof ps === 'function' ? ps() : json(ps);
    if (u.pathname === '/api/show') return json({ capabilities: ['completion', 'tools'], parameters: '' });
    if (u.pathname === '/api/chat') return chat ? chat(JSON.parse(init.body), calls) : ndjson([{ message: { content: 'Otters are playful animals.' } }, { done: true }]);
    return json({ error: 'nope' }, 404);
  };
  fn.calls = calls;
  return fn;
}

// ---- preflight -----------------------------------------------------------------------------------------------------------------

test('preflight: Ollama down gives a clear, actionable error', async () => {
  const r = await preflight({ fetch: fakeOllama({ down: true }) });
  assert.equal(r.ok, false);
  assert.match(r.error, /Ollama is not reachable at http:\/\/127\.0\.0\.1:11434 — start Ollama and retry/);
});

test('preflight: an HTTP error from the host is reported as such', async () => {
  const r = await preflight({ fetch: fakeOllama({ tags: () => json({}, 503) }) });
  assert.equal(r.ok, false);
  assert.match(r.error, /HTTP 503/);
});

test('preflight: a model that is not installed says how to pull it', async () => {
  const r = await preflight({ model: 'nope-model', fetch: fakeOllama() });
  assert.equal(r.ok, false);
  assert.match(r.error, /model nope-model:latest not installed — run: ollama pull nope-model:latest/);
});

test('preflight: the digest is read, an untagged name means :latest, and a quiet GPU has no warning', async () => {
  const r = await preflight({ model: 'jarvis-worker', fetch: fakeOllama() });
  assert.deepEqual(r, { ok: true, model: 'jarvis-worker:latest', digest: 'sha256:aaaa1111', warnings: [] });
});

test('preflight: the default model is the one in the config defaults', async () => {
  const { DEFAULTS } = require('../src/core/config');
  const r = await preflight({ fetch: fakeOllama() });
  assert.equal(r.model, DEFAULTS.ollama.model);
});

test('preflight: another loaded model is a shared-GPU warning, not a failure', async () => {
  const r = await preflight({ model: 'jarvis-worker:latest', fetch: fakeOllama({ ps: { models: [{ name: 'other:latest' }] } }) });
  assert.equal(r.ok, true);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /shared GPU/);
  assert.match(r.warnings[0], /other:latest/);
  assert.match(r.warnings[0], /latency numbers are not clean/);
});

test('preflight: the pinned model already loaded warns that JARVIS may be using it', async () => {
  const r = await preflight({ model: 'jarvis-worker:latest', fetch: fakeOllama({ ps: { models: [{ name: 'jarvis-worker:latest' }] } }) });
  assert.equal(r.ok, true);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /already loaded/);
  assert.match(r.warnings[0], /latency numbers are not clean/);
});

test('preflight: /api/ps failing is a warning', async () => {
  const r = await preflight({ model: 'jarvis-worker:latest', fetch: fakeOllama({ ps: () => json({}, 500) }) });
  assert.equal(r.ok, true);
  assert.match(r.warnings[0], /\/api\/ps/);
});

test('preflight: a non-local host is refused before any request is made', async () => {
  const fetch = fakeOllama();
  for (const host of ['http://192.168.1.20:11434', 'https://example.com', 'http://127.0.0.1.evil.test:11434']) {
    const r = await preflight({ host, model: 'jarvis-worker', fetch });
    assert.equal(r.ok, false, host);
    assert.match(r.error, /not this PC/);
    assert.match(r.error, /the host must be local/);
    assert.doesNotMatch(r.error, /--host/, 'there is no --host flag to pass');
  }
  assert.equal(fetch.calls.length, 0);
});

test('preflight: a cloud-backed or non-chat model is refused', async () => {
  const cloud = { models: [{ name: 'c:latest', remote_model: 'x', digest: 'd' }] };
  assert.match((await preflight({ model: 'c', fetch: fakeOllama({ tags: cloud }) })).error, /cloud-backed/);
  const embed = { models: [{ name: 'e:latest', capabilities: ['embedding'], digest: 'd' }] };
  assert.match((await preflight({ model: 'e', fetch: fakeOllama({ tags: embed }) })).error, /cannot chat/);
});

// ---- the smoke subset ------------------------------------------------------------------------------------------------------------

const sc = (id, suite = 'tools') => ({ id, suite, title: id, tiers: ['live'], tags: [], steps: [{ kind: 'user', text: 'tell me about otters', expect: { reply: { includes: ['otter'] } } }] });
const ids = n => Array.from({ length: n }, (_, i) => `a.${String(i).padStart(3, '0')}`);

test('select: smoke takes index floor(i * len / 10) of the id-sorted list, whatever the input order', () => {
  const list = ids(25).map(i => sc(i));
  const want = [0, 2, 5, 7, 10, 12, 15, 17, 20, 22].map(i => `a.${String(i).padStart(3, '0')}`);
  assert.deepEqual(smokeOf(list).map(s => s.id), want);
  assert.deepEqual(smokeOf([...list].reverse()).map(s => s.id), want);
});

test('select: a suite with ten or fewer live scenarios contributes all of them', () => {
  assert.deepEqual(smokeOf(ids(7).map(i => sc(i))).map(s => s.id), ids(7));
  assert.equal(smokeOf(ids(10).map(i => sc(i))).length, 10);
});

test('select: hand-written rows come first, generated rows (.sweep. .malformed. .chain.) only fill the free slots', () => {
  const hand = ['m.a', 'm.b', 'm.c'], gen = Array.from({ length: 20 }, (_, i) => `m.sweep.x.d${String(i).padStart(2, '0')}`);
  const mixed = [...gen, ...hand, 'm.malformed.1', 'm.chain.3.s1'].map(i => sc(i));
  const got = smokeOf(mixed).map(s => s.id);
  assert.equal(got.length, 10);
  assert.ok(hand.every(h => got.includes(h)));
  const gens = got.filter(i => !hand.includes(i));
  assert.equal(gens.length, 7);
  assert.deepEqual(smokeOf([...mixed].reverse()).map(s => s.id), got);
  // more than ten hand-written rows: only those, by the stride
  const many = [...ids(12), ...gen].map(i => sc(i));
  assert.deepEqual(smokeOf(many).map(s => s.id), [0, 1, 2, 3, 4, 6, 7, 8, 9, 10].map(i => `a.${String(i).padStart(3, '0')}`));
});

test('select: the smoke subset of the real suites is pinned (37 scenarios: longrun has only 7 live rows)', () => {
  const got = Object.fromEntries(Object.entries(selectScenarios({ subset: 'smoke' })).map(([k, v]) => [k, v.map(s => s.id)]));
  assert.deepEqual(got, {
    memory: ['mem.neg', 'mem.ovf', 'mem.poison', 'mem.sweep.code.d1.chat', 'mem.sweep.name.d20.chat', 'mem.upd', 'mem.xs-explicit', 'mem.xs-explicit-memo', 'mem.xs-stated', 'mem.xs-stated-reviewed'],
    tools: ['tools.amb-ask', 'tools.err-unavail', 'tools.globe-14', 'tools.globe-22', 'tools.globe-30', 'tools.globe-39', 'tools.globe-46', 'tools.globe-9', 'tools.nd-live.get-weather', 'tools.nd-live.weather-alerts'],   // the globe rows (plan 02 task 4: ten, plan 03: two more, plan 04: two more, plan 11: six more, plan 12: nine more, plan 21: eight more, plan 23: six more, plan 27: seven more) move the stride
    longrun: ['longrun.5-transient', 'longrun.chain-3-faults', 'longrun.chain-recover', 'longrun.chain-timeout', 'longrun.fail-replan-live', 'longrun.pause', 'longrun.two-tasks'],
    cognitive: ['cog.ctx-sched', 'cog.dom.dates-2', 'cog.dom.logic-4', 'cog.dom.reading-1', 'cog.dom.units-3', 'cog.import.deriv', 'cog.import.penicillin', 'cog.import.tungsten', 'cog.para.fall-1', 'cog.para.speed-2'],
  });
});

test('select: the real suites give a deterministic smoke subset of live scenarios, 10 per suite at most; full is everything', () => {
  const idsOf = sel => Object.fromEntries(Object.entries(sel).map(([k, v]) => [k, v.map(s => s.id)]));
  const a = selectScenarios({ subset: 'smoke' }), b = selectScenarios({ subset: 'smoke' });
  assert.deepEqual(Object.keys(a), ['memory', 'tools', 'longrun', 'cognitive']);
  assert.deepEqual(idsOf(a), idsOf(b));
  const full = selectScenarios({ subset: 'full' });
  for (const [name, list] of Object.entries(a)) {
    assert.equal(list.length, Math.min(10, full[name].length), name);
    assert.ok(list.every(s => s.tiers.includes('live') && s.suite === name), name);
    const got = list.map(s => s.id);
    assert.deepEqual(got, [...got].sort(), `${name} sorted`);
    assert.ok(list.every(s => full[name].some(f => f.id === s.id)), name);
  }
  assert.ok(Object.values(full).every(l => l.length >= 7));
  assert.throws(() => selectScenarios({ subset: 'huge' }), /subset/);
});

// ---- the pin -------------------------------------------------------------------------------------------------------------------

test('pin: avoid and prefer hints are stripped, so a retry cannot pick another model, and the env fields are set', async () => {
  const seen = [];
  const inner = { id: 'ollama', label: 'O', capabilities: {}, status: async () => ({ ready: true }), chat: async function* (req) { seen.push(req.hints); yield { type: 'done' }; }, constrain: async req => { seen.push(req.hints); return {}; } };
  const p = pinProvider(inner, { model: 'jarvis-worker:latest', digest: 'sha256:aaaa1111' });
  assert.equal(p.model, 'jarvis-worker:latest');
  assert.equal(p.modelDigest, 'sha256:aaaa1111');
  assert.equal(p.resolveModel({ avoid: 'x' }), 'jarvis-worker:latest');
  for await (const c of p.chat({ messages: [], hints: { avoid: 'jarvis-worker:latest', prefer: 'fast', tier: 'fast', think: true } })) void c;
  await p.constrain({ messages: [], hints: { avoid: 'jarvis-worker:latest' } });
  assert.deepEqual(seen, [{ tier: 'fast', think: true }, {}]);
});

test('pin: the fetch guard refuses a chat for any other model and passes the pinned one', async () => {
  const got = [];
  const guarded = pinFetch(async u => { got.push(u); return 'ok'; }, 'jarvis-worker:latest');
  assert.equal(await guarded('http://127.0.0.1:11434/api/chat', { body: JSON.stringify({ model: 'jarvis-worker:latest' }) }), 'ok');
  await assert.rejects(guarded('http://127.0.0.1:11434/api/chat', { body: JSON.stringify({ model: 'other:latest' }) }), /pin violated/);
  assert.equal(await guarded('http://127.0.0.1:11434/api/tags', {}), 'ok');
  assert.equal(got.length, 2);
});

// ---- runs ------------------------------------------------------------------------------------------------------------------------

const fakeProvider = (reply = 'Otters are playful animals.') => ({
  id: 'fake', label: 'Fake', capabilities: { tools: true, logprobs: false, reasoning: false },
  status: async () => ({ ready: true, detail: 'fake' }),
  chat: async function* () { yield { type: 'token', text: reply }; yield { type: 'done', usage: {} }; },
});
const suites = (...lists) => lists.map((l, i) => ({ name: ['tools', 'memory', 'cognitive', 'longrun'][i], scenarios: () => l }));
const three = () => suites([sc('live.one'), sc('live.two'), sc('live.three')]);
// gitState is fixed, so a resume here never depends on the state of the repository the tests run in (the fingerprint tests are in eval-intel-live-fingerprint.test.js)
const base = o => ({ host: 'http://127.0.0.1:11434', model: 'jarvis-worker:latest', fetch: fakeOllama(), gitState: { gitSha: 'a'.repeat(40), dirty: false, tree: null }, ...o });
const ALL_SIX = ['live.one#0', 'live.one#1', 'live.three#0', 'live.three#1', 'live.two#0', 'live.two#1'];

test('runLive: 3 scenarios x 2 trials with a fake provider give a valid live report with Wilson intervals and a resume file', async () => {
  await withTmp(async dir => {
    const made = [];
    const progress = [];
    const resumeFile = path.join(dir, 'resume.jsonl');
    const report = await runLive(base({
      suites: three(), subset: 'full', trials: 2, outDir: dir, resumeFile, onProgress: p => progress.push(p),
      providerFactory: o => { made.push(`${o.scenario.id}#${o.trial}`); return fakeProvider(); },
    }));
    assert.equal(report.tier, 'live');
    assert.equal(report.schemaVersion, SCHEMA_VERSION);
    assert.equal(report.results.length, 6);
    assert.deepEqual(made, ALL_SIX);
    assert.equal(Object.values(report.statusCounts).reduce((a, b) => a + b, 0), 6);
    assert.equal(report.statusCounts.error, 0, JSON.stringify(report.results.filter(r => r.status === 'error')));
    assert.equal(report.env.model, 'jarvis-worker:latest');
    assert.equal(report.env.modelDigest, 'sha256:aaaa1111');
    assert.ok(Object.values(report.metrics).some(m => m.k !== undefined && Array.isArray(m.ci)), 'a rate metric has a Wilson interval');
    assert.deepEqual(progress.map(p => p.done), [1, 2, 3, 4, 5, 6]);
    assert.ok(progress.every(p => p.total === 6 && typeof p.id === 'string' && Number.isInteger(p.trial) && typeof p.status === 'string'));
    assert.equal(fs.readFileSync(resumeFile, 'utf8').trim().split('\n').length, 6);
    assert.ok(fs.existsSync(report.live.files.json) && fs.existsSync(report.live.files.md));
    assert.equal(JSON.parse(fs.readFileSync(report.live.files.json, 'utf8')).tier, 'live');
  });
});

test('runLive: an interrupted run resumes without redoing the finished trials', async () => {
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'resume.jsonl');
    const ac = new AbortController();
    const first = [], second = [];
    const partial = await runLive(base({
      suites: three(), subset: 'full', trials: 2, resumeFile, signal: ac.signal,
      onProgress: p => { if (p.done === 3) ac.abort(); },
      providerFactory: o => { first.push(`${o.scenario.id}#${o.trial}`); return fakeProvider(); },
    }));
    assert.equal(first.length, 3);
    assert.equal(partial.results.length, 3);
    assert.equal(partial.live.complete, false);
    const full = await runLive(base({ suites: three(), subset: 'full', trials: 2, resumeFile, providerFactory: o => { second.push(`${o.scenario.id}#${o.trial}`); return fakeProvider(); } }));
    assert.equal(second.length, 3);
    assert.deepEqual([...first, ...second].sort(), ALL_SIX);
    assert.equal(full.results.length, 6);
    assert.equal(full.live.complete, true);
    assert.equal(full.live.resumed, 3);
    assert.equal(fs.readFileSync(resumeFile, 'utf8').trim().split('\n').length, 6);
    const again = [];
    await runLive(base({ suites: three(), subset: 'full', trials: 2, resumeFile, providerFactory: o => { again.push(o); return fakeProvider(); } }));
    assert.equal(again.length, 0);
  });
});

test('runLive: a corrupt last line (an interrupted write) is ignored with a warning and its trial is redone', async () => {
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'resume.jsonl');
    await runLive(base({ suites: three(), subset: 'full', trials: 1, resumeFile, providerFactory: () => fakeProvider() }));
    const lines = fs.readFileSync(resumeFile, 'utf8').trim().split('\n');
    fs.writeFileSync(resumeFile, `${lines.slice(0, 2).join('\n')}\n{"id":"live.two","trial":0,"res`);
    const warned = [], redone = [];
    const report = await runLive(base({ suites: three(), subset: 'full', trials: 1, resumeFile, onWarning: w => warned.push(w), providerFactory: o => { redone.push(o.scenario.id); return fakeProvider(); } }));
    assert.equal(redone.length, 1);
    assert.ok(warned.some(w => /corrupt/i.test(w)), warned.join('|'));
    assert.equal(report.results.length, 3);
    const after = fs.readFileSync(resumeFile, 'utf8').trim().split('\n');
    assert.equal(after.length, 3);
    after.forEach(l => JSON.parse(l));   // the file is whole again
  });
});

test('runLive: trials recorded for another model digest are not reused', async () => {
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'resume.jsonl');
    await runLive(base({ suites: three(), subset: 'full', trials: 1, resumeFile, providerFactory: () => fakeProvider() }));
    const changed = { models: [{ ...TAGS.models[0], digest: 'sha256:cccc3333' }, TAGS.models[1]] };
    const redone = [], warned = [];
    await runLive(base({ fetch: fakeOllama({ tags: changed }), suites: three(), subset: 'full', trials: 1, resumeFile, onWarning: w => warned.push(w), providerFactory: o => { redone.push(o.scenario.id); return fakeProvider(); } }));
    assert.equal(redone.length, 3);
    assert.ok(warned.some(w => /different model|digest/i.test(w)));
  });
});

test('runLive: trials recorded under another seed are not reused, and the seed is written to every line', async () => {
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'resume.jsonl');
    await runLive(base({ suites: three(), subset: 'full', trials: 1, seed: 1, resumeFile, providerFactory: () => fakeProvider() }));
    const lines = fs.readFileSync(resumeFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(lines.map(l => l.seed), [1, 1, 1]);
    const redone = [], warned = [];
    const second = await runLive(base({ suites: three(), subset: 'full', trials: 1, seed: 2, resumeFile, onWarning: w => warned.push(w), providerFactory: o => { redone.push(o.scenario.id); return fakeProvider(); } }));
    assert.equal(redone.length, 3, 'a different seed redoes every trial');
    assert.equal(second.live.resumed, 0);
    assert.ok(warned.some(w => /different model, digest or seed/.test(w)), warned.join(' | '));
    const same = [];
    await runLive(base({ suites: three(), subset: 'full', trials: 1, seed: 2, resumeFile, providerFactory: o => { same.push(o); return fakeProvider(); } }));
    assert.equal(same.length, 0, 'the same seed resumes');
  });
});

test('resume: readResume filters by seed (a line from before the seed was recorded counts as the seed asked for), and peek checks no digest and rewrites nothing', () => {
  const { readResume } = require('../eval/intel/live/resume');
  const line = o => JSON.stringify({ trial: 0, model: 'm', digest: 'd1', result: { status: 'pass' }, ...o });
  return withTmp(async dir => {
    const file = path.join(dir, 'resume.jsonl');
    const text = `${[line({ id: 'a', seed: 1 }), line({ id: 'b', seed: 2 }), line({ id: 'c' }), line({ id: 'd', seed: 1, digest: 'd2' })].join('\n')}\n{"id":"e","tri`;
    fs.writeFileSync(file, text);
    const peek = readResume(file, { model: 'm', seed: 1, peek: true });
    assert.deepEqual([...peek.done.keys()].sort(), ['a#0', 'c#0', 'd#0'], 'peek: the digest is not checked');
    assert.equal(fs.readFileSync(file, 'utf8'), text, 'peek leaves a corrupt line for the run to report');
    const run = readResume(file, { model: 'm', digest: 'd1', seed: 1 });
    assert.deepEqual([...run.done.keys()].sort(), ['a#0', 'c#0']);
    assert.ok(run.warnings.some(w => /corrupt/.test(w)) && run.warnings.some(w => /2 recorded trials were for a different model, digest or seed/.test(w)), run.warnings.join(' | '));
  });
});

test('runLive: a failed preflight rejects with its message and runs nothing', async () => {
  let made = 0;
  await assert.rejects(runLive(base({ fetch: fakeOllama({ down: true }), suites: three(), providerFactory: () => { made++; return fakeProvider(); } })), /Ollama is not reachable/);
  await assert.rejects(runLive(base({ model: 'missing-one', suites: three(), providerFactory: () => { made++; return fakeProvider(); } })), /not installed/);
  assert.equal(made, 0);
});

test('runLive: preflight warnings reach onWarning and the report', async () => {
  const warned = [];
  const report = await runLive(base({ fetch: fakeOllama({ ps: { models: [{ name: 'other:latest' }] } }), suites: suites([sc('live.one')]), trials: 1, onWarning: w => warned.push(w), providerFactory: () => fakeProvider() }));
  assert.equal(warned.length, 1);
  assert.match(warned[0], /shared GPU/);
  assert.deepEqual(report.live.warnings, warned);
});

test('runLive: a model that never answers times out into an error result, not a crash', async () => {
  const hang = { ...fakeProvider(), chat: async function* (req) { await new Promise(resolve => req.signal.addEventListener('abort', resolve, { once: true })); throw new Error('aborted'); } };
  const report = await runLive(base({ suites: suites([sc('live.slow')]), trials: 1, turnTimeoutMs: 80, providerFactory: () => hang }));
  assert.equal(report.results.length, 1);
  assert.equal(report.results[0].status, 'error');
});

test('runLive: the run is sandboxed: the provider and the tools see the denied network, and nothing reaches the global fetch', async () => {
  const sandbox = [];
  const spy = {
    ...fakeProvider(),
    chat: async function* () {
      await globalThis.fetch('http://127.0.0.1:11434/api/tags').then(() => sandbox.push('reached'), e => sandbox.push(e.message));
      yield { type: 'token', text: 'Otters are playful animals.' };
      yield { type: 'done', usage: {} };
    },
  };
  await runLive(base({ suites: suites([sc('live.one')]), trials: 1, providerFactory: () => spy }));
  assert.ok(sandbox.length >= 1 && sandbox.every(m => /network disabled in eval/.test(m)), sandbox.join('|'));
  assert.deepEqual(leaked, []);
});

test('runLive: the default provider is the Ollama provider pinned to the model: every chat names it, even when a retry would pick another', async () => {
  let chats = 0;
  const fetch = fakeOllama({
    chat: () => (++chats === 1 ? json({ error: 'model crashed' }, 500) : ndjson([{ message: { content: 'Otters are playful animals.' } }, { done: true }])),
  });
  const report = await runLive(base({ fetch, suites: suites([sc('live.one'), sc('live.two')]), trials: 1 }));
  const bodies = fetch.calls.filter(c => c.path === '/api/chat').map(c => c.body);
  assert.ok(bodies.length >= 3, `chat calls: ${bodies.length}`);   // the failed one, its retry, and the second scenario
  assert.ok(bodies.every(b => b.model === 'jarvis-worker:latest'), JSON.stringify(bodies.map(b => b.model)));
  assert.equal(report.env.model, 'jarvis-worker:latest');
  assert.equal(report.results.length, 2);
  assert.equal(report.statusCounts.error, 0);
});

// ---- infrastructure errors, notes and crash safety (fix round 1) ---------------------------------------------------------------------

const hangingProvider = () => ({ ...fakeProvider(), chat: async function* (req) { await new Promise(resolve => req.signal.addEventListener('abort', resolve, { once: true })); throw new Error('aborted'); } });
const five = () => suites(['live.a', 'live.b', 'live.c', 'live.d', 'live.e'].map(i => sc(i)));

test('runLive: an infrastructure error is not saved as done: a rerun redoes it', async () => {
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'resume.jsonl');
    let n = 0;
    const flaky = () => (++n === 2 ? hangingProvider() : fakeProvider());   // the second trial times out, the others answer
    const first = await runLive(base({ suites: three(), subset: 'full', trials: 1, resumeFile, turnTimeoutMs: 80, providerFactory: flaky }));
    assert.equal(first.statusCounts.error, 1);
    assert.equal(fs.readFileSync(resumeFile, 'utf8').trim().split('\n').length, 2);   // the error was not written
    const redone = [];
    const second = await runLive(base({ suites: three(), subset: 'full', trials: 1, resumeFile, providerFactory: o => { redone.push(o.scenario.id); return fakeProvider(); } }));
    assert.deepEqual(redone, ['live.three']);   // the scenarios sort one, three, two: the second one ran was live.three
    assert.equal(second.statusCounts.error, 0);
    assert.equal(second.results.length, 3);
  });
});

test('runLive: the run stops after 3 infrastructure errors in a row, with a clear message, and a rerun resumes', async () => {
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'resume.jsonl');
    const warned = [], made = [];
    const stopped = await runLive(base({ suites: five(), subset: 'full', trials: 1, resumeFile, turnTimeoutMs: 60, onWarning: w => warned.push(w), providerFactory: o => { made.push(o.scenario.id); return hangingProvider(); } }));
    assert.equal(made.length, 3);
    assert.equal(stopped.live.complete, false);
    assert.match(stopped.live.stopped, /Ollama stopped answering .*3 trials in a row.*restart it, then rerun with the same --out to resume/);
    assert.ok(warned.some(w => /stopped answering/.test(w)));
    assert.ok(!fs.existsSync(resumeFile) || fs.readFileSync(resumeFile, 'utf8').trim() === '');
    const redone = [];
    const full = await runLive(base({ suites: five(), subset: 'full', trials: 1, resumeFile, providerFactory: o => { redone.push(o.scenario.id); return fakeProvider(); } }));
    assert.equal(redone.length, 5);
    assert.equal(full.live.complete, true);
    assert.equal(full.statusCounts.error, 0);
  });
});

test('runLive: an answer between infrastructure errors resets the count', async () => {
  let n = 0;
  const pattern = [true, true, false, true, true];   // two errors, an answer, two errors: never 3 in a row
  const report = await runLive(base({ suites: five(), subset: 'full', trials: 1, turnTimeoutMs: 60, providerFactory: () => (pattern[n++] ? hangingProvider() : fakeProvider()) }));
  assert.equal(report.results.length, 5);
  assert.equal(report.live.complete, false);   // 4 trials have no saved result yet
  assert.equal(report.live.stopped, null);
  assert.equal(report.statusCounts.error, 4);
});

// EF2 (o): only infrastructure errors count toward the stop, and the message blames Ollama only for one
const byPattern = (pattern, log = []) => { let n = 0; return () => { const k = pattern[n++] ?? 'answer'; log.push(k); if (k === 'crash') throw new Error('factory broke'); return k === 'hang' ? hangingProvider() : fakeProvider(); }; };

test('runLive (o): harness crashes are not infrastructure: five in a row do not stop the run and nothing blames Ollama', async () => {
  const warned = [];
  const report = await runLive(base({ suites: five(), subset: 'full', trials: 1, onWarning: w => warned.push(w), providerFactory: byPattern(['crash', 'crash', 'crash', 'crash', 'crash']) }));
  assert.equal(report.results.length, 5, 'every scenario was tried');
  assert.equal(report.statusCounts.error, 5);
  assert.equal(report.live.stopped, null);
  assert.deepEqual(warned.filter(w => /Ollama/.test(w)), []);
});

test('runLive (o): a crash inside an infrastructure streak neither counts nor ends it; the third infrastructure error stops the run and names Ollama', async () => {
  const made = [];
  const report = await runLive(base({ suites: five(), subset: 'full', trials: 1, turnTimeoutMs: 60, providerFactory: byPattern(['hang', 'crash', 'hang', 'hang', 'answer'], made) }));
  assert.deepEqual(made, ['hang', 'crash', 'hang', 'hang'], 'stopped after the third timeout, not after the third error');
  assert.match(report.live.stopped, /^Ollama stopped answering \(3 trials in a row ended in an error, the last: .*timed out/);
  const answered = await runLive(base({ suites: five(), subset: 'full', trials: 1, turnTimeoutMs: 60, providerFactory: byPattern(['hang', 'hang', 'crash', 'answer', 'hang']) }));
  assert.equal(answered.live.stopped, null, 'an answer ends the streak');
});

test('stopMessage (o): an error that says the model or its host failed names Ollama; any other error is worded without a cause', () => {
  assert.match(stopMessage(3, 'Model timed out'), /^Ollama stopped answering \(3 trials in a row ended in an error, the last: Model timed out\); restart it, then rerun with the same --out to resume$/);
  assert.match(stopMessage(3, 'Ollama is not running'), /^Ollama stopped answering/);
  const neutral = stopMessage(3, 'factory broke');
  assert.doesNotMatch(neutral, /Ollama|restarting/);
  assert.match(neutral, /^3 trials in a row ended in an error, the last: factory broke; find the cause, then rerun with the same --out to resume$/);
});

test('runLive: a harness crash (a thrown provider factory) is an error result that is not saved either', async () => {
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'resume.jsonl');
    const report = await runLive(base({ suites: suites([sc('live.one')]), trials: 1, resumeFile, providerFactory: () => { throw new Error('factory broke'); } }));
    assert.equal(report.statusCounts.error, 1);
    assert.ok(!fs.existsSync(resumeFile) || fs.readFileSync(resumeFile, 'utf8').trim() === '');
  });
});

test('runLive: without --model the report notes that production config may name another model; with --model it does not', async () => {
  const none = await runLive({ host: 'http://127.0.0.1:11434', fetch: fakeOllama(), suites: suites([sc('live.one')]), trials: 1, providerFactory: () => fakeProvider() });
  assert.equal(none.live.notes.length, 1);
  assert.match(none.live.notes[0], /production config may name a different model \(e\.g\. jarvis-worker8\); pass --model to match/);
  const given = await runLive(base({ suites: suites([sc('live.one')]), trials: 1, providerFactory: () => fakeProvider() }));
  assert.deepEqual(given.live.notes, []);
});

test('resume: a valid last line without a trailing newline is not glued to the next record', async () => {
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'resume.jsonl');
    await runLive(base({ suites: three(), subset: 'full', trials: 1, resumeFile, providerFactory: () => fakeProvider() }));
    const lines = fs.readFileSync(resumeFile, 'utf8').trim().split('\n');
    fs.writeFileSync(resumeFile, lines.slice(0, 2).join('\n'));   // whole lines, no newline at the end
    const redone = [];
    const report = await runLive(base({ suites: three(), subset: 'full', trials: 1, resumeFile, providerFactory: o => { redone.push(o.scenario.id); return fakeProvider(); } }));
    assert.equal(redone.length, 1);
    const after = fs.readFileSync(resumeFile, 'utf8').trim().split('\n');
    assert.equal(after.length, 3);
    after.forEach(l => JSON.parse(l));
    assert.ok(fs.readFileSync(resumeFile, 'utf8').endsWith('\n'));
    assert.equal(report.results.length, 3);
  });
});

test('resume: a corrupt line is removed through a temp file and rename, never in place', async () => {
  const { readResume } = require('../eval/intel/live/resume');
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'resume.jsonl');
    const good = JSON.stringify({ id: 'a', trial: 0, result: { status: 'pass' } });
    fs.writeFileSync(resumeFile, `${good}\n{"id":"b","tri`);
    const inode = fs.statSync(resumeFile).ino;
    const { done, warnings } = readResume(resumeFile);
    assert.equal(done.size, 1);
    assert.match(warnings[0], /corrupt/);
    assert.equal(fs.readFileSync(resumeFile, 'utf8'), `${good}\n`);
    assert.deepEqual(fs.readdirSync(dir), ['resume.jsonl']);   // no temp file left behind
    assert.notEqual(fs.statSync(resumeFile).ino, inode);       // a new file was renamed over it
  });
});
