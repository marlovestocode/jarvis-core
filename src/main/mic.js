// Mic capture in a hidden renderer; frames go to the voice controller.
// The mic is open only while voice is active (listening, transcribing, speaking for barge-in).
const path = require('node:path');
const { BrowserWindow, ipcMain } = require('electron');

const READY_MS = 10000;

function toInt16(data) {
  if (data instanceof Int16Array) return data;
  if (ArrayBuffer.isView(data)) return new Int16Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 2));
  if (data instanceof ArrayBuffer) return new Int16Array(data);
  return null;
}

const BACKOFF_MS = 2000, MAX_BACKOFF_MS = 60000;

function createMic({ getDeviceId, onFrame, onStatus, log = () => {}, now = Date.now }) {
  let win = null, ready = false, want = false, running = false, lastDevice = null;

  function ensure() {
    if (win && !win.isDestroyed()) return;
    ready = false;
    win = new BrowserWindow({
      show: false, width: 200, height: 100, skipTaskbar: true,
      webPreferences: { preload: path.join(__dirname, 'preload-mic.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    const w = win;
    w.loadFile(path.join(__dirname, '..', 'ui', 'mic.html'));
    w.on('closed', () => { if (win === w) { win = null; ready = false; running = false; } });
    // A crashed page leaves the window alive with a dead page: mic, wake word and speech would stay silent until JARVIS restarts.
    // Drop it, fail the sounds waiting on it, and report a mic failure: start() builds a fresh page after the back-off.
    w.webContents.on('render-process-gone', (_e, d) => {
      if (win !== w) return;
      win = null; ready = false; running = false;
      for (const p of [...playing.values()]) p.failed('the mic page stopped');
      try { w.destroy(); } catch { /* gone */ }
      failed({ ok: false, reason: `the mic page stopped (${d?.reason || 'unknown'})` });
      if (want) start();
    });
  }

  const send = c => { if (win && !win.isDestroyed() && ready) win.webContents.send('mic:cmd', c); };
  const fromMic = e => win && !win.isDestroyed() && e.sender === win.webContents;

  const waiters = new Set();   // play() calls waiting for the page to load
  ipcMain.on('mic:ready', e => { if (!fromMic(e)) return; ready = true; for (const go of [...waiters]) go(); if (want) start(); });
  ipcMain.on('mic:pcm', (e, data) => { if (!fromMic(e) || !running) return; const f = toInt16(data); if (f) onFrame(f, 16000); });
  // A failed open is retried after a back-off (2 s doubling to 60 s), never at once: a failure makes the state idle, and
  // the state handler calls start() again, which used to loop thousands of times a second. One log line per outage.
  let fails = 0, retryAt = 0, retryTimer = null;
  function failed(s) {
    running = false;
    if (!fails) log('mic unavailable:', s.reason);
    fails++;
    retryAt = now() + Math.min(MAX_BACKOFF_MS, BACKOFF_MS * 2 ** (fails - 1));
    onStatus(s);
  }
  ipcMain.on('mic:status', (e, s) => {
    if (!fromMic(e)) return;
    if (!s.ok) { failed(s); return; }
    if (fails) log(`mic works again after ${fails} failed ${fails === 1 ? 'try' : 'tries'}`);
    fails = 0; retryAt = 0;
    if (s.reason) log('mic:', s.reason);
    onStatus(s);
  });

  function retryLater(wait) {
    if (!retryTimer) retryTimer = setTimeout(() => { retryTimer = null; if (want) start(); }, wait);
  }

  function start() {
    want = true;
    // no page (it crashed): a new one only after the back-off, so a page that crashes as it loads cannot loop
    if (!win && retryAt > now()) { retryLater(retryAt - now()); return; }
    ensure();
    const dev = getDeviceId() || null;
    if (running && dev === lastDevice) return;
    if (!ready) return;          // starts on mic:ready
    // a new device choice is tried at once; the same failing device waits out its back-off
    const wait = dev === lastDevice ? retryAt - now() : 0;
    if (wait > 0) { retryLater(wait); return; }
    running = true; lastDevice = dev;
    send({ cmd: 'start', deviceId: dev });
  }

  function stop() {
    want = false;
    clearTimeout(retryTimer); retryTimer = null;
    if (!running) return;
    running = false;
    send({ cmd: 'stop' });
  }

  // ---- speech playback through the same hidden window; real levels for the orb ----
  let playSeq = 0;
  const playing = new Map(); // id → { started(latency), ended(), failed(msg) }
  ipcMain.on('mic:played', (e, m) => {
    if (!fromMic(e)) return;
    const p = playing.get(m.id);
    if (!p) return;
    if (m.phase === 'started') p.started(m.latency || 0);
    else if (m.phase === 'error') p.failed(m.error);
    else p.ended();
  });
  // The page loads on first use; mic:ready wakes the waiters (no polling). If it never loads, give up after READY_MS.
  const whenReady = () => new Promise((res, rej) => {
    ensure();
    if (ready) { res(); return; }
    const go = () => { clearTimeout(t); waiters.delete(go); res(); };
    const t = setTimeout(() => { waiters.delete(go); rej(new Error('the mic window did not load')); }, READY_MS);
    waiters.add(go);
  });

  async function play(pcm, rate, { signal, onLevel } = {}) {
    if (signal?.aborted) return;
    await whenReady();
    if (signal?.aborted) return;       // cancelled while the page was loading: the abort listener below would never fire
    const id = ++playSeq;
    const durMs = pcm.length / rate * 1000;
    await new Promise((resolve, reject) => {
      let timer = null, t0 = 0, guard = null;
      const finish = err => {
        clearInterval(timer); clearTimeout(guard); playing.delete(id);
        signal?.removeEventListener?.('abort', onAbort);
        onLevel?.(0);
        err ? reject(new Error(err)) : resolve();
      };
      const onAbort = () => { send({ cmd: 'stop-play' }); finish(); };
      playing.set(id, {
        started: latency => {
          t0 = Date.now() + latency * 1000;
          timer = setInterval(() => onLevel?.(levelAt(pcm, rate, (Date.now() - t0) / 1000)), 33);
        },
        ended: () => finish(),
        failed: msg => finish('playback failed: ' + msg),
      });
      guard = setTimeout(() => finish(), durMs + 3000); // never hang on a lost 'ended'
      signal?.addEventListener?.('abort', onAbort, { once: true });
      send({ cmd: 'play', id, pcm, rate });
    });
  }

  return { start, stop, ensure, play, get running() { return running; }, destroy() { want = false; clearTimeout(retryTimer); retryTimer = null; const w = win; win = null; if (w && !w.isDestroyed()) w.destroy(); } };
}

// RMS (0..1, scaled for display) of the ~33 ms of audio playing at time t.
function levelAt(pcm, rate, t, win = 0.033) {
  const a = Math.max(0, Math.floor(t * rate)), b = Math.min(pcm.length, a + Math.floor(win * rate));
  if (b <= a) return 0;
  let s = 0;
  for (let i = a; i < b; i++) s += (pcm[i] / 32768) ** 2;
  return Math.min(1, Math.sqrt(s / (b - a)) * 3);
}

module.exports = { createMic, toInt16, levelAt };
