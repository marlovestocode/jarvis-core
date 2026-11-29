const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createKokoroProcess } = require('../src/core/voice/kokoro-process');
const { createKokoroTts } = require('../src/core/voice/kokoro');

// fake worker: answers each sentence with its length in samples, or dies when told to
function fakeFork() {
  const kids = [];
  const fork = (file, args, opts) => {
    const k = new EventEmitter();
    k.args = args; k.opts = opts; k.sent = [];
    k.send = m => { k.sent.push(m); if (m.text === 'die') setImmediate(() => k.emit('exit', 1)); else setImmediate(() => k.emit('message', { id: m.id, pcm: new Int16Array(m.text.length) })); };
    k.kill = () => { k.killed = true; };
    kids.push(k);
    return k;
  };
  fork.kids = kids;
  return fork;
}

test('kokoro process: one worker for every sentence, started as Node with the samples sent as typed arrays', async () => {
  const fork = fakeFork();
  const p = createKokoroProcess({ dir: 'K', fork, execPath: 'electron.exe', env: {} });
  const [a, b] = await Promise.all([p.synth('Good.', 0.9), p.synth('Good evening.', 0.9)]);
  assert.equal(fork.kids.length, 1);
  assert.ok(a instanceof Int16Array);
  assert.deepEqual([a.length, b.length], [5, 13]);
  const k = fork.kids[0];
  assert.deepEqual(k.args, ['K']);
  assert.equal(k.opts.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(k.opts.serialization, 'advanced');
  assert.deepEqual(k.sent[0], { id: 1, text: 'Good.', speed: 0.9 });
});

test('kokoro process: a worker that dies fails its sentence and is started again for the next', async () => {
  const fork = fakeFork();
  let t = 0;
  const p = createKokoroProcess({ dir: 'K', fork, now: () => (t += 60000) });
  await assert.rejects(p.synth('die', 1), /stopped/);
  assert.equal((await p.synth('ok', 1)).length, 2);
  assert.equal(fork.kids.length, 2);
  assert.equal(p.healthy(), true);
});

test('kokoro process: three quick deaths in a row → not healthy, and the engine reports itself unavailable', async () => {
  const fork = fakeFork();
  const p = createKokoroProcess({ dir: 'K', fork, now: () => 1000 });
  for (let i = 0; i < 3; i++) await assert.rejects(p.synth('die', 1));
  assert.equal(p.healthy(), false);
  await assert.rejects(p.synth('ok', 1), /keeps stopping/);
  assert.equal(fork.kids.length, 3, 'no fourth start');
  const tts = createKokoroTts({ dir: 'K', play: async () => {}, exists: () => true, synthesizer: p });
  assert.equal(tts.available(), false);
  assert.match((await tts.status()).detail, /keeps stopping/);
});

test('kokoro process: close stops the worker and its exit is not logged', async () => {
  const fork = fakeFork(), logs = [];
  const p = createKokoroProcess({ dir: 'K', fork, log: m => logs.push(m) });
  await p.synth('hi', 1);
  p.close();
  assert.equal(fork.kids[0].killed, true);
  fork.kids[0].emit('exit', null);
  assert.deepEqual(logs, []);
});
