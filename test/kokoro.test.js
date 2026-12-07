const test = require('node:test');
const assert = require('node:assert/strict');
const { createG2p, fromEspeak } = require('../src/core/voice/kokoro-g2p');
const { createKokoroTts, soften, pieces, VOICE_MIX } = require('../src/core/voice/kokoro');

// a few real gb_gold entries (misaki), enough to read the test sentences
const GOLD = { the: 'ðə', of: 'ɒv', good: 'ɡˈʊd', evening: 'ˈiːvnɪŋ', sir: 'sˌɜː', past: 'pˈɑːst', half: 'hˈɑːf', garage: 'ɡˈaɹɑːʤ', have: { DEFAULT: 'hav', None: 'hˈav' }, apple: 'ˈapᵊl', car: 'kˈɑː', it: 'ɪt', "it's": 'ɪts' };

function g2p(espeakCalls = []) {
  return createG2p({ gold: GOLD, silver: { fish: 'fˈɪʃ' }, espeak: async t => { espeakCalls.push(t); return 'tˈɛst'; } });
}

test('g2p: dictionary words keep their own stress; function words stay unstressed', async () => {
  assert.equal(await g2p().phonemes('Good evening, sir.'), 'ɡˈʊd ˈiːvnɪŋ, sˌɜː.');
  assert.equal(await g2p().phonemes('half past the garage'), 'hˈɑːf pˈɑːst ðə ɡˈaɹɑːʤ');
});

test('g2p: "the" and "to" change before a vowel; "a" is the weak ɐ, not the letter name', async () => {
  const p = g2p();
  assert.equal(await p.phonemes('the apple'), 'ði ˈapᵊl');
  assert.equal(await p.phonemes('the car'), 'ðə kˈɑː');
  assert.equal(await p.phonemes('a car'), 'ɐ kˈɑː');
  assert.equal(await p.phonemes('to it'), 'tʊ ɪt');
});

test('g2p: entries with several readings use DEFAULT; silver, plurals and our own names are found', async () => {
  const p = g2p();
  assert.equal(await p.phonemes('have'), 'hav');
  assert.equal(await p.phonemes('fish'), 'fˈɪʃ');
  assert.equal(await p.phonemes('cars'), 'kˈɑːz');
  assert.equal(await p.phonemes('garages'), 'ɡˈaɹɑːʤɪz');
  assert.equal(await p.phonemes('Jarvis'), 'ʤˈɑːvɪs');
  assert.equal(await p.phonemes("It's"), 'ɪts');
});

test('g2p: unknown words go to espeak in one run per gap, with its symbols mapped to Kokoro\'s', async () => {
  const calls = [];
  const p = g2p(calls);
  assert.equal(await p.phonemes('the zorblax quinty of good'), 'ðə tˈɛst ɒv ɡˈʊd');
  assert.deepEqual(calls, ['zorblax quinty']);
  assert.equal(fromEspeak('dʒˈeɪmz tʃˈaɪld həʊm bˈɔɪ ˈaʊə kˈæt bˈeə'), 'ʤˈAmz ʧˈIld hQm bˈY ˈWə kˈat bˈɛː');
});

test('g2p: "am" is never swallowed, and a time\'s am / pm is read as letters', async () => {
  const p = g2p();
  assert.equal(await p.phonemes('I am'), 'tˈɛst ˌam');
  assert.equal(await p.phonemes('Am I'), 'ˌam tˈɛst');
  for (const t of ['9 am', '9am', '9 a.m.', '9 AM']) assert.match(await p.phonemes(t), /ˌAˈɛm\.?$/, t);
  assert.match(await p.phonemes('9 a.m. tomorrow'), /ˌAˈɛm tˈɛst$/, 'mid-sentence the dot of a.m. is not a full stop');
  assert.match(await p.phonemes('at 5 pm.'), /pˌiːˈɛm\.$/);
  assert.match(await p.phonemes('9 amps'), /tˈɛst$/, 'only a.m. on its own');
  // speech-text writes "2:24 AM" as "2 24 A M": the A is the letter, not the article
  const letters = createG2p({ gold: { ...GOLD, M: 'ˈɛm' }, espeak: async () => 'tˈɛst' });
  assert.equal(await letters.phonemes('two twenty-four A M.'), 'tˈɛst ˈA ˈɛm.');
  assert.equal(await letters.phonemes('A car.'), 'ɐ kˈɑː.', 'the article at the start of a sentence is still "uh"');
});

test('g2p: written forms are expanded before reading', async () => {
  const calls = [];
  await g2p(calls).phonemes('cats vs dogs, e.g. Dr. Smith & co');
  assert.deepEqual(calls, ['cats versus dogs', 'for example', 'Doctor Smith and co']);
});

test('pieces: a long phoneme string is cut at spaces under the limit', () => {
  const ps = Array.from({ length: 30 }, () => 'abcdefghi').join(' ');
  const out = pieces(ps, 50);
  assert.ok(out.every(p => p.length <= 50));
  assert.equal(out.join(' '), ps);
  assert.deepEqual(pieces('short'), ['short']);
});

test('soften: the first sound rises in instead of hitting at full level', () => {
  const x = new Float32Array(2400).fill(0.5);
  for (let i = 0; i < 100; i++) x[i] = 0;
  const y = soften(x);
  assert.ok(Math.abs(y[100]) < 0.25, `onset ${y[100]}`);
  assert.ok(Math.abs(y[2000]) > 0.45, `body ${y[2000]}`);
});

// fake onnxruntime: records each run and returns 0.1 s of tone
function fakeOrt() {
  const runs = [];
  class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }
  return {
    runs, Tensor,
    InferenceSession: { create: async (file, opts) => ({ opts, run: async feeds => { runs.push(feeds); return { waveform: { data: Float32Array.from({ length: 2400 }, (_, i) => 0.4 * Math.sin(i / 5)) } }; } }) },
  };
}
function files() {
  const voice = n => Buffer.from(new Float32Array(510 * 256).fill(n).buffer);
  return {
    'model.onnx': Buffer.alloc(1), 'tokenizer.json': Buffer.from(JSON.stringify({ model: { vocab: { ɡ: 1, ˈ: 2, ʊ: 3, d: 4, ' ': 5, '.': 6 } } })),
    'gb_gold.json': Buffer.from(JSON.stringify({ good: 'ɡˈʊd' })), 'gb_silver.json': Buffer.from('{}'),
    'bm_george.bin': voice(1), 'bm_lewis.bin': voice(2),
  };
}
const BLEND = { bm_george: 0.6, bm_lewis: 0.4 };
function setup({ installed = true } = {}) {
  const ort = fakeOrt(), f = files(), played = [];
  const base = p => p.split(/[\\/]/).pop();
  const play = (pcm, rate, { onLevel } = {}) => { played.push({ samples: pcm.length, rate }); onLevel?.(0.3); return new Promise(r => setTimeout(r, 5)); };
  // the mechanics are tested with a two-voice British blend at 0.9 (a blend shows the weighting; the default voice is one voice)
  const tts = createKokoroTts({ dir: 'K', play, ort, espeak: async () => 'ɡˈʊd', exists: p => installed && base(p) in f, readFile: p => f[base(p)], mix: BLEND, baseSpeed: 0.9, american: false });
  return { tts, ort, played };
}

test('kokoro: each sentence is one run with pads, the blended style row for its length, and the slower pace', async () => {
  const { tts, ort, played } = setup();
  const s = tts.createStream({ rate: 1 });
  s.push('Good.'); s.push('Good good.');
  s.end();
  const levels = [];
  for await (const v of s.levels) levels.push(v);
  await s.done;
  assert.equal(ort.runs.length, 2);
  const [a, b] = ort.runs;
  assert.deepEqual([...a.input_ids.data].map(Number), [0, 1, 2, 3, 4, 6, 0]);
  assert.deepEqual(a.input_ids.dims, [1, 7]);
  assert.equal(b.input_ids.dims[1], 12);
  // George 0.6 x 1 + Lewis 0.4 x 2
  assert.ok(Math.abs(a.style.data[0] - (BLEND.bm_george * 1 + BLEND.bm_lewis * 2)) < 1e-6);
  assert.ok(Math.abs(a.speed.data[0] - 0.9) < 1e-6);
  assert.equal(played.length, 2);
  assert.equal(played[0].rate, 24000);
  assert.ok(levels.includes(0.3));
});

test('kokoro: the voice rate scales the pace, within the model\'s range', async () => {
  const { tts, ort } = setup();
  await tts.speak('Good.', { rate: 2 }).done;
  await tts.speak('Good.', { rate: 0.1 }).done;
  assert.ok(Math.abs(ort.runs[0].speed.data[0] - 1.8) < 1e-6);
  assert.equal(ort.runs[1].speed.data[0], 0.5);
});

test('kokoro: the model loads once and threads do not spin while idle', async () => {
  let creates = 0, opts;
  const { tts, ort } = setup();
  const create = ort.InferenceSession.create;
  ort.InferenceSession.create = async (f, o) => { creates++; opts = o; return create(f, o); };
  await tts.speak('Good.').done;
  await tts.speak('Good.').done;
  assert.equal(creates, 1);
  assert.equal(opts.extra.session.intra_op.allow_spinning, '0');
});

test('kokoro: abort stops playback and drops queued sentences', async () => {
  const { tts, played } = setup();
  const ac = new AbortController();
  const s = tts.createStream({ signal: ac.signal });
  s.push('Good.'); s.push('Good.'); s.push('Good.');
  s.end();
  setTimeout(() => ac.abort(), 2);
  await s.done;
  assert.ok(played.length <= 1, `played ${played.length}`);
});

test('kokoro: missing files → not available, and createStream says so', async () => {
  const { tts } = setup({ installed: false });
  assert.equal(tts.available(), false);
  assert.equal((await tts.status()).ready, false);
  assert.throws(() => tts.createStream(), /Kokoro is not installed/);
});

// ---- American voice (Michael): American sounds, not British ones read by an American voice ----
test('g2p american: espeak (en-us) symbols map to misaki\'s American set: flap T, O, rhotic r, no length marks', async () => {
  const { fromEspeakUs } = require('../src/core/voice/kokoro-g2p');
  assert.equal(fromEspeakUs('dʒˈækɪt'), 'ʤˈækɪt', '"jacket" keeps æ (British maps it to a, which an American voice reads as "jock")');
  assert.equal(fromEspeakUs('wˈɔːɾɚ hˈoʊm sˌɜː ɐbˌaʊt kˈɑːɹ'), 'wˈɔTəɹ hˈOm sˌɜɹ əbˌWt kˈɑɹ');
});

test('g2p american: our own words and the letters of a.m. use American sounds', async () => {
  const p = createG2p({ espeak: async () => 'tˈɛst', american: true });
  assert.equal(await p.phonemes('Jarvis'), 'ʤˈɑɹvɪs');
  assert.match(await p.phonemes('at 5 pm.'), /pˌiˈɛm\.$/);
  assert.equal(await p.phonemes('I am'), 'tˈɛst ˌæm');
});

test('deepen: pitch goes down by stretching the samples; the length grows by the same factor', () => {
  const { deepen } = require('../src/core/voice/kokoro');
  const x = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 5));
  const y = deepen(x, 1.06);
  assert.equal(y.length, Math.round(1000 * 1.06));
  assert.ok(Math.abs(y[530] - Math.sin(500 / 5)) < 0.02, 'sample i of the output is sample i/f of the input');
  assert.equal(deepen(x, 1), x, 'factor 1 is a no-op');
});

test('the default voice is Michael alone, American sounds, at 1.15', () => {
  const { VOICE, BASE_SPEED } = require('../src/core/voice/kokoro');
  assert.deepEqual({ ...VOICE_MIX }, { am_michael: 1 });
  assert.equal(BASE_SPEED, 1.15);
  assert.equal(VOICE.american, true);
});
