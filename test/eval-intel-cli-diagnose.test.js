'use strict';
// Tests for the `diagnose` subcommand of the eval CLI (F1): the dispatch, its flags, its exit codes, and that nothing of a trace's reply text reaches stdout or stderr.
// NOTHING here may reach Ollama or the network: runDiagnose gets a fake fetch, a fake provider and a fixed git state through the io.runDiagnose seam.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { main, parseArgs, parseDiagnose } = require('../eval/intel/cli');
const { runDiagnose } = require('../eval/intel/diagnose');
const { createScriptedModel } = require('../eval/intel/models/scripted');

const realFetch = globalThis.fetch;
const leaked = [];
test.before(() => { globalThis.fetch = async url => { leaked.push(String(url)); throw new Error('test fetch guard: the diagnose CLI tests must not use the network'); }; });
test.after(() => { globalThis.fetch = realFetch; assert.deepEqual(leaked, [], 'something used the global fetch'); });

const withTmp = async fn => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-diagcli-')); try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };
const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const fetchStub = async url => {
  const p = new URL(String(url)).pathname;
  if (p === '/api/tags') return json({ models: [{ name: 'jarvis-worker:latest', digest: 'sha256:aaaa1111', capabilities: ['completion', 'tools'] }] });
  return json({ models: [] });
};
const GIT = { gitSha: 'b'.repeat(40), dirty: false, tree: null };
const REPLY = 'ZEBRA-REPLY-TEXT';
const SECRET = 'QUOKKA-TRACE-TEXT';
const saying = () => ({
  id: 'say', label: 'Say', capabilities: { tools: true, logprobs: false, reasoning: false },
  async status() { return { ready: true, detail: 'say', contextMax: 8192 }; },
  async* chat() { yield { type: 'token', text: REPLY }; yield { type: 'done' }; },
});
const recovers = args => (args.arm === 'control' ? saying() : createScriptedModel({ seed: args.seed, groupOf: args.groupOf }));

const run = async (argv, over = {}) => {
  const out = [], err = [];
  const code = await main(argv, { stdout: t => out.push(t), stderr: t => err.push(t), ...over });
  return { code, stdout: out.join(''), stderr: err.join('') };
};
const seamed = (providerFactory, over = {}) => ({ runDiagnose: opts => runDiagnose({ ...opts, providerFactory, fetch: fetchStub, gitState: GIT, ...over }) });
const ROW = (id, status) => ({ id, suite: 'tools', tier: 'live', trial: 0, tags: [], expectedGap: null, status, checks: [{ step: 0, check: 'reply.includes', ok: false, detail: SECRET }], invariants: [], counts: {} });
const writeReport = (dir, rows) => { const file = path.join(dir, 'live.json'); fs.writeFileSync(file, JSON.stringify({ tier: 'live', seedSet: [1], env: { model: 'jarvis-worker:latest' }, results: rows })); return file; };

test('(g) diagnose --from a report runs, prints ids, causes and counts, and no reply or trace text', async () => {
  await withTmp(async dir => {
    const from = writeReport(dir, [ROW('tools.nd-time', 'fail'), ROW('tools.arg-timer', 'fail')]);
    const out = path.join(dir, 'out');
    const r = await run(['diagnose', '--from', from, '--ablations', 'offer-expected', '--trials', '1', '--out', out], seamed(recovers));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /tools\.nd-time/);
    assert.match(r.stdout, /offer-expected/);
    assert.match(r.stdout, /\| cause \| lean \| scenarios \| share \|/);
    assert.match(r.stdout, /\[\d+\] tools\.nd-time@control trial 0: fail/);
    for (const text of [REPLY, SECRET]) {
      assert.ok(!r.stdout.includes(text) && !r.stderr.includes(text), `${text} leaked to the console`);
    }
    const files = fs.readdirSync(out);
    assert.ok(files.some(f => f.endsWith('-diagnose.json')) && files.some(f => f.endsWith('-diagnose.md')) && files.includes('diagnose-resume.jsonl'));
  });
});

test('a report with nothing to diagnose prints "nothing to diagnose", exits 0 and never starts a run', async () => {
  await withTmp(async dir => {
    const from = writeReport(dir, [ROW('tools.nd-time', 'pass'), ROW('tools.arg-timer', 'gap-closed'), ROW('mem.upd', 'error')]);
    const r = await run(['diagnose', '--from', from], { runDiagnose: opts => runDiagnose({ ...opts, fetch: () => { throw new Error('no preflight expected'); }, gitState: GIT }) });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^nothing to diagnose\n/);
    assert.match(r.stdout, /1 error row is out of scope/);
  });
});

test('exit 1 on a preflight failure and on an incomplete run; the message says what to do', async () => {
  await withTmp(async dir => {
    const from = writeReport(dir, [ROW('tools.nd-time', 'fail')]);
    const down = async () => { throw new TypeError('fetch failed'); };
    const a = await run(['diagnose', '--from', from, '--out', path.join(dir, 'a')], seamed(recovers, { fetch: down }));
    assert.equal(a.code, 1);
    assert.match(a.stderr, /diagnose not started or failed: Ollama is not reachable/);
    const dead = () => ({ id: 'dead', label: 'Dead', capabilities: { tools: true, logprobs: false, reasoning: false }, async status() { return { ready: true, detail: 'd', contextMax: 8192 }; }, chat() { throw new Error('Ollama is not running'); } });
    const b = await run(['diagnose', '--from', from, '--trials', '4', '--out', path.join(dir, 'b')], seamed(dead));
    assert.equal(b.code, 1);
    assert.match(b.stderr, /the run is not complete: Ollama stopped answering/);
    assert.match(b.stderr, /run the same command again with the same --out to resume/);
  });
});

test('a missing --from file exits 1 with a message, and an unknown ablation or flag is a usage error (exit 2)', async () => {
  const missing = await run(['diagnose', '--from', path.join(os.tmpdir(), 'jc-no-such.json')]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /cannot read/);
  const noFrom = await run(['diagnose']);
  assert.equal(noFrom.code, 2);
  assert.match(noFrom.stderr, /--from is required/);
  assert.match(noFrom.stderr, /usage: node eval\/intel\/cli\.js diagnose/);
  const bad = await run(['diagnose', '--from', 'x.json', '--ablations', 'offer-expected,nope']);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /unknown ablation "nope"/);
  assert.equal((await run(['diagnose', '--from', 'x.json', '--tier', 'det'])).code, 2);
  assert.equal((await run(['diagnose', '--from', 'x.json', '--trials', '0'])).code, 2);
});

test('flags parse: --ablations is a comma list, --trials and --seed are whole numbers, --seed defaults to the report', () => {
  const o = parseDiagnose(['--from', 'r.json', '--ablations', 'offer-expected, clean-context ,offer-expected', '--trials', '2', '--seed=7', '--model', 'jarvis-worker8']);
  assert.deepEqual(o.ablations, ['offer-expected', 'clean-context']);
  assert.equal(o.trials, 2);
  assert.equal(o.seed, 7);
  assert.equal(o.model, 'jarvis-worker8');
  assert.ok(path.isAbsolute(o.from));
  const d = parseDiagnose(['--from', 'r.json']);
  assert.equal(d.trials, 3);
  assert.equal(d.seed, undefined);
  assert.equal(d.ablations, undefined);
  assert.match(d.out.replace(/\\/g, '/'), /eval\/intel\/out\/diagnose$/);
  assert.deepEqual(parseDiagnose(['--help']), { help: true });
});

test('diagnose --help prints the diagnose usage; the --tier path and its errors are unchanged', async () => {
  const help = await run(['diagnose', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /usage: node eval\/intel\/cli\.js diagnose --from PATH/);
  const tier = await run([]);
  assert.equal(tier.code, 2);
  assert.match(tier.stderr, /--tier is required: det or live/);
  const stray = await run(['replay-not-yet']);
  assert.equal(stray.code, 2);
  assert.match(stray.stderr, /unexpected argument "replay-not-yet"/);
  assert.throws(() => parseArgs(['--tier', 'det', '--from', 'x']), /unknown flag --from/);
});
