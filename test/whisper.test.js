const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { pickSttModel, createWhisperStt, cleanTranscript } = require('../src/core/voice/whisper');

function fakeSpawn() {
  const kids = [];
  const spawn = (exe, args) => {
    const k = new EventEmitter();
    k.exe = exe; k.args = args; k.stdout = new EventEmitter(); k.stderr = new EventEmitter();
    k.kill = () => { k.killed = true; k.emit('exit', null); };
    kids.push(k);
    return k;
  };
  spawn.kids = kids;
  return spawn;
}
const exists = () => true;

test('whisper: starts one server on 127.0.0.1 lazily, posts WAV, returns clean text', async () => {
  const spawn = fakeSpawn();
  const posts = [];
  let up = false;
  const fetch = async (url, opts = {}) => {
    if (!up) throw new Error('ECONNREFUSED');
    if (url.endsWith('/inference')) {
      posts.push(opts);
      return { ok: true, json: async () => ({ text: ' What time is it?\n' }) };
    }
    return { ok: true, text: async () => 'ok' };
  };
  const stt = createWhisperStt({ exe: 'C:/w/whisper-server.exe', model: 'C:/w/base.en.bin', port: 47810, spawn, fetch, exists, prompt: 'JARVIS, Ollama' });
  setTimeout(() => { up = true; }, 30);
  const text = await stt.transcribe(new Int16Array(16000), 16000);
  assert.equal(text, 'What time is it?');
  assert.equal(spawn.kids.length, 1);
  const a = spawn.kids[0].args;
  assert.ok(a.includes('--host') && a[a.indexOf('--host') + 1] === '127.0.0.1');
  assert.equal(a[a.indexOf('--port') + 1], '47810');
  assert.equal(a[a.indexOf('-m') + 1], 'C:/w/base.en.bin');
  const form = posts[0].body;
  assert.equal(form.get('response_format'), 'verbose_json');
  assert.equal(form.get('temperature'), '0');
  assert.equal(form.get('prompt'), 'JARVIS, Ollama');
  assert.equal((await form.get('file').arrayBuffer()).byteLength, 44 + 32000);
  await stt.transcribe(new Int16Array(160), 16000);
  assert.equal(spawn.kids.length, 1, 'server reused');
  stt.close();
  assert.equal(spawn.kids[0].killed, true);
});

test('whisper: not ready when files are missing; status ready when present', async () => {
  const none = createWhisperStt({ exe: 'x', model: 'y', spawn: fakeSpawn(), fetch: async () => ({ ok: true }), exists: () => false });
  assert.equal((await none.status()).ready, false);
  await assert.rejects(none.transcribe(new Int16Array(10), 16000), /not installed/);
  const ok = createWhisperStt({ exe: 'x', model: 'y', spawn: fakeSpawn(), fetch: async () => ({ ok: true }), exists });
  assert.equal((await ok.status()).ready, true);
});

test('whisper: server that never comes up → clear error, and a crash restarts it next time', async () => {
  const spawn = fakeSpawn();
  const stt = createWhisperStt({ exe: 'x', model: 'y', spawn, fetch: async () => { throw new Error('down'); }, exists, startTimeoutMs: 80 });
  await assert.rejects(stt.transcribe(new Int16Array(10), 16000), /did not start/);
  spawn.kids[0].emit('exit', 1);
  await assert.rejects(stt.transcribe(new Int16Array(10), 16000), /did not start/);
  assert.equal(spawn.kids.length, 2);
  stt.close();
});

test('cleanTranscript: drops whisper noise tags and blank results', () => {
  assert.equal(cleanTranscript(' [BLANK_AUDIO] '), '');
  assert.equal(cleanTranscript('(music) Hello there. [Applause]'), 'Hello there.');
  assert.equal(cleanTranscript(' you'), '', 'one-word "you" is the classic silence hallucination');
  assert.equal(cleanTranscript(' Jarvis, play music.'), 'Jarvis, play music.');
});

test('whisper: speech longer than the window is split at a quiet point and joined', async () => {
  const spawn = fakeSpawn();
  const sizes = [];
  const fetch = async (url, opts = {}) => {
    if (url.endsWith('/inference')) {
      sizes.push((await opts.body.get('file').arrayBuffer()).byteLength - 44);
      return { ok: true, json: async () => ({ text: sizes.length === 1 ? ' First part.' : ' second part.' }) };
    }
    return { ok: true };
  };
  const stt = createWhisperStt({ exe: 'x', model: 'y', spawn, fetch, exists, maxChunkSec: 2 });
  // 3 s: loud, a quiet gap around 1.8 s, loud
  const pcm = new Int16Array(48000).map((_, i) => (i > 28000 && i < 30000 ? 0 : (i % 50) * 400 - 10000));
  const text = await stt.transcribe(pcm, 16000);
  assert.equal(text, 'First part. second part.');
  assert.equal(sizes.length, 2);
  assert.ok(sizes[0] / 2 > 28000 && sizes[0] / 2 < 30500, `cut at ${sizes[0] / 2}`);
  assert.equal(sizes[0] + sizes[1], 96000);
  assert.ok(spawn.kids[0].args.includes('-ac'));
  stt.close();
});

test('whisperModelPath: configured file under engines/whisper; missing or unsafe → default, one warning', () => {
  const { whisperModelPath, DEFAULT_STT_MODEL } = require('../src/core/voice/whisper');
  const path = require('node:path');
  const dir = path.join('E', 'whisper');
  const has = new Set([path.join(dir, 'ggml-small.en-q5_1.bin'), path.join(dir, DEFAULT_STT_MODEL)]);
  const logs = [];
  const log = (...a) => logs.push(a.join(' '));
  const exists = p => has.has(p);
  assert.equal(DEFAULT_STT_MODEL, 'ggml-base.en.bin');
  assert.equal(whisperModelPath({ dir, name: 'ggml-small.en-q5_1.bin', exists, log }), path.join(dir, 'ggml-small.en-q5_1.bin'));
  assert.equal(logs.length, 0);
  assert.equal(whisperModelPath({ dir, name: 'ggml-medium.bin', exists, log }), path.join(dir, DEFAULT_STT_MODEL));
  assert.match(logs[0], /ggml-medium\.bin.*not found.*ggml-base\.en\.bin/);
  for (const bad of ['../x.bin', String.raw`C:\x.bin`, 'a/b.bin', '']) assert.equal(whisperModelPath({ dir, name: bad, exists, log }), path.join(dir, DEFAULT_STT_MODEL), bad);
});

test('cleanTranscript: any bracketed sound description is noise (seen on fan/white/pink noise in the bench)', () => {
  for (const t of ['(machine whirring)', '[sound of rain]', '[static]', '(engine revving)', '[SOUND]', ' (wind blowing) [typing] ']) assert.equal(cleanTranscript(t), '', t);
  assert.equal(cleanTranscript('[sound of rain] Jarvis, what time is it?'), 'Jarvis, what time is it?');
});

test('whisper: gpu server uses flash attention and no -ng/-ac; cpu server uses -ng and the short window', async () => {
  const mk = gpu => { const spawn = fakeSpawn(); createWhisperStt({ exe: 'x', model: 'small', cpuModel: 'base', gpu, spawn, fetch: async () => ({ ok: true }), exists }).warm(); return spawn; };
  const g = mk(true), c = mk(false);
  await new Promise(r => setTimeout(r, 20));
  const ga = g.kids[0].args, ca = c.kids[0].args;
  assert.ok(ga.includes('-fa') && !ga.includes('-ng') && !ga.includes('-ac'));
  assert.equal(ga[ga.indexOf('-m') + 1], 'small');
  assert.ok(ca.includes('-ng') && ca.includes('-ac'));
  assert.equal(ca[ca.indexOf('-m') + 1], 'base');
});

test('whisper: a GPU server that never comes up restarts once on the CPU with the CPU model', async () => {
  const spawn = fakeSpawn(); const logs = [];
  let n = 0;
  const fetch = async () => { if (spawn.kids.length < 2) throw new Error('down'); n++; return { ok: true }; };
  const stt = createWhisperStt({ exe: 'x', model: 'small', cpuModel: 'base', gpu: true, spawn, fetch, exists, startTimeoutMs: 80, log: m => logs.push(m) });
  assert.equal(await stt.warm(), true);
  assert.equal(spawn.kids.length, 2);
  const a = spawn.kids[1].args;
  assert.equal(a[a.indexOf('-m') + 1], 'base');
  assert.ok(a.includes('-ng'));
  assert.ok(logs.some(l => /GPU did not start/.test(l)));
  stt.close();
});

test('whisper: pickSttModel keeps small.en on the GPU and drops to base.en on the CPU', () => {
  assert.equal(pickSttModel({ sttModel: 'ggml-small.en-q5_1.bin', sttGpu: true }), 'ggml-small.en-q5_1.bin');
  assert.equal(pickSttModel({ sttModel: 'ggml-small.en-q5_1.bin', sttGpu: false }), 'ggml-base.en.bin');
  assert.equal(pickSttModel({ sttModel: 'ggml-distil-small.en.bin', sttGpu: false }), 'ggml-distil-small.en.bin');
});

// ---- GPU start failure: the reason is logged, the CPU takes over, the GPU is tried again while idle ----

function gpuRig({ gpuUp = () => false, retryMs = [10, 10] } = {}) {
  const spawn = fakeSpawn();
  const logs = [];
  const timers = [];
  const setTimer = (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; };
  const clearTimer = t => { if (t) t.cleared = true; };
  const live = () => spawn.kids.filter(k => !k.killed).at(-1);
  const isGpu = k => k && k.args.includes('-fa');
  const fetch = async url => {
    const k = live();
    if (!k || (isGpu(k) && !gpuUp())) throw new Error('ECONNREFUSED');
    if (url.endsWith('/inference')) return { ok: true, json: async () => ({ text: isGpu(k) ? 'gpu words' : 'cpu words' }) };
    return { ok: true };
  };
  const stt = createWhisperStt({ exe: 'x', model: 'small', cpuModel: 'base', gpu: true, spawn, fetch, exists, startTimeoutMs: 60, log: m => logs.push(m), gpuRetryMs: retryMs, setTimer, clearTimer });
  const fire = async () => { const t = timers.filter(x => !x.cleared && !x.fired && x.ms !== 3000).at(-1); t.fired = true; t.fn(); await new Promise(r => setTimeout(r, 120)); };
  return { stt, spawn, logs, timers, fire, live, isGpu };
}

test('whisper: a GPU start that fails logs what the server said and falls back to the CPU at once', async () => {
  const r = gpuRig();
  setTimeout(() => r.spawn.kids[0].stderr.emit('data', 'whisper_backend_init_gpu: no CUDA device\nerror: failed to init\n'), 5);
  assert.equal(await r.stt.warm(), true);
  const line = r.logs.find(l => l.startsWith('whisper GPU did not start'));
  assert.match(line, /server said: .*failed to init/);
  assert.equal(r.isGpu(r.live()), false);
  assert.match((await r.stt.status()).detail, /CPU/);
  assert.equal(await r.stt.transcribe(new Int16Array(1600), 16000), 'cpu words');
});

test('whisper: after a fallback the GPU is tried again while idle, and the CPU server is replaced', async () => {
  let gpuOk = false;
  const r = gpuRig({ gpuUp: () => gpuOk });
  await r.stt.warm();
  const cpu = r.live();
  gpuOk = true;                 // the slow boot is over
  await r.fire();
  assert.equal(cpu.killed, true);
  assert.equal(r.isGpu(r.live()), true);
  assert.ok(r.logs.includes('whisper back on the GPU'));
  assert.match((await r.stt.status()).detail, /GPU/);
  assert.equal(await r.stt.transcribe(new Int16Array(1600), 16000), 'gpu words');
});

test('whisper: a GPU retry waits while a phrase is being transcribed', async () => {
  let gpuOk = false;
  const r = gpuRig({ gpuUp: () => gpuOk });
  await r.stt.warm();
  const cpu = r.live();
  const phrase = r.stt.transcribe(new Int16Array(1600), 16000);   // in flight: the retry must not kill the server under it
  gpuOk = true;
  r.timers.filter(x => !x.cleared).at(-1).fn();
  assert.equal(cpu.killed, undefined);
  assert.equal(r.timers.at(-1).ms, 5000);                        // postponed a little
  assert.equal(await phrase, 'cpu words');
});

test('whisper: GPU retries stop after the configured number; close() cancels a pending retry', async () => {
  const r = gpuRig({ retryMs: [10, 10] });
  await r.stt.warm();
  await r.fire();               // retry 1 fails -> CPU again, retry 2 scheduled
  await r.fire();               // retry 2 fails -> CPU, no more
  const pending = r.timers.filter(x => !x.cleared && !x.fired && x.ms !== 3000);
  assert.equal(pending.length, 0);
  assert.equal(r.isGpu(r.live()), false);
  const r2 = gpuRig();
  await r2.stt.warm();
  r2.stt.close();
  assert.ok(r2.timers.every(x => x.cleared || x.ms === 3000));
});
