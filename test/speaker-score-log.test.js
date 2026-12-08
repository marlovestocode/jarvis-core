const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createSpeaker } = require('../src/core/voice/speaker/speaker');
const { createScoreLog } = require('../src/core/voice/speaker/score-log');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jspl-'));
const secs = n => new Int16Array(Math.round(16000 * n)).map((_, i) => (i % 40) * 300 - 6000);
const axis = i => { const v = new Array(256).fill(0); v[i] = 1; return v; };
const cosVec = c => { const v = new Array(256).fill(0); v[0] = c; v[1] = Math.sqrt(1 - c * c); return v; };
function fakeOrt(voice) {
  class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }
  return { Tensor, InferenceSession: { create: async () => ({ run: async () => {
    if (voice.fail) throw new Error('boom');
    return { embs: { data: Float32Array.from(voice.vec) } };
  } }) } };
}
function make(record, { exists = () => true } = {}) {
  const file = path.join(dir(), 'voiceprint.json'), voice = { vec: axis(0) };
  fs.writeFileSync(file, JSON.stringify({ prints: [axis(0), axis(0), axis(0)], at: 'x' }));
  const sp = createSpeaker({ ort: fakeOrt(voice), modelPath: 'm', profileFile: file, exists, record });
  return { sp, voice };
}

test('record gets exactly the listed numeric fields', async () => {
  const got = [];
  const { sp, voice } = make(r => got.push(r));
  voice.vec = cosVec(0.4);
  await sp.verify(secs(2), 16000, { lenient: true });
  assert.equal(got.length, 1);
  assert.deepEqual(Object.keys(got[0]).sort(), ['guestBelow', 'lenient', 'ms', 'people', 'score', 'second', 'strict', 't', 'threshold', 'verdict']);
  assert.equal(got[0].score, 0.4); assert.equal(got[0].second, null); assert.equal(got[0].people, 1);
  assert.equal(got[0].lenient, true); assert.equal(got[0].strict, false); assert.equal(got[0].ms, 2000);
  assert.equal(got[0].threshold, 0.35); assert.equal(got[0].verdict, 'unsure');
});

test('record on model-down and embed error: score null plus a reason code', async () => {
  const got = [];
  const a = make(r => got.push(r), { exists: () => false });
  await a.sp.verify(secs(2), 16000);
  const b = make(r => got.push(r)); b.voice.fail = true;
  await b.sp.verify(secs(2), 16000);
  assert.deepEqual(got.map(g => [g.score, g.reason]), [[null, 'model-missing'], [null, 'embed-error']]);
  for (const g of got) assert.ok(!JSON.stringify(g).includes('boom'));
});

test('a throwing record never breaks verify', async () => {
  const { sp } = make(() => { throw new Error('disk'); });
  const r = await sp.verify(secs(2), 16000);
  assert.equal(r.verdict, 'owner');
});

test('score log appends, trims to maxLines, never throws', () => {
  const file = path.join(dir(), 'sub', 's.jsonl');
  const log = createScoreLog({ file, maxLines: 5 });
  for (let i = 0; i < 12; i++) log.record({ i });
  const all = log.read().map(x => x.i);
  assert.ok(all.length >= 5 && all.length <= 5 + 500);
  const small = createScoreLog({ file: path.join(dir(), 'a.jsonl'), maxLines: 3 });
  for (let i = 0; i < 600; i++) small.record({ i });
  const r = small.read().map(x => x.i);
  assert.ok(r.length <= 503 && r.at(-1) === 599 && r.length >= 3);
  const bad = createScoreLog({ file: path.join(file, 'x', 'y') });   // parent is a file
  assert.doesNotThrow(() => bad.record({ a: 1 }));
  assert.deepEqual(bad.read(), []);
});

test('script summarises a synthetic file with counts only', () => {
  const file = path.join(dir(), 's.jsonl');
  const rows = [
    { t: Date.UTC(2026, 0, 1), score: 0.44, second: 0.2, people: 1, verdict: 'unsure', lenient: false, strict: false, ms: 1000, threshold: 0.45, guestBelow: 0.3 },
    { t: Date.UTC(2026, 0, 2), score: 0.7, second: null, people: 1, verdict: 'owner', lenient: false, strict: false, ms: 2000, threshold: 0.45, guestBelow: 0.3 },
    { t: Date.UTC(2026, 0, 3), score: null, second: null, people: 1, verdict: 'unsure', lenient: false, strict: true, ms: 0, threshold: 0.45, guestBelow: 0.3, reason: 'embed-error' },
  ];
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\nnot json\n');
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'speaker-scores.js'), file], { encoding: 'utf8' });
  assert.match(out, /total: 3/);
  assert.match(out, /unsure: 2/);
  assert.match(out, /within 0\.05 of threshold: 1/);
  assert.match(out, /2026-01-01/); assert.match(out, /2026-01-03/);
  assert.doesNotMatch(out, /T\d\d:\d\d/);
});
