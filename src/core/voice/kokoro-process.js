// Jarvis's side of the Kokoro process: starts kokoro-worker.js on the first sentence, sends it one sentence per message, and
// starts it again if it dies. Three quick deaths in a row (each within 30 s of its start) and it stops trying: healthy() turns
// false, so engine-pick falls back to Piper instead of every reply failing.
//   createKokoroProcess({ dir, log, fork, workerPath, execPath, env }) → { synth(text, speed) → Promise<Int16Array>, healthy(), close() }
const path = require('node:path');

const QUICK_MS = 30000, GIVE_UP = 3;

function createKokoroProcess({
  dir, log = () => {}, now = Date.now,
  fork = (...a) => require('node:child_process').fork(...a),
  workerPath = path.join(__dirname, 'kokoro-worker.js'), execPath = process.execPath, env = process.env,
}) {
  let child = null, nextId = 1, startedAt = 0, quickExits = 0, closed = false;
  const pending = new Map();

  function start() {
    if (child) return child;
    if (quickExits >= GIVE_UP) throw new Error('the Kokoro process keeps stopping');
    startedAt = now();
    // advanced serialization: the samples cross as an Int16Array, not as JSON
    const c = fork(workerPath, [dir], { execPath, execArgv: [], env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, serialization: 'advanced', stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    c.stdout?.on?.('data', () => {});
    c.stderr?.on?.('data', d => log('kokoro worker: ' + String(d).trim().slice(0, 300)));
    c.on('message', m => {
      if (m?.log) { log(m.log); return; }
      const p = pending.get(m?.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error)); else p.resolve(m.pcm);
    });
    const gone = why => {
      if (child !== c) return;
      child = null;
      quickExits = now() - startedAt < QUICK_MS ? quickExits + 1 : 0;
      for (const p of pending.values()) p.reject(new Error(why));
      pending.clear();
    };
    c.on('exit', code => { if (!closed) log(`kokoro worker exited (${code})`); gone('the Kokoro process stopped'); });
    c.on('error', err => { log('kokoro worker error: ' + err.message); gone('the Kokoro process failed: ' + err.message); });
    child = c;
    return c;
  }

  return {
    synth(text, speed) {
      return new Promise((resolve, reject) => {
        let c;
        try { c = start(); } catch (err) { reject(err); return; }
        const id = nextId++;
        pending.set(id, { resolve, reject });
        c.send({ id, text, speed });
      });
    },
    healthy: () => quickExits < GIVE_UP,
    close() { closed = true; if (child) { try { child.kill(); } catch { /* gone */ } child = null; } },
  };
}

module.exports = { createKokoroProcess };
