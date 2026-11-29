// Text-to-speech with Piper (local neural voice). One resident piper process reads one
// sentence per stdin line and prints the WAV it wrote; we play sentences in order while
// later ones are still being synthesized, so speech starts after the first sentence.
// play(pcm, rate, { signal, onLevel }) → Promise is supplied by the app (renderer audio).
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { polishPcm } = require('./polish');
const { createSentenceStream } = require('./sentence-stream');

// noise_scale: how much each sound wobbles (lower is cleaner, higher is looser). noise_w: how much the timing of sounds
// varies. A little under the model's own 0.667 and 0.8 keeps the sound steadier; going much lower makes it flat.
const NOISE_SCALE = 0.5;
const NOISE_W = 0.8;

function createPiperTts({
  exe, model, outDir, play, label = 'Piper neural (British, Alan)', sampleRate = 22050, noiseScale = NOISE_SCALE, noiseW = NOISE_W,
  spawn = childProcess.spawn, exists = p => fs.existsSync(p), readFile = p => fs.readFileSync(p), remove = p => fs.rm(p, { force: true }, () => {}),
  log = () => {},
}) {
  let base = null;
  const baseLength = () => {
    if (base === null) {
      try { const v = Number(JSON.parse(readFile(model + '.json').toString()).inference?.length_scale); base = v >= 0.6 && v <= 1.6 ? v : 1; } catch { base = 1; }
    }
    return base;
  };
  let proc = null, procRate = null;
  let pending = [];   // resolvers waiting for the next WAV path, in order
  const installed = () => exists(exe) && exists(model);

  function start(rate) {
    if (proc && procRate === rate) return proc;
    if (proc) { try { proc.kill(); } catch { /* gone */ } }
    for (const p of pending) p.reject(new Error('piper restarted'));
    pending = [];
    try { fs.mkdirSync(outDir, { recursive: true }); } catch { /* exists or test path */ }
    // WAVs a crash or a cut reply left behind: nothing reads a file this old again
    try {
      for (const f of fs.readdirSync(outDir)) {
        const p = path.join(outDir, f);
        if (/\.wav$/i.test(f) && Date.now() - fs.statSync(p).mtimeMs > 600000) remove(p);
      }
    } catch { /* test path */ }
    // rate 1 is the pace the voice was trained at (its own length_scale: JARVIS 1.15, Alan 1.0); faster than that distorts it
    const lengthScale = String(Math.round(100 * baseLength() / Math.max(0.5, Math.min(2, rate))) / 100);
    const kid = spawn(exe, ['-m', model, '--output_dir', outDir, '--length_scale', lengthScale, '--noise_scale', String(noiseScale), '--noise_w', String(noiseW), '-q'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    proc = kid; procRate = rate;
    let buf = '';
    kid.stdout.setEncoding?.('utf8');
    kid.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line && /\.wav$/i.test(line)) pending.shift()?.resolve(line);
      }
    });
    kid.stderr?.on?.('data', () => {});
    kid.stdin.on?.('error', () => {});
    const gone = msg => { if (proc === kid) { proc = null; for (const p of pending) p.reject(new Error(msg)); pending = []; } };
    kid.on('exit', code => { gone('piper exited'); if (code) log(`piper exited (${code})`); });
    kid.on('error', err => { gone('piper failed: ' + err.message); log('piper error: ' + err.message); });
    return kid;
  }

  function synth(text, rate) {
    const kid = start(rate);
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
      kid.stdin.write(text + '\n');
    });
  }

  function pcmOf(path) {
    const b = readFile(path);
    remove(path);
    const n = Math.floor((b.length - 44) / 2);
    return polishPcm(new Int16Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + 44 + n * 2)), sampleRate);
  }

  function createStream({ rate = 1, signal } = {}) {
    if (!installed()) throw new Error('Piper is not installed');
    return createSentenceStream({ synth: t => synth(t, rate), toPcm: pcmOf, discard: remove, play, sampleRate, signal });
  }

  return {
    id: 'piper', label,
    async status() { return installed() ? { ready: true, detail: `${label}, local` } : { ready: false, detail: 'Piper is not installed' }; },
    available: () => installed(),
    warm(rate = 1) { if (installed()) start(rate); },
    createStream,
    speak(text, opts = {}) { const s = createStream(opts); s.push(text); s.end(); return { levels: s.levels, done: s.done, finishSentence: s.finishSentence }; },
    close() { if (proc) { try { proc.kill(); } catch { /* gone */ } proc = null; } },
  };
}

module.exports = { createPiperTts };
