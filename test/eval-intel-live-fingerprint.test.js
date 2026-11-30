'use strict';
// A resumed live trial must be a trial of THIS scenario on THIS code (final fix wave I3). Every line of the resume file carries a fingerprint: a hash of the scenario's JSON, the git
// sha, and whether the working tree is dirty (with a hash of its changes). A line whose fingerprint differs from the run's is foreign: redone, with a warning that says how many and why.
// A changed scenario, a changed sha and a changed dirty state each redo the trial; an unchanged one is resumed. No test here reaches Ollama (a fake fetch and a fake provider).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runLive } = require('../eval/intel/live/run');
const { readResume } = require('../eval/intel/live/resume');
const { fingerprint, foreignReason } = require('../eval/intel/live/fingerprint');
const { main } = require('../eval/intel/cli');
const { selectScenarios } = require('../eval/intel/live/select');
const { DEFAULTS } = require('../src/core/config');

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const CLEAN = { gitSha: SHA, dirty: false, tree: null };
const TAGS = { models: [{ name: 'jarvis-worker:latest', digest: 'sha256:aaaa1111', capabilities: ['completion', 'tools'] }] };
const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const fetchOllama = async url => (new URL(String(url)).pathname === '/api/tags' ? json(TAGS) : json({ models: [] }));
const provider = () => ({
  id: 'fake', label: 'Fake', capabilities: { tools: true, logprobs: false, reasoning: false }, status: async () => ({ ready: true, detail: 'fake' }),
  chat: async function* () { yield { type: 'token', text: 'Otters are playful animals.' }; yield { type: 'done', usage: {} }; },
});
const sc = (id, text = 'tell me about otters') => ({ id, suite: 'tools', title: id, tiers: ['live'], tags: [], steps: [{ kind: 'user', text, expect: { reply: { includes: ['otter'] } } }] });
const suite = list => [{ name: 'tools', scenarios: () => list }];
const LIST = () => [sc('live.one'), sc('live.two'), sc('live.three')];

const withTmp = async fn => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-fp-')); try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };
// one run of the three scenarios; returns { redone: ids that were run, warned, report }
async function run(resumeFile, { list = LIST(), git = CLEAN } = {}) {
  const redone = [], warned = [];
  const report = await runLive({
    host: 'http://127.0.0.1:11434', model: 'jarvis-worker:latest', fetch: fetchOllama, suites: suite(list), subset: 'full', trials: 1, resumeFile, gitState: git,
    onWarning: w => warned.push(w), providerFactory: o => { redone.push(o.scenario.id); return provider(); },
  });
  return { redone, warned, report };
}

test('fingerprint: the scenario hash follows the scenario JSON (not the key order), and foreignReason names what differs', () => {
  const a = fingerprint(sc('x'), CLEAN);
  assert.deepEqual(fingerprint(sc('x'), CLEAN), a);
  assert.deepEqual(fingerprint({ title: 'x', ...sc('x') }, CLEAN).scenario, a.scenario, 'key order does not matter');
  assert.notEqual(fingerprint(sc('x', 'tell me about seals'), CLEAN).scenario, a.scenario);
  assert.equal(foreignReason(a, a), null);
  assert.equal(foreignReason(fingerprint(sc('x', 'other'), CLEAN), a), 'scenario');
  assert.equal(foreignReason(fingerprint(sc('x'), { ...CLEAN, gitSha: OTHER_SHA }), a), 'code');
  assert.equal(foreignReason(fingerprint(sc('x'), { ...CLEAN, dirty: true, tree: 't1' }), a), 'code');
  assert.equal(foreignReason(fingerprint(sc('x'), { gitSha: SHA, dirty: true, tree: 't1' }), fingerprint(sc('x'), { gitSha: SHA, dirty: true, tree: 't2' })), 'code', 'two different dirty trees on one sha');
  assert.equal(foreignReason(undefined, a), 'unrecorded');
  assert.equal(foreignReason({}, a), 'scenario');
});

test('resume: an unchanged scenario on unchanged code is resumed, and every line carries its fingerprint', () => withTmp(async dir => {
  const file = path.join(dir, 'r.jsonl');
  const first = await run(file);
  assert.equal(first.redone.length, 3);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(Object.fromEntries(lines.map(l => [l.id, l.fp])), Object.fromEntries(LIST().map(s => [s.id, fingerprint(s, CLEAN)])));
  const second = await run(file);
  assert.deepEqual(second.redone, [], 'nothing is redone');
  assert.equal(second.report.live.resumed, 3);
  assert.deepEqual(second.warned, []);
}));

test('resume: a changed scenario is redone, the others are resumed, and the warning says how many and why', () => withTmp(async dir => {
  const file = path.join(dir, 'r.jsonl');
  await run(file);
  const changed = [sc('live.one'), sc('live.two', 'tell me about seals'), sc('live.three')];
  const second = await run(file, { list: changed });
  assert.deepEqual(second.redone, ['live.two']);
  assert.equal(second.report.live.resumed, 2);
  assert.ok(second.warned.some(w => /1 recorded trial .*scenario that changed/.test(w)), second.warned.join('|'));
  assert.equal(second.report.results.length, 3);
  const third = await run(file, { list: changed });
  assert.deepEqual(third.redone, [], 'the redone trial is saved, so the next run resumes it');
}));

test('resume: a changed git sha redoes every trial, with a warning naming the code', () => withTmp(async dir => {
  const file = path.join(dir, 'r.jsonl');
  await run(file);
  const second = await run(file, { git: { ...CLEAN, gitSha: OTHER_SHA } });
  assert.deepEqual(second.redone.sort(), ['live.one', 'live.three', 'live.two']);
  assert.equal(second.report.live.resumed, 0);
  assert.ok(second.warned.some(w => /3 recorded trials .*another commit or working tree/.test(w)), second.warned.join('|'));
}));

test('resume: a clean tree that became dirty, and a dirty tree that changed, are redone; the same dirty tree is resumed', () => withTmp(async dir => {
  const file = path.join(dir, 'r.jsonl');
  const dirty = tree => ({ gitSha: SHA, dirty: true, tree });
  await run(file);
  assert.equal((await run(file, { git: dirty('t1') })).redone.length, 3, 'clean -> dirty');
  assert.equal((await run(file, { git: dirty('t1') })).redone.length, 0, 'the same dirty tree resumes');
  assert.equal((await run(file, { git: dirty('t2') })).redone.length, 3, 'edited again');
}));

test('resume: lines with no fingerprint (written before it existed) are not trusted, and are redone with a warning', () => withTmp(async dir => {
  const file = path.join(dir, 'r.jsonl');
  await run(file);
  const bare = fs.readFileSync(file, 'utf8').trim().split('\n').map(l => { const e = JSON.parse(l); delete e.fp; return JSON.stringify(e); });
  fs.writeFileSync(file, `${bare.join('\n')}\n`);
  const second = await run(file);
  assert.equal(second.redone.length, 3);
  assert.ok(second.warned.some(w => /3 recorded trials .*no fingerprint/.test(w)), second.warned.join('|'));
}));

test('readResume: an entry for an id outside the plan is neither reused nor reported as foreign', () => withTmp(async dir => {
  const file = path.join(dir, 'r.jsonl');
  const fp = fingerprint(sc('a'), CLEAN);
  fs.writeFileSync(file, `${JSON.stringify({ id: 'elsewhere', trial: 0, model: 'm', digest: 'd', seed: 1, fp, result: { status: 'pass' } })}\n`);
  const r = readResume(file, { model: 'm', digest: 'd', seed: 1, fingerprints: id => (id === 'a' ? fp : undefined) });
  assert.deepEqual(r.warnings, []);
  assert.equal(r.done.has('a#0'), false);
}));

test('main live: the "resuming N" count uses the same rule: a changed sha or scenario is not counted', () => withTmp(async dir => {
  const ids = selectScenarios({ suites: ['tools'], subset: 'smoke', seed: 1 }).tools;
  const file = path.join(dir, 'live-resume.jsonl');
  const model = DEFAULTS.ollama.model;
  const line = (s, fp) => JSON.stringify({ id: s.id, trial: 0, model, digest: 'd', seed: 1, ...(fp ? { fp } : {}), result: { status: 'pass' } });
  const stale = { ...fingerprint(ids[1], CLEAN), scenario: 'deadbeef' };
  fs.writeFileSync(file, `${[line(ids[0], fingerprint(ids[0], CLEAN)), line(ids[1], stale), line(ids[2])].join('\n')}\n`);
  const resumes = async git => {
    const out = [];
    const report = { tier: 'live', schemaVersion: 1, env: {}, startedAt: 's', finishedAt: 'f', statusCounts: {}, metrics: {}, byTag: {}, results: [], live: { notes: [], complete: true } };
    const io = { stdout: t => out.push(t), stderr: () => {}, gitState: git, runLive: async () => report };
    assert.equal(await main(['--tier', 'live', '--suite', 'tools', '--out', dir], io), 0);
    return /resuming (\d+) finished trials? from/.exec(out.join(''))?.[1] ?? null;
  };
  assert.equal(await resumes(CLEAN), '1', 'only the line with a matching fingerprint');
  assert.equal(await resumes({ ...CLEAN, gitSha: OTHER_SHA }), null, 'another commit: nothing resumes');
}));

// ---- I4: an untagged --model is the model the preflight tags :latest ---------------------------------------------------------------

test('main live: an untagged --model counts the trials a run recorded under its :latest name, and another tag does not', () => withTmp(async dir => {
  const s = selectScenarios({ suites: ['tools'], subset: 'smoke', seed: 1 }).tools[0];
  const file = path.join(dir, 'live-resume.jsonl');
  fs.writeFileSync(file, `${JSON.stringify({ id: s.id, trial: 0, model: 'jarvis-worker8:latest', digest: 'd', seed: 1, fp: fingerprint(s, CLEAN), result: { status: 'pass' } })}\n`);
  const resumes = async model => {
    const out = [];
    const report = { tier: 'live', schemaVersion: 1, env: {}, startedAt: 's', finishedAt: 'f', statusCounts: {}, metrics: {}, byTag: {}, results: [], live: { notes: [], complete: true } };
    const io = { stdout: t => out.push(t), stderr: () => {}, gitState: CLEAN, runLive: async () => report };
    assert.equal(await main(['--tier', 'live', '--suite', 'tools', '--out', dir, '--model', model], io), 0);
    return /resuming (\d+) finished trials? from/.exec(out.join(''))?.[1] ?? null;
  };
  assert.equal(await resumes('jarvis-worker8'), '1', 'untagged');
  assert.equal(await resumes('jarvis-worker8:latest'), '1', 'tagged');
  assert.equal(await resumes('jarvis-worker8:q4'), null, 'another tag is another model');
  assert.equal(await resumes('other'), null, 'another model');
}));
