'use strict';
// Tests for runDiagnose (F1): it re-runs the failed rows of a live report in a control arm and in ablation arms, and says which cause each failure has and which ablation recovers it.
// NOTHING here may reach Ollama or the network: preflight gets a fake fetch, every run gets a fake provider, git state is fixed, and a guard fails the file if the global fetch is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runDiagnose, toDiagnoseMarkdown, writeDiagnose } = require('../eval/intel/diagnose');
const { createScriptedModel } = require('../eval/intel/models/scripted');
const { wilson } = require('../eval/intel/report/stats');
const { CAUSES } = require('../eval/intel/diagnose/causes');

const realFetch = globalThis.fetch;
const leaked = [];
test.before(() => { globalThis.fetch = async url => { leaked.push(String(url)); throw new Error('test fetch guard: the diagnose tests must not use the network'); }; });
test.after(() => { globalThis.fetch = realFetch; assert.deepEqual(leaked, [], 'something used the global fetch'); });

const withTmp = async fn => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-diag-')); try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };

// ---- fakes ------------------------------------------------------------------------------------------------------------------

const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const fakeFetch = () => {
  const fn = async url => {
    fn.calls.push(String(url));
    const p = new URL(String(url)).pathname;
    if (p === '/api/tags') return json({ models: [{ name: 'jarvis-worker:latest', digest: 'sha256:aaaa1111', capabilities: ['completion', 'tools'] }] });
    if (p === '/api/ps') return json({ models: [] });
    return json({}, 404);
  };
  fn.calls = [];
  return fn;
};
const GIT = { gitSha: 'a'.repeat(40), dirty: false, tree: null };
const REPLY = 'ZEBRA-REPLY-TEXT';

// a provider that only says one line, whatever it is shown (no tool call: the scenarios below expect one)
const saying = (text, counter) => ({
  id: 'say', label: 'Say', capabilities: { tools: true, logprobs: false, reasoning: false },
  async status() { return { ready: true, detail: 'say', contextMax: 8192 }; },
  async* chat() { if (counter) counter.chats++; yield { type: 'token', text }; yield { type: 'done' }; },
});
// the scripted model, counting its chat calls
const scriptedCounting = (args, counter) => {
  const p = createScriptedModel({ seed: args.seed, groupOf: args.groupOf });
  return { ...p, chat: req => { counter.chats++; return p.chat(req); } };
};
// control arm: the model says REPLY and calls nothing (every row below fails); any ablation arm: the scripted model (it passes the det rows)
const recoversUnder = counter => args => (args.arm === 'control' ? saying(REPLY, counter) : scriptedCounting(args, counter));
// every arm passes
const alwaysPasses = counter => args => scriptedCounting(args, counter);

const ROW = (id, status = 'fail') => ({ id, suite: 'tools', tier: 'live', trial: 0, tags: [], expectedGap: null, status, checks: [], invariants: [], counts: {} });
const liveReport = (rows, extra = {}) => ({ tier: 'live', seedSet: [1], env: { model: 'jarvis-worker:latest' }, results: rows, ...extra });

const IDS = ['tools.nd-time', 'tools.arg-timer'];
const base = (over = {}) => ({ from: liveReport(IDS.map(id => ROW(id))), ablations: ['offer-expected'], trials: 2, fetch: fakeFetch(), gitState: GIT, ...over });

// ---- (a) recovery -----------------------------------------------------------------------------------------------------------

test('two failures that pass under offer-expected: recovered 2 of 2 with the Wilson interval of (2, 2)', async () => {
  const counter = { chats: 0 };
  const report = await runDiagnose(base({ providerFactory: recoversUnder(counter) }));
  assert.deepEqual(report.failed, IDS.slice().sort());
  assert.equal(report.complete, true);
  assert.deepEqual(report.notReproduced, []);
  assert.deepEqual(report.unknown, []);
  const a = report.byAblation['offer-expected'];
  assert.equal(a.recovered, 2);
  assert.equal(a.of, 2);
  assert.equal(a.rate, 1);
  assert.deepEqual(a.ci, wilson(2, 2));
  assert.equal(a.netDelta, 4, 'each scenario goes from 0 of 2 to 2 of 2');
  for (const id of IDS) {
    const s = report.byScenario[id];
    assert.deepEqual(s.control, { passes: 0, n: 2 });
    assert.deepEqual(s.arms['offer-expected'], { passes: 2, n: 2, delta: 2 });
    assert.ok(CAUSES.some(c => c.id === s.cause), `a named cause: ${s.cause}`);
    assert.equal(s.lean, CAUSES.find(c => c.id === s.cause).lean);
    assert.ok(Array.isArray(s.evidence.expected));
  }
  assert.equal(report.det['tools.nd-time'], 'pass');
});

test('byCause counts scenarios by their majority control cause, with shares and lean; unavailable ablations are listed with their reason', async () => {
  const report = await runDiagnose(base({ providerFactory: recoversUnder({ chats: 0 }) }));
  const total = Object.values(report.byCause).reduce((n, c) => n + c.count, 0);
  assert.equal(total, 2);
  for (const [cause, c] of Object.entries(report.byCause)) {
    assert.equal(c.lean, CAUSES.find(x => x.id === cause).lean);
    assert.equal(c.share, c.count / 2);
  }
  assert.deepEqual(report.unavailable.map(u => u.name), ['retry-once']);
  assert.match(report.unavailable[0].reason, /retry loop/);
});

test('an ablation arm that does worse than control is not a recovery and its delta is negative', async () => {
  // control passes sometimes (scripted on trial 0), the arm never does: recovered 0, netDelta < 0
  const factory = args => (args.arm === 'control' && args.trial === 0 ? createScriptedModel({ seed: args.seed, groupOf: args.groupOf }) : saying(REPLY));
  const report = await runDiagnose(base({ from: liveReport([ROW(IDS[0])]), providerFactory: factory }));
  const s = report.byScenario[IDS[0]];
  assert.deepEqual(s.control, { passes: 1, n: 2 });
  assert.deepEqual(s.arms['offer-expected'], { passes: 0, n: 2, delta: -1 });
  assert.equal(report.byAblation['offer-expected'].recovered, 0);
  assert.equal(report.byAblation['offer-expected'].netDelta, -1);
});

// ---- (b) not reproduced -----------------------------------------------------------------------------------------------------

test('a control arm that passes every trial goes to notReproduced and is not attributed', async () => {
  const report = await runDiagnose(base({ providerFactory: alwaysPasses({ chats: 0 }) }));
  assert.deepEqual(report.notReproduced, IDS.slice().sort());
  assert.deepEqual(report.byScenario, {});
  assert.deepEqual(report.byCause, {});
  assert.equal(report.byAblation['offer-expected'].of, 0);
  assert.equal(report.complete, true);
});

// ---- (c) the det cross-check ------------------------------------------------------------------------------------------------

test('a scenario that fails in det too gets the cause of its det result, and det reads fail (an expected-gap row counts)', async () => {
  const report = await runDiagnose(base({ from: liveReport([ROW('tools.nd-wx', 'expected-gap')]), providerFactory: recoversUnder({ chats: 0 }) }));
  assert.equal(report.det['tools.nd-wx'], 'fail');
  const s = report.byScenario['tools.nd-wx'];
  assert.equal(s.cause, 'not-offered');
  assert.equal(s.causeFrom, 'det');
  assert.deepEqual(s.evidence.expected, ['weather_threat']);
});

test('det overrides the live cause: the live model runs the wrong tool (wrong-tool), the scripted model runs nothing (not-called), and the det cause is the one reported', async () => {
  const syn = { id: 'syn.override', suite: 'tools', title: 'det cause wins', tiers: ['det', 'live'], steps: [{ kind: 'user', text: 'What time is it?', expect: { calls: { must: [{ name: 'get_time' }] } } }] };
  const suites = [{ name: 'tools', scenarios: () => [syn] }];
  const wrongTool = () => ({
    id: 'wrong', label: 'Wrong', capabilities: { tools: true, logprobs: false, reasoning: false },
    async status() { return { ready: true, detail: 'w', contextMax: 8192 }; },
    async* chat(req) {
      if ((req.messages || []).some(m => m.role === 'tool')) { yield { type: 'token', text: 'Done.' }; yield { type: 'done' }; return; }
      yield { type: 'tool_call', id: 'c1', name: 'get_weather', args: { place: 'Paris' } }; yield { type: 'done' };
    },
  });
  const report = await runDiagnose(base({ from: liveReport([ROW('syn.override')]), suites, ablations: [], trials: 1, providerFactory: wrongTool }));
  assert.equal(report.det['syn.override'], 'fail');
  const s = report.byScenario['syn.override'];
  assert.equal(s.causeFrom, 'det');
  assert.equal(s.cause, 'not-called');
  assert.equal(s.lean, 'pipeline', 'a fault that shows without a model is a pipeline fault, although not-called leans to the model');
  assert.deepEqual(report.byCauseDet, { 'not-called': { count: 1, share: 1, lean: 'pipeline' } });
  assert.deepEqual(report.byCause, {}, 'a det-sourced scenario is not counted in the live buckets');
  assert.match(toDiagnoseMarkdown(report), /Causes found by the det cross-check[sS]*| not-called | pipeline | 1 | 100% |/);
  // the same scenario with det passing keeps the live cause
  const passingDet = { ...syn, id: 'syn.livecause', steps: [{ ...syn.steps[0], script: { calls: [{ name: 'get_time', args: {} }], reply: 'Noon.' } }] };
  const live = await runDiagnose(base({ from: liveReport([ROW('syn.livecause')]), suites: [{ name: 'tools', scenarios: () => [passingDet] }], ablations: [], trials: 1, providerFactory: wrongTool }));
  assert.equal(live.det['syn.livecause'], 'pass');
  assert.equal(live.byScenario['syn.livecause'].causeFrom, 'live');
  assert.equal(live.byScenario['syn.livecause'].cause, 'wrong-tool');
  assert.equal(live.byScenario['syn.livecause'].lean, 'model', 'a live-sourced cause keeps its own lean');
  assert.deepEqual(live.byCause, { 'wrong-tool': { count: 1, share: 1, lean: 'model' } });
  assert.deepEqual(live.byCauseDet, {});
});

test('a scenario with no det tier has det "n/a" and keeps its live cause', async () => {
  const report = await runDiagnose(base({ from: liveReport([ROW('longrun.fail-replan-live')]), ablations: [], trials: 1, providerFactory: () => saying(REPLY) }));
  assert.equal(report.det['longrun.fail-replan-live'], 'n/a');
  assert.equal(report.byScenario['longrun.fail-replan-live'].causeFrom, 'live');
});

// ---- (d) unknown ids --------------------------------------------------------------------------------------------------------

test('an id no suite defines any more goes to unknown and the run goes on', async () => {
  const report = await runDiagnose(base({ from: liveReport([ROW('tools.gone-forever'), ...IDS.map(id => ROW(id))]), providerFactory: recoversUnder({ chats: 0 }) }));
  assert.deepEqual(report.unknown, ['tools.gone-forever']);
  assert.ok(report.failed.includes('tools.gone-forever'));
  assert.equal(report.byAblation['offer-expected'].of, 2);
  assert.equal(report.complete, true);
});

// ---- (e) nothing to diagnose ------------------------------------------------------------------------------------------------

test('a report with no failures resolves without a preflight (the fetch is never called); pass, gap-closed and error rows are not failures', async () => {
  const fetch = fakeFetch();
  const rows = [ROW('tools.nd-time', 'pass'), ROW('tools.arg-timer', 'gap-closed'), ROW('mem.upd', 'error')];
  const report = await runDiagnose({ from: liveReport(rows), fetch, gitState: GIT, providerFactory: () => { throw new Error('no run expected'); } });
  assert.deepEqual(report.failed, []);
  assert.deepEqual(report.errors, ['mem.upd']);
  assert.equal(report.complete, true);
  assert.deepEqual(fetch.calls, []);
});

test('a report whose only failures are unknown ids runs nothing and does not preflight either', async () => {
  const fetch = fakeFetch();
  const report = await runDiagnose({ from: liveReport([ROW('tools.gone-forever')]), fetch, gitState: GIT });
  assert.deepEqual(report.unknown, ['tools.gone-forever']);
  assert.deepEqual(fetch.calls, []);
});

// ---- (f) Ctrl-C and resume --------------------------------------------------------------------------------------------------

test('an abort after the first trial gives complete false; a rerun with the same resume file runs only the remaining trials', async () => {
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'diagnose-resume.jsonl');
    const from = liveReport([ROW(IDS[0])]);
    const full = { chats: 0 };
    await runDiagnose(base({ from, providerFactory: recoversUnder(full), resumeFile: path.join(dir, 'other.jsonl') }));

    const first = { chats: 0 };
    const controller = new AbortController();
    const partial = await runDiagnose(base({ from, providerFactory: recoversUnder(first), resumeFile, signal: controller.signal, onProgress: () => controller.abort() }));
    assert.equal(partial.complete, false);
    assert.equal(fs.readFileSync(resumeFile, 'utf8').trim().split('\n').length, 1, 'one finished trial saved');
    assert.ok(first.chats > 0 && first.chats < full.chats);

    const second = { chats: 0 };
    const done = await runDiagnose(base({ from, providerFactory: recoversUnder(second), resumeFile }));
    assert.equal(done.complete, true);
    assert.equal(done.resumed, 1);
    assert.equal(second.chats, full.chats - first.chats, 'only the remaining trials call the provider');
    assert.deepEqual(done.byAblation['offer-expected'].recovered, 1);
    assert.equal(done.byScenario[IDS[0]].control.n, 2);
  });
});

test('a resumed control trial keeps its cause: the resume file stores the attribution', async () => {
  await withTmp(async dir => {
    const resumeFile = path.join(dir, 'diagnose-resume.jsonl');
    const first = await runDiagnose(base({ from: liveReport([ROW(IDS[0])]), providerFactory: recoversUnder({ chats: 0 }), resumeFile }));
    const again = await runDiagnose(base({ from: liveReport([ROW(IDS[0])]), providerFactory: () => { throw new Error('everything is resumed'); }, resumeFile }));
    assert.equal(again.resumed, 4);
    assert.equal(again.byScenario[IDS[0]].cause, first.byScenario[IDS[0]].cause);
    assert.deepEqual(again.byScenario[IDS[0]].evidence, first.byScenario[IDS[0]].evidence);
  });
});

// ---- input, errors, output --------------------------------------------------------------------------------------------------

test('from can be the path of a live report JSON or of a live-resume.jsonl (lines carry result)', async () => {
  await withTmp(async dir => {
    const jsonPath = path.join(dir, 'live.json');
    fs.writeFileSync(jsonPath, JSON.stringify(liveReport([ROW(IDS[0])])));
    const jsonlPath = path.join(dir, 'live-resume.jsonl');
    fs.writeFileSync(jsonlPath, `${JSON.stringify({ id: IDS[1], trial: 0, model: 'jarvis-worker:latest', seed: 1, result: ROW(IDS[1]) })}\n${JSON.stringify({ id: IDS[0], trial: 0, result: ROW(IDS[0], 'pass') })}\n`);
    const a = await runDiagnose(base({ from: jsonPath, ablations: [], trials: 1, providerFactory: () => saying(REPLY) }));
    assert.deepEqual(a.failed, [IDS[0]]);
    const b = await runDiagnose(base({ from: jsonlPath, ablations: [], trials: 1, providerFactory: () => saying(REPLY) }));
    assert.deepEqual(b.failed, [IDS[1]]);
  });
});

test('a det report, a missing file and an unknown ablation are refused with a clear message', async () => {
  await assert.rejects(runDiagnose({ from: { tier: 'det', results: [] }, gitState: GIT }), /live report/);
  await assert.rejects(runDiagnose({ from: path.join(os.tmpdir(), 'jc-no-such-report.json'), gitState: GIT }), /cannot read/);
  await assert.rejects(runDiagnose(base({ ablations: ['nope'] })), /unknown ablation "nope"/);
});

test('a preflight failure rejects with its message and runs nothing', async () => {
  const down = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(runDiagnose(base({ fetch: down, providerFactory: () => { throw new Error('no run expected'); } })), /Ollama is not reachable/);
});

test('three infrastructure errors in a row stop the run with complete false', async () => {
  const dead = () => ({ id: 'dead', label: 'Dead', capabilities: { tools: true, logprobs: false, reasoning: false }, async status() { return { ready: true, detail: 'd', contextMax: 8192 }; }, chat() { throw new Error('Ollama is not running'); } });
  const warnings = [];
  const report = await runDiagnose(base({ trials: 4, providerFactory: dead, onWarning: w => warnings.push(w) }));
  assert.equal(report.complete, false);
  assert.match(report.stopped, /Ollama stopped answering/);
});

test('the report is written to outDir as JSON and markdown, and the markdown carries ids, causes and counts but no reply text', async () => {
  await withTmp(async dir => {
    const report = await runDiagnose(base({ providerFactory: recoversUnder({ chats: 0 }), outDir: dir }));
    assert.ok(report.files.json.startsWith(dir) && fs.existsSync(report.files.json));
    const md = fs.readFileSync(report.files.md, 'utf8');
    assert.equal(md, toDiagnoseMarkdown(JSON.parse(fs.readFileSync(report.files.json, 'utf8'))));
    for (const id of IDS) assert.ok(md.includes(id));
    assert.match(md, /offer-expected/);
    assert.ok(!md.includes(REPLY) && !fs.readFileSync(report.files.json, 'utf8').includes(REPLY));
    assert.ok(fs.existsSync(path.join(dir, 'diagnose-resume.jsonl')), 'resume file defaults to outDir');
    const again = writeDiagnose(report, dir);
    assert.ok(fs.existsSync(again.json));
  });
});

test('progress lines carry ids, arms, trials and statuses only', async () => {
  const lines = [];
  await runDiagnose(base({ from: liveReport([ROW(IDS[0])]), providerFactory: recoversUnder({ chats: 0 }), onProgress: p => lines.push(p) }));
  assert.equal(lines.length, 4);
  assert.deepEqual(Object.keys(lines[0]).sort(), ['arm', 'done', 'id', 'status', 'trial']);
  assert.deepEqual(lines.map(l => l.arm), ['control', 'control', 'offer-expected', 'offer-expected']);
});

// ---- final review fixes: T3 #2 (a mixed resume file) and T3 #1 (parse errors say where, never what) ----------------------------------

const line = (id, trial, over = {}) => JSON.stringify({ id, trial, model: 'jarvis-worker:latest', seed: 1, result: ROW(id), ...over });
const runFrom = async (dir, lines, over = {}) => {
  const file = path.join(dir, 'live-resume.jsonl');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const warnings = [];
  const report = await runDiagnose(base({ from: file, ablations: [], trials: 1, providerFactory: () => saying(REPLY), onWarning: w => warnings.push(w), ...over }));
  return { report, warnings };
};

test('T3 #2: a resume file that mixes models keeps the lines of the NEWEST line\'s model and seed, defaults to that model, and warns with the count dropped', async () => {
  await withTmp(async dir => {
    const { report, warnings } = await runFrom(dir, [
      line(IDS[0], 0, { model: 'old-model:1b', seed: 7 }),
      line(IDS[1], 0, { model: 'old-model:1b', seed: 7 }),
      line(IDS[1], 1, { model: 'jarvis-worker:latest', seed: 1 }),
    ]);
    assert.deepEqual(report.failed, [IDS[1]], 'the failures of the other model are not diagnosed');
    assert.equal(report.seed, 1);
    assert.equal(report.env.model, 'jarvis-worker:latest');
    const note = warnings.find(w => /another model or seed/.test(w));
    assert.ok(note, JSON.stringify(warnings));
    assert.match(note, /2 lines of another model or seed dropped/);
    assert.ok(report.warnings.includes(note), 'the warning is in the report too');
  });
});

test('T3 #2: a file of one model and seed drops and warns about nothing; a line that records no model is kept', async () => {
  await withTmp(async dir => {
    const { report, warnings } = await runFrom(dir, [line(IDS[0], 0), line(IDS[1], 0, { model: undefined, seed: undefined })]);
    assert.deepEqual(report.failed, IDS.slice().sort());
    assert.deepEqual(warnings.filter(w => /another model or seed/.test(w)), []);
  });
});

test('T3 #2: of repeated id#trial lines the LAST one counts (a later pass wins over an earlier failure, a later failure over an earlier pass)', async () => {
  await withTmp(async dir => {
    const { report } = await runFrom(dir, [
      line(IDS[0], 0), line(IDS[0], 0, { result: ROW(IDS[0], 'pass') }),   // fail, then pass: passes
      line(IDS[1], 0, { result: ROW(IDS[1], 'pass') }), line(IDS[1], 0),    // pass, then fail: fails
      line(IDS[0], 1),                                                       // another trial of the first one: still a failure
    ]);
    assert.deepEqual(report.failed, IDS.slice().sort());
    const second = await runFrom(dir, [line(IDS[0], 0), line(IDS[0], 0, { result: ROW(IDS[0], 'pass') })]);
    assert.deepEqual(second.report.failed, [], 'the last line of the only trial is a pass');
  });
});

test('T3 #1: a file that is not JSON, and a bad line of a jsonl, are named by position only: no JSON.parse message and no file text is echoed', async () => {
  await withTmp(async dir => {
    const secret = 'QUOKKA-FILE-TEXT';
    const bad = path.join(dir, 'live.json');
    fs.writeFileSync(bad, `{ "results": [ ${secret} `);
    await assert.rejects(runDiagnose(base({ from: bad })), err => {
      assert.match(err.message, /the file is not valid JSON/);
      assert.doesNotMatch(err.message, /QUOKKA|Unexpected|position|token/i);
      return true;
    });
    const { report, warnings } = await runFrom(dir, [line(IDS[0], 0), `{ "id": ${secret}`, line(IDS[1], 0)]);
    assert.deepEqual(report.failed, IDS.slice().sort(), 'the good lines are still read');
    const note = warnings.find(w => /not valid JSON/.test(w));
    assert.match(note, /line 2 is not valid JSON/);
    assert.doesNotMatch(JSON.stringify(warnings), /QUOKKA|Unexpected/);
  });
});
