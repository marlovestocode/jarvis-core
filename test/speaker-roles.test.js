// Voice ID roles: each enrolled voice has a role (owner | resident | family). Only the owner's voice ever gets the 'owner'
// verdict, and only when it beats every other person by a margin. Synthetic unit vectors stand in for voices; no audio.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpeaker } = require('../src/core/voice/speaker/speaker');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jspr-')), 'voiceprint.json');
const secs = n => new Int16Array(Math.round(16000 * n)).map((_, i) => (i % 40) * 300 - 6000);
const axis = i => { const v = new Array(256).fill(0); v[i] = 1; return v; };
// unit vector with cosine a against axis(0) and b against axis(1)
const mixVec = (a, b) => { const v = new Array(256).fill(0); v[0] = a; v[1] = b; v[2] = Math.sqrt(Math.max(0, 1 - a * a - b * b)); return v; };

function fakeOrt(voice) {
  class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }
  return { Tensor, InferenceSession: { create: async () => ({ run: async () => ({ embs: { data: Float32Array.from(voice.queue && voice.queue.length ? voice.queue.shift() : voice.vec) } }) }) } };
}
const clips = (n = 2) => Array.from({ length: n }, () => ({ pcm: secs(2), rate: 16000 }));

// owner on axis 0, mom (resident) on axis 1
async function household(cfg = {}) {
  const file = tmpFile(), voice = { vec: axis(0) };
  const mk = () => createSpeaker({ ort: fakeOrt(voice), modelPath: 'm', profileFile: file, exists: () => true, getConfig: () => cfg });
  const sp = mk();
  assert.equal((await sp.enroll(clips(), { name: 'Me' })).ok, true);
  voice.vec = axis(1);
  assert.equal((await sp.enroll(clips(), { append: true, name: 'Mom', role: 'resident' })).ok, true);
  return { sp, voice, file, mk };
}
const hear = async (h, vec, opts = {}) => { h.voice.vec = vec; return h.sp.verify(secs(2), 16000, { learn: false, ...opts }); };

test('roles: the first voice is the owner; an added voice is never the owner', async () => {
  const h = await household();
  assert.deepEqual(h.sp.voices().map(v => [v.name, v.role]), [['Me', 'owner'], ['Mom', 'resident']]);
  h.voice.vec = axis(5);
  const r = await h.sp.enroll(clips(), { append: true, name: 'X', role: 'owner' });
  assert.equal(r.ok, false, 'there is only one owner');
  const fam = await h.sp.enroll(clips(), { append: true, name: 'Aunt' });
  assert.equal(fam.ok, true);
  assert.equal(h.sp.voices().find(v => v.name === 'Aunt').role, 'family', 'default role for an added voice');
  assert.deepEqual(h.mk().voices().map(v => v.role), ['owner', 'resident', 'family'], 'roles survive a reload');
});

test('roles: adding a person needs an owner enrolled first', async () => {
  const sp = createSpeaker({ ort: fakeOrt({ vec: axis(0) }), modelPath: 'm', profileFile: tmpFile(), exists: () => true });
  assert.equal((await sp.enroll(clips(), { append: true, role: 'resident' })).ok, false);
  assert.equal(sp.enrolled(), false);
});

test('identify: owner voice is owner, mom is resident, a stranger is guest', async () => {
  const h = await household();
  assert.equal((await hear(h, axis(0))).verdict, 'owner');
  const mom = await hear(h, axis(1));
  assert.equal(mom.verdict, 'resident');
  assert.equal(mom.ok, false, 'only the owner is ok');
  assert.equal((await hear(h, axis(9))).verdict, 'guest');
});

test('identify: a voice close to both people is not the owner (margin), and unsure becomes guest once two people are enrolled', async () => {
  const h = await household();
  const r = await hear(h, mixVec(0.6, 0.55));   // owner 0.6, mom 0.55: margin 0.05 < 0.10
  assert.notEqual(r.verdict, 'owner');
  assert.equal(r.verdict, 'guest');
  assert.equal((await hear(h, mixVec(0.6, 0.45))).verdict, 'owner', 'margin 0.15 passes');
  assert.equal((await hear(h, mixVec(0.40, 0))).verdict, 'guest', 'owner-ish but under the bar: unsure, so guest view');
  assert.equal((await hear(h, mixVec(0.6, 0.55), { strict: true })).ok, false, 'a spoken yes needs the margin too');
});

test('identify: speakerMargin config moves the margin', async () => {
  const h = await household({ speakerMargin: 0.02 });
  assert.equal((await hear(h, mixVec(0.6, 0.55))).verdict, 'owner');
});

test('identify: a lenient owner match stays unsure (not guest) in a two-person house; lenient mom stays resident', async () => {
  const h = await household();
  assert.equal((await hear(h, axis(0), { lenient: true })).verdict, 'unsure');
  assert.equal((await hear(h, axis(1), { lenient: true })).verdict, 'resident');
});

test('identify: one person enrolled behaves as before (unsure stays unsure)', async () => {
  const file = tmpFile(), voice = { vec: axis(0) };
  const sp = createSpeaker({ ort: fakeOrt(voice), modelPath: 'm', profileFile: file, exists: () => true });
  await sp.enroll(clips());
  voice.vec = mixVec(0.40, 0);
  assert.equal((await sp.verify(secs(2), 16000, { learn: false })).verdict, 'unsure');
});

test('learning: mom is learned into her own prints only, never the owner\'s', async () => {
  const h = await household();
  await hear(h, axis(1), { learn: true });
  const j = JSON.parse(fs.readFileSync(h.file, 'utf8'));
  const momId = h.sp.voices().find(v => v.name === 'Mom').id;
  assert.equal(j.ids[j.ids.length - 1], momId);
  assert.deepEqual(h.sp.voices().map(v => v.learned), [0, 1]);
});

test('learning at the cap replaces only the same person\'s learned print', async () => {
  const h = await household();
  for (let i = 0; i < 20; i++) await hear(h, axis(0), { learn: true });   // owner: 20 learned (the cap)
  assert.deepEqual(h.sp.voices().map(v => v.learned), [20, 0]);
  await hear(h, axis(1), { learn: true });
  assert.deepEqual(h.sp.voices().map(v => v.learned), [20, 1], 'mom learned without touching the owner');
});

test('caps are per person: adding a person never drops the owner\'s prints', async () => {
  const file = tmpFile();
  const prints = Array.from({ length: 30 }, (_, i) => axis(i % 3));
  fs.writeFileSync(file, JSON.stringify({ prints, learned: prints.map((_, i) => i >= 10), ids: prints.map(() => 'v0') }));
  const voice = { vec: axis(50) };
  const sp = createSpeaker({ ort: fakeOrt(voice), modelPath: 'm', profileFile: file, exists: () => true });
  await sp.enroll(clips(3), { append: true, role: 'family' });
  assert.deepEqual(sp.voices().map(v => [v.role, v.enrolled, v.learned]), [['owner', 10, 20], ['family', 3, 0]]);
});

test('migration: an old profile without roles makes the first voice the owner and any other voice family', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ prints: [axis(0), axis(0), axis(1), axis(1)], ids: ['va', 'va', 'vb', 'vb'], names: { va: 'Me', vb: 'Other' } }));
  const voice = { vec: axis(1) };
  const sp = createSpeaker({ ort: fakeOrt(voice), modelPath: 'm', profileFile: file, exists: () => true });
  assert.deepEqual(sp.voices().map(v => v.role), ['owner', 'family']);
  assert.equal((await sp.verify(secs(2), 16000, { learn: false })).verdict, 'family', 'the old second voice no longer counts as the owner');
});

test('removing the owner removes everyone (no one is left to be the owner)', async () => {
  const h = await household();
  assert.equal(h.sp.remove(h.sp.voices()[0].id), true);
  assert.equal(h.sp.enrolled(), false);
});
