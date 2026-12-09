'use strict';
// Listening to the PC on the phone (2026-12-08): what the PC plays, streamed to the phone app, which plays it like a music app
// (headphones, the car, the lock screen). The music still plays on the PC; the phone hears the PC's own output a second or so later.
// media/audio-tap.ps1 captures the default output device (WASAPI loopback: everything the PC plays, never a microphone) as 16-bit
// stereo PCM. One tap serves every listener and runs only while someone listens.
// The stream (one HTTP response, no end): a 16-byte head, then audio.
//   head  'JVA1', codec (0 = 16-bit PCM, 1 = IMA ADPCM), channels (2), 0, 0, rate (uint32 LE), frames per block (uint32 LE, ADPCM only)
//   PCM   interleaved little-endian samples, as the tap gives them (about 1.5 Mbit/s at 48 kHz): 'high'
//   ADPCM blocks of 1024 frames: per channel a 4-byte head (int16 LE predictor, uint8 step index, 0), then 1024 bytes of 4-bit codes,
//         frame by frame, left then right, low nibble first (about 400 kbit/s, a quarter of PCM): 'saver', for mobile data
// A listener whose network can't keep up loses whole chunks (or blocks) rather than falling further and further behind.
const childProcess = require('node:child_process');
const { identify } = require('../media/service');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'media', 'audio-tap.ps1');
const BLOCK = 1024;
const STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209,
  230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
  3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];
const clamp16 = v => (v > 32767 ? 32767 : v < -32768 ? -32768 : v);

// one sample → its 4-bit code, moving st ({ pred, index }) exactly as the decoder will
function encodeSample(s, st) {
  let diff = s - st.pred, code = 0;
  if (diff < 0) { code = 8; diff = -diff; }
  let step = STEP[st.index], vp = step >> 3;
  if (diff >= step) { code |= 4; diff -= step; vp += step; }
  step >>= 1;
  if (diff >= step) { code |= 2; diff -= step; vp += step; }
  step >>= 1;
  if (diff >= step) { code |= 1; vp += step; }
  st.pred = clamp16(code & 8 ? st.pred - vp : st.pred + vp);
  st.index = Math.max(0, Math.min(88, st.index + INDEX[code & 7]));
  return code;
}
function decodeSample(code, st) {
  const step = STEP[st.index];
  let vp = step >> 3;
  if (code & 4) vp += step;
  if (code & 2) vp += step >> 1;
  if (code & 1) vp += step >> 2;
  st.pred = clamp16(code & 8 ? st.pred - vp : st.pred + vp);
  st.index = Math.max(0, Math.min(88, st.index + INDEX[code & 7]));
  return st.pred;
}

// stereo IMA ADPCM, a block at a time; state carries over so the sound has no seams, and each block names its start state
function createAdpcm() {
  const st = [{ pred: 0, index: 0 }, { pred: 0, index: 0 }];
  let pending = Buffer.alloc(0);
  // pcm (16-bit stereo) → whole blocks; the rest waits for more
  return function encode(pcm) {
    pending = pending.length ? Buffer.concat([pending, pcm]) : pcm;
    const out = [];
    const bytes = BLOCK * 4;
    let at = 0;
    while (pending.length - at >= bytes) {
      const b = Buffer.alloc(8 + BLOCK);
      for (let c = 0; c < 2; c++) { b.writeInt16LE(st[c].pred, c * 4); b[c * 4 + 2] = st[c].index; }
      for (let i = 0; i < BLOCK; i++) {
        const l = encodeSample(pending.readInt16LE(at + i * 4), st[0]);
        const r = encodeSample(pending.readInt16LE(at + i * 4 + 2), st[1]);
        b[8 + i] = l | (r << 4);
      }
      out.push(b);
      at += bytes;
    }
    pending = pending.subarray(at);
    return out;
  };
}

// a block → 16-bit stereo PCM (the phone does the same in Kotlin; here for the tests)
function decodeBlock(b) {
  const st = [0, 1].map(c => ({ pred: b.readInt16LE(c * 4), index: b[c * 4 + 2] }));
  const n = b.length - 8, out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    out.writeInt16LE(decodeSample(b[8 + i] & 15, st[0]), i * 4);
    out.writeInt16LE(decodeSample(b[8 + i] >> 4, st[1]), i * 4 + 2);
  }
  return out;
}

function head(codec, rate) {
  const h = Buffer.alloc(16);
  h.write('JVA1', 0, 'latin1'); h[4] = codec; h[5] = 2; h.writeUInt32LE(rate, 8); h.writeUInt32LE(codec === 1 ? BLOCK : 0, 12);
  return h;
}

// A PC that mixes at 96 or 192 kHz would send the phone 2 to 4 times the data for nothing it can hear: down to 48 kHz (44.1 kHz for
// its multiples), through a windowed-sinc low-pass so nothing folds back. Integer factors only; any other rate passes through as it is.
// → { rate, push(pcm16 stereo Buffer) → Buffer }
function createResampler(inRate) {
  const outRate = inRate > 48000 && inRate % 44100 === 0 ? 44100 : inRate > 48000 && inRate % 48000 === 0 ? 48000 : inRate;
  const k = inRate / outRate;
  if (k === 1) return { rate: inRate, push: b => b };
  const taps = 16 * k + 1, mid = (taps - 1) / 2, fc = 0.45 / k;   // cutoff at 0.9 of the new Nyquist
  const h = new Float64Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - mid, sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (taps - 1));   // Blackman
    h[i] = sinc * w; sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  // the last taps-1 input frames, carried over so the filter has no seams; phase: input frames to skip before the next output
  let histL = new Float64Array(taps - 1), histR = new Float64Array(taps - 1), phase = 0;
  return {
    rate: outRate,
    push(b) {
      const n = b.length >> 2, all = taps - 1 + n;
      const L = new Float64Array(all), R = new Float64Array(all);
      L.set(histL); R.set(histR);
      for (let i = 0; i < n; i++) { L[taps - 1 + i] = b.readInt16LE(i * 4); R[taps - 1 + i] = b.readInt16LE(i * 4 + 2); }
      const out = [];
      let at = phase;
      for (; at + taps <= all; at += k) {
        let l = 0, r = 0;
        for (let j = 0; j < taps; j++) { l += L[at + j] * h[j]; r += R[at + j] * h[j]; }
        out.push(clamp16(Math.round(l)), clamp16(Math.round(r)));
      }
      phase = at - n;   // where the next output starts, counted in the history that is kept
      histL = L.slice(all - (taps - 1)); histR = R.slice(all - (taps - 1));
      const o = Buffer.alloc(out.length * 2);
      for (let i = 0; i < out.length; i++) o.writeInt16LE(out[i], i * 2);
      return o;
    },
  };
}

// The capture process, shared: on(listener) starts it if needed; the returned off() stops it a moment after the last one leaves.
// listener: { format(rate), data(pcm Buffer), end(reason) }
// Which apps the phone hears: the media apps playing now (else every media app Windows knows), plus Jarvis itself for its voice.
// Chat apps are never included, so their pings stay on the PC. state: media service state(). → { apps: ['chrome'], pids: [1234] }
const LEFT_OUT = /discord|slack|teams|skype|zoom|whatsapp|telegram|signal|messenger/i;
function listenTargets(state, selfPid = process.pid) {
  const all = (state?.sessions || []).filter(s => !LEFT_OUT.test(`${s.app} ${s.id}`));
  const playing = all.filter(s => s.status === 'playing');
  const apps = [...new Set((playing.length ? playing : all).map(s => String(s.process || identify(s.id).proc || '').toLowerCase()).filter(a => a && !LEFT_OUT.test(a)))].sort();
  return { apps, pids: selfPid ? [selfPid] : [] };
}
const targetKey = t => (t ? `${(t.apps || []).join(',')}|${(t.pids || []).join(',')}` : '');

// targets: optional async () → { apps, pids }. Without it (or when it gives nothing) the whole output device is captured.
// While capturing, targets is asked again every watchMs; a change (a different app starts playing) restarts the capture on it.
function createAudioTap({ spawn = childProcess.spawn, script = SCRIPT, log = () => {}, platform = process.platform, graceMs = 5000, targets = null, watchMs = 5000 } = {}) {
  const listeners = new Set();
  let proc = null, rate = null, stopTimer = null, fails = 0, rs = null, key = '', starting = false, watch = null;

  async function ask() {
    if (!targets) return null;
    try { return await targets(); } catch (err) { log(`listen: could not pick the apps to hear: ${err.message}`); return null; }
  }

  function watchTargets() {
    if (watch || !targets) return;
    watch = setInterval(async () => {
      if (!proc || !listeners.size || starting) return;
      const t = await ask();
      if (!t || !proc || targetKey(t) === key) return;
      log(`listen: now hearing ${t.apps.join(', ') || 'Jarvis only'}`);
      const k = proc; proc = null; k.kill();
      spawnTap(t);
    }, watchMs);
    watch.unref?.();
  }

  function start() {
    if (proc || starting) return;
    if (!targets) { spawnTap(null); return; }
    starting = true;
    ask().then(t => { starting = false; if (listeners.size && !proc) spawnTap(t); });
  }

  function spawnTap(t) {
    key = targetKey(t);
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script];
    if (t && (t.apps?.length || t.pids?.length)) args.push('-Apps', (t.apps || []).join(','), '-Pids', (t.pids || []).join(','));
    watchTargets();
    rate = null;
    const kid = spawn('powershell.exe', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    proc = kid;
    let headBuf = Buffer.alloc(0), rest = Buffer.alloc(0), err = '';
    kid.stdout.on('data', d => {
      if (rate === null) {
        headBuf = Buffer.concat([headBuf, d]);
        const nl = headBuf.indexOf(10);
        if (nl < 0) { if (headBuf.length > 200) kid.kill(); return; }
        let inRate = 0;
        try { const h = JSON.parse(headBuf.subarray(0, nl).toString('utf8')); inRate = Number(h.rate); if (h.mode === 'device' && key) log('listen: per-app capture is not available, so the phone hears every app on the PC'); } catch { inRate = 0; }
        if (!(inRate >= 8000 && inRate <= 384000)) { rate = 0; log('listen: the audio tap sent a bad head'); kid.kill(); return; }
        rs = createResampler(inRate);
        rate = rs.rate;
        fails = 0;
        for (const l of listeners) l.format(rate);
        d = headBuf.subarray(nl + 1);
      }
      // whole frames only (4 bytes), so every listener's audio stays aligned
      const all = rest.length ? Buffer.concat([rest, d]) : d;
      const whole = all.length - (all.length % 4);
      rest = all.subarray(whole);
      if (whole) { const chunk = rs.push(all.subarray(0, whole)); if (chunk.length) for (const l of listeners) l.data(chunk); }
    });
    kid.stderr.on('data', d => { err = (err + d).slice(-400); });
    kid.on('error', e => { err = e.message; });
    kid.on('exit', code => {
      if (proc !== kid) return;
      proc = null;
      if (!listeners.size) return;
      fails++;
      log(`listen: the audio tap stopped (${code}${err ? `: ${err.trim().split('\n').pop()}` : ''})`);
      // a new default output device ends the capture: start again on it; give up after a few quick failures
      if (fails > 3) { for (const l of [...listeners]) l.end('The PC\'s audio could not be captured.'); listeners.clear(); return; }
      setTimeout(() => { if (listeners.size) start(); }, 500 * fails).unref?.();
    });
  }

  function on(l) {
    if (platform !== 'win32') { l.end('Listening needs the PC (Windows).'); return () => {}; }
    clearTimeout(stopTimer); stopTimer = null;
    listeners.add(l);
    if (rate) l.format(rate);
    start();
    return () => {
      listeners.delete(l);
      if (!listeners.size && proc) { clearTimeout(stopTimer); stopTimer = setTimeout(() => { if (!listeners.size && proc) { const k = proc; proc = null; k.kill(); clearInterval(watch); watch = null; } }, graceMs); stopTimer.unref?.(); }
    };
  }

  return { on, get running() { return !!proc; }, get listeners() { return listeners.size; }, stop: () => { listeners.clear(); clearInterval(watch); watch = null; if (proc) { const k = proc; proc = null; k.kill(); } } };
}

// One phone's stream on an HTTP response. quality 'high' (PCM) or 'saver' (ADPCM). Returns stop().
// maxBufferMs: more than this waiting to go out (a slow network) and new audio is dropped until it drains.
function streamTo(res, tap, { quality = 'high', maxBufferMs = 1500, log = () => {} } = {}) {
  const codec = quality === 'saver' ? 1 : 0;
  const encode = codec === 1 ? createAdpcm() : null;
  let rate = null, done = false, dropped = 0;
  const finish = () => { if (done) return; done = true; off(); try { res.end(); } catch { /* gone */ } };
  const limit = () => (rate || 48000) * (codec === 1 ? 1 : 4) * maxBufferMs / 1000;
  const off = tap.on({
    format(r) {
      if (rate !== null) { if (r !== rate) finish(); return; }   // a restarted tap at another rate would garble this stream: end it, the phone reconnects
      rate = r;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' });
      res.write(head(codec, r));
    },
    data(pcm) {
      if (done || rate === null) return;
      const parts = encode ? encode(pcm) : [pcm];
      for (const p of parts) {
        if (res.writableLength > limit()) { dropped++; continue; }
        res.write(p);
      }
    },
    end(reason) {
      if (done) return;
      if (rate === null && !res.headersSent) {
        done = true;
        try { res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ error: reason })); } catch { /* gone */ }
        return;
      }
      finish();
    },
  });
  res.on('close', () => { if (dropped) log(`listen: ${dropped} chunk(s) dropped for a slow network`); finish(); });
  return finish;
}

module.exports = { listenTargets, createResampler, createAudioTap, streamTo, createAdpcm, decodeBlock, encodeSample, decodeSample, head, BLOCK };
