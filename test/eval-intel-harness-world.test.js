'use strict';
// Tests for two fixes of eval task EF1 in the harness: a denied web request must fail at once and leave no timer behind (item b), and every
// tool run is recorded with who started it, the model or the task runner (item e).
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { createPublicFetch } = require('../src/core/net/public-fetch');
const { DENIED, deniedSync, deniedRequest } = require('../eval/intel/harness/hosts');
const { createHarness } = require('../eval/intel/harness');
const { scenarios } = require('../eval/intel/suites/longrun');

const timers = () => process.getActiveResourcesInfo().filter(r => r === 'Timeout').length;
const settle = () => new Promise(resolve => setImmediate(resolve));

// ---- (b) a denied request leaves no timer ----------------------------------------------------------------------------------------

test('denied web request (b): it rejects as a network failure, names the denial, and leaves no timer', async () => {
  const web = createPublicFetch({ request: deniedRequest, lookup: deniedSync });
  const before = timers();
  await assert.rejects(web.get('https://example.com/'), err => err.code === 'NETWORK' && err.message.includes(DENIED));
  await settle();
  assert.equal(timers(), before, 'the request timeout was cleared');
});

test('denied web request (b): the redirect hop and a bad URL end the same way, with no timer', async () => {
  const web = createPublicFetch({ request: deniedRequest, lookup: deniedSync });
  const before = timers();
  await assert.rejects(web.get('https://example.org/a?b=1'), /could not reach example\.org/);
  await assert.rejects(web.get('http://example.com/'), err => err.code === 'BLOCKED', 'a refused URL never reaches the transport');
  await settle();
  assert.equal(timers(), before);
});

test('denied web request (b), control: the old transport (a request that throws at once) does leave a timer, so the check above can fail', async () => {
  const web = createPublicFetch({ request: deniedSync, lookup: deniedSync, timeoutMs: 60 });
  const before = timers();
  await assert.rejects(web.get('https://example.com/'), /network disabled in eval/);
  assert.equal(timers(), before + 1, 'the timer the old transport left');
  await new Promise(resolve => setTimeout(resolve, 120));   // let it fire so this test leaves nothing behind
});

test('denied web request (b): a process that makes one denied search ends at once instead of waiting out the 10 s request timer', t => {
  const code = `const { createPublicFetch } = require('./src/core/net/public-fetch'); const { deniedRequest, deniedSync } = require('./eval/intel/harness/hosts');
    createPublicFetch({ request: deniedRequest, lookup: deniedSync }).get('https://example.com/').then(() => console.log('resolved'), e => console.log(e.code));`;
  const t0 = Date.now();   // logged, not asserted: a timer that kept the process open runs past the 8 s spawn timeout, which fails the status check below
  const r = spawnSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 8000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'NETWORK');
  t.diagnostic(`the process took ${Date.now() - t0} ms`);
});

// ---- (e) the origin of a tool run -----------------------------------------------------------------------------------------------

test('origin (e): the model\'s call is recorded as "model" and the steps the task runner ran as "task"', async () => {
  const s = scenarios({ tier: 'det', seed: 1 }).find(x => x.id === 'longrun.5-transient');
  assert.ok(s, 'the scenario exists');
  const { trace } = await createHarness({ tier: 'det' }).run(s);
  assert.equal(trace.error, undefined);
  const runs = trace.turns.flatMap(t => t.toolRuns);
  const origins = name => runs.filter(r => r.name === name).map(r => r.origin);
  assert.deepEqual(origins('task_run'), ['model'], 'the model started the task');
  assert.deepEqual(origins('get_time'), ['task']);
  assert.deepEqual(origins('list_timers'), ['task', 'task'], 'the transient failure and its retry are both the runner\'s');
  assert.ok(runs.every(r => r.origin === 'model' || r.origin === 'task'), 'every run has an origin');
});

test('origin (e): a call the model makes by itself, in a turn of a scenario with no task, is never "task"', async () => {
  const s = { id: 'harness.origin.plain', suite: 'tools', title: 'plain', tiers: ['det'], steps: [{ kind: 'user', text: 'what time is it', script: { calls: [{ name: 'get_time' }], reply: '{{result:get_time}}' } }] };
  const { trace } = await createHarness({ tier: 'det' }).run(s);
  const runs = trace.turns[0].toolRuns;
  assert.ok(runs.length >= 1);
  assert.deepEqual([...new Set(runs.map(r => r.origin))], ['model']);
});
