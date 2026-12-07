// Text-to-speech with Kokoro-82M (local neural voice, Apache-2.0) on onnxruntime, in its own process (kokoro-process.js). The voice is one of
// Kokoro's voices or a blend (each is a table of style vectors; a blend is their weighted sum), at the pace and accent
// set in VOICE below. Sentences play in order while later ones are still being made (sentence-stream.js).
// Files under dir (engines/kokoro, see engines/MODELS.md): model.onnx, tokenizer.json, gb_gold.json, gb_silver.json, voices/<name>.bin
// Model signature (onnx-community/Kokoro-82M-v1.0-ONNX): in input_ids int64 [1, n] (0 at both ends), style float32 [1, 256]
// (row n-2 of the voice table, by phoneme count), speed float32 [1]; out waveform float32 [1, samples] at 24 kHz.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { polishPcm } = require('./polish');
const { createG2p } = require('./kokoro-g2p');
const { createSentenceStream } = require('./sentence-stream');

const SAMPLE_RATE = 24000;
const STYLE = 256, ROWS = 510;     // a voice table is 510 rows of 256
const MAX_PHONEMES = 500;          // the model takes up to 510 tokens; a longer sentence is read in pieces
// the voice chosen by ear (2026-12-07, sample A): Michael alone, American sounds, at 1.15 of the model's pace. The British blend
// before it (George and Lewis at 0.9) paused inside sentences: Lewis is Kokoro's lowest-graded voice, and a measured reply had
// four or five 0.2 s gaps mid-sentence where Michael has none.
const VOICE_MIX = Object.freeze({ am_michael: 1 });
const BASE_SPEED = 1.15;
const VOICE = Object.freeze({ american: true, pitch: 1, treble: 0.3 });

// Softer word starts: the first sound of a sentence rises over 35 ms instead of hitting at full level, and 30% of what is above
// about 5 kHz is taken off, which rounds the hard edge of t, k, p and s without dulling the voice.
const ONSET_MS = 35, ONSET_FROM = 0.35, TREBLE_HZ = 5000, TREBLE_CUT = 0.3;
function soften(x, rate = SAMPLE_RATE, cut = TREBLE_CUT) {
  const y = new Float32Array(x.length);
  const a = Math.exp(-2 * Math.PI * TREBLE_HZ / rate);
  let lp = 0;
  for (let i = 0; i < x.length; i++) { lp = (1 - a) * x[i] + a * lp; y[i] = x[i] - cut * (x[i] - lp); }
  const fade = Math.round(rate * ONSET_MS / 1000);
  let first = 0;
  while (first < y.length && Math.abs(y[first]) < 0.01) first++;
  for (let i = 0; i < fade && first + i < y.length; i++) y[first + i] *= ONSET_FROM + (1 - ONSET_FROM) * (i / fade);
  return y;
}

// A deeper voice: the samples are stretched by f (1.06 ≈ one semitone lower, the whole voice, formants too, so it sounds bigger
// rather than slowed), and the model is asked for speech f times faster, so the pace stays as chosen.
function deepen(x, f) {
  if (!(f > 1)) return x;
  const y = new Float32Array(Math.round(x.length * f));
  for (let i = 0; i < y.length; i++) {
    const t = i / f, k = Math.floor(t), w = t - k;
    y[i] = (x[k] ?? 0) * (1 - w) + (x[k + 1] ?? x[k] ?? 0) * w;
  }
  return y;
}

// a phoneme string too long for one run, cut at the last space before the limit
function pieces(ps, max = MAX_PHONEMES) {
  const out = [];
  let s = ps;
  while (s.length > max) {
    const cut = s.lastIndexOf(' ', max);
    const at = cut > 0 ? cut : max;
    out.push(s.slice(0, at).trim()); s = s.slice(at).trim();
  }
  if (s) out.push(s);
  return out;
}

function blend(tables) {
  const out = new Float32Array(ROWS * STYLE);
  for (const [table, w] of tables) for (let i = 0; i < out.length; i++) out[i] += w * (table[i] || 0);
  return out;
}

const FILES = ['model.onnx', 'tokenizer.json', 'gb_gold.json', 'gb_silver.json'];
const voiceFile = v => path.join('voices', v + '.bin');

// The model itself: text → 24 kHz samples. Runs where it is created; the app creates it in kokoro-worker.js (its own process,
// so the ~350 MB model is not counted against Jarvis's own memory), tests create it here with a fake onnxruntime.
//   createKokoroSynth({ dir, mix, american, pitch, treble, threads, ort, espeak, readFile, log }) → { synth(text, speed) → Promise<Int16Array>, close() }
//   american: American sounds (espeak en-us, no British dictionary); pitch: deepen() factor; treble: soften() strength
function createKokoroSynth({
  dir, mix = VOICE_MIX, american = VOICE.american, pitch = VOICE.pitch, treble = VOICE.treble, threads = Math.max(2, Math.min(6, Math.floor(os.cpus().length / 2))),
  ort = null, espeak = null,   // tests pass fakes; otherwise onnxruntime-node and phonemizer (espeak-ng) load on first use
  readFile = p => fs.readFileSync(p), log = () => {},
}) {
  const file = name => path.join(dir, name);
  let loading = null;
  function load() {
    if (loading) return loading;
    loading = (async () => {
      const rt = ort || require('onnxruntime-node');
      const say = espeak || (() => { const { phonemize } = require('phonemizer'); return async t => (await phonemize(t, american ? 'en-us' : 'en-gb-x-rp')).join(' '); })();
      const json = name => JSON.parse(readFile(file(name)).toString());
      const vocab = json('tokenizer.json').model.vocab;
      const g2p = american ? createG2p({ espeak: say, american }) : createG2p({ gold: json('gb_gold.json'), silver: json('gb_silver.json'), espeak: say });
      const style = blend(Object.entries(mix).map(([v, w]) => {
        const b = readFile(file(voiceFile(v)));
        return [new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), w];
      }));
      // no spin-waiting between runs: the default thread pool keeps cores busy while idle
      const session = await rt.InferenceSession.create(file('model.onnx'), {
        intraOpNumThreads: threads, interOpNumThreads: 1, executionMode: 'sequential',
        extra: { session: { intra_op: { allow_spinning: '0' }, inter_op: { allow_spinning: '0' } } },
      });
      return { rt, vocab, g2p, style, session };
    })();
    loading.catch(err => { log('kokoro failed to load: ' + err.message); loading = null; });
    return loading;
  }

  let chain = Promise.resolve();   // one session, one run at a time, in the order sentences arrive
  function synth(text, speed) {
    const job = chain.then(async () => {
      const { rt, vocab, g2p, style, session } = await load();
      const parts = [];
      for (const ps of pieces(await g2p.phonemes(text))) {
        const ids = [...ps].map(c => vocab[c]).filter(x => x !== undefined);
        if (!ids.length) continue;
        const row = Math.min(ids.length, ROWS - 1) * STYLE;
        const r = await session.run({
          input_ids: new rt.Tensor('int64', BigInt64Array.from([0, ...ids, 0].map(BigInt)), [1, ids.length + 2]),
          style: new rt.Tensor('float32', style.slice(row, row + STYLE), [1, STYLE]),
          speed: new rt.Tensor('float32', Float32Array.from([speed * Math.max(1, pitch)]), [1]),
        });
        parts.push(soften(deepen(r.waveform.data, pitch), SAMPLE_RATE, treble));
      }
      const n = parts.reduce((a, p) => a + p.length, 0);
      const pcm = new Int16Array(n);
      let o = 0;
      for (const p of parts) for (let i = 0; i < p.length; i++) pcm[o++] = Math.max(-32768, Math.min(32767, Math.round(p[i] * 32767)));
      return polishPcm(pcm, SAMPLE_RATE);
    });
    chain = job.catch(() => {});
    return job;
  }

  return { synth, close() { loading?.then(m => m.session.release?.(), () => {}); loading = null; } };
}

// The engine Jarvis picks: availability, the voice rate, and sentence-by-sentence playback. synthesizer is where the model runs
// (main.js passes the worker process, kokoro-process.js); without one it runs here.
function createKokoroTts({
  dir, play, mix = VOICE_MIX, baseSpeed = BASE_SPEED, label = 'Kokoro neural (American, Michael)',
  exists = p => fs.existsSync(p), synthesizer = null, ...synthOpts
}) {
  const engine = synthesizer || createKokoroSynth({ dir, mix, ...synthOpts });
  const installed = () => FILES.concat(Object.keys(mix).map(voiceFile)).every(f => exists(path.join(dir, f)));
  const usable = () => installed() && (engine.healthy?.() ?? true);   // a worker that keeps dying is not usable: Piper takes over
  const speedOf = rate => Math.max(0.5, Math.min(2, baseSpeed * rate));

  function createStream({ rate = 1, signal } = {}) {
    if (!installed()) throw new Error('Kokoro is not installed');
    return createSentenceStream({ synth: t => engine.synth(t, speedOf(rate)), toPcm: pcm => pcm, play, sampleRate: SAMPLE_RATE, signal });
  }

  return {
    id: 'kokoro', label,
    async status() { return usable() ? { ready: true, detail: `${label}, local` } : { ready: false, detail: installed() ? 'the Kokoro process keeps stopping' : 'Kokoro is not installed' }; },
    available: () => usable(),
    // load the model and make one short sound, so the first reply does not wait for either
    warm() { if (installed()) engine.synth('Ready.', baseSpeed).catch(() => {}); },
    createStream,
    speak(text, opts = {}) { const s = createStream(opts); s.push(text); s.end(); return { levels: s.levels, done: s.done, finishSentence: s.finishSentence }; },
    // the samples only, not played here: the phone app reads a reply aloud on the phone (src/core/phone)
    synth: (text, rate = 1) => { if (!installed()) return Promise.reject(new Error('Kokoro is not installed')); return engine.synth(text, speedOf(rate)); },
    close() { engine.close(); },
  };
}

module.exports = { createKokoroTts, createKokoroSynth, soften, deepen, pieces, VOICE_MIX, VOICE, BASE_SPEED, SAMPLE_RATE };
