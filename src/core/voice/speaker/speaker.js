// Speaker recognition: whose voice is this? Each enrolled person has a role: owner (one, the first voice enrolled), resident or family.
// A WeSpeaker ResNet34 ONNX model turns speech into a 256-number voice print; two prints of the same voice have a high cosine similarity.
// The user's prints live in one local JSON file. Nothing leaves the PC; audio is never stored.
//   embed(pcm, rate) → Float32Array(256), unit length | null (audio too short)
//   enroll(clips[], { append, name, role }) → { ok, count } | { ok:false, reason }   (replace = the owner's voice; append = another person,
//     role resident | family (default), never owner, and only once an owner is enrolled)
//   verify(pcm, rate, { lenient, strict, learn }) → { ok, score, verdict, reason?, threshold }
//     each person's score = mean of the top 3 cosines against their prints; score = the best person's. A confident match (score over the
//     threshold AND ahead of every other person by speakerMargin) gives that person's role as the verdict; never a guess upward.
//     verdict owner | resident | family | unsure | guest | null (audio too short). With two or more people enrolled an unsure voice is a
//     guest (it could be anyone's), except a lenient confident owner match (the owner interrupting JARVIS).
//     not enrolled → owner, ok:true (no gate); enrolled but model missing / error → unsure, ok:false (limited tools); strict: only a non-lenient owner passes.
//     a confident utterance is learned as a print of the person it matched (bounded per person, never replacing an enrolled print).
const fs = require('node:fs');
const path = require('node:path');
const { fbank, RATE } = require('./fbank');

const MIN_MS = 500;            // shorter audio gives an unreliable print
const MIN_ENROLL_MS = 1500;    // per enrollment clip
const MIN_LEARN_MS = 1500;     // shorter audio is not learned from
const MAX_PRINTS = 30;     // per person
const MAX_LEARNED = 20;    // per person
const MAX_PEOPLE = 8;
const ROLES = ['owner', 'resident', 'family'];
const TOP_K = 3;
const RECENT = 20;
const norm = v => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; return Float32Array.from(v, x => x / s); };
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const r3 = x => Math.round(x * 1000) / 1000;
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

// linear resample to 16 kHz (mic is 16 kHz already; this only guards other rates)
function to16k(pcm, rate) {
  if (rate === RATE) return pcm;
  const n = Math.floor((pcm.length * RATE) / rate), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const p = (i * rate) / RATE, j = Math.floor(p), f = p - j; out[i] = (pcm[j] || 0) * (1 - f) + (pcm[j + 1] ?? pcm[j] ?? 0) * f; }
  return out;
}

function createSpeaker({ ort, modelPath, profileFile, getConfig = () => ({}), exists = fs.existsSync, log = () => {}, record = null }) {
  let session = null, loading = null, failed = false;
  let prints = [];      // unit-length embeddings, oldest first
  let learned = [];     // parallel to prints: true = learned from use, false = enrolled
  let ids = [];         // parallel to prints: which person (voice) each print belongs to
  let names = {};       // person id -> display name
  let roles = {};       // person id -> owner | resident | family
  let recentScores = [];
  const people = () => [...new Set(ids)];
  const ownerId = () => people().find(id => roles[id] === 'owner') || null;
  // over a person's cap: drop their oldest learned print first, then their oldest enrolled one. Another person's prints are never touched.
  const cap = () => {
    for (const id of people()) {
      for (;;) {
        const mine = ids.map((x, i) => (x === id ? i : -1)).filter(i => i >= 0);
        if (mine.length <= MAX_PRINTS) break;
        const i = mine.find(k => learned[k]) ?? mine[0];
        prints.splice(i, 1); learned.splice(i, 1); ids.splice(i, 1);
      }
    }
  };
  try {
    const j = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
    if (Array.isArray(j.prints)) {
      j.prints.forEach((p, i) => {
        if (!Array.isArray(p) || p.length !== 256) return;
        prints.push(norm(Float32Array.from(p)));
        learned.push(Array.isArray(j.learned) && j.learned[i] === true);
        ids.push(Array.isArray(j.ids) && typeof j.ids[i] === 'string' ? j.ids[i] : 'v0');
      });
      names = j.names && typeof j.names === 'object' ? { ...j.names } : {};
      // a profile from before roles: the first voice is the owner; any other voice was added later and is family (fails closed)
      const r = j.roles && typeof j.roles === 'object' ? j.roles : {};
      people().forEach((id, k) => { roles[id] = ROLES.includes(r[id]) ? r[id] : k === 0 && !Object.values(r).includes('owner') ? 'owner' : 'family'; });
      if (people().filter(id => roles[id] === 'owner').length > 1) people().forEach((id, k) => { if (k > 0 && roles[id] === 'owner') roles[id] = 'family'; });
      cap();
    }
  } catch { prints = []; learned = []; ids = []; names = {}; roles = {}; /* not enrolled yet */ }

  const available = () => !failed && exists(modelPath);
  const enrolled = () => prints.length > 0;
  const counts = () => { const l = learned.filter(Boolean).length; return { enrolled: prints.length - l, learned: l }; };

  function load() {
    if (session) return Promise.resolve(session);
    if (!available()) return Promise.reject(new Error('Speaker model is not installed'));
    loading ||= ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] }).then(s => { session = s; return s; }, err => { failed = true; loading = null; log('speaker model failed: ' + err.message); throw err; });
    return loading;
  }

  async function embed(pcm, rate = RATE) {
    const x = to16k(pcm, rate);
    if ((x.length / RATE) * 1000 < MIN_MS) return null;
    const f = fbank(x);
    if (!f) return null;
    const s = await load();
    const out = await s.run({ feats: new ort.Tensor('float32', f.data, [1, f.frames, 80]) });
    return norm(out.embs.data);
  }

  function save() {
    fs.mkdirSync(path.dirname(profileFile), { recursive: true });
    const tmp = profileFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ prints: prints.map(p => Array.from(p, x => Math.round(x * 1e6) / 1e6)), learned: learned.slice(), ids: ids.slice(), names, roles, at: new Date().toISOString() }));
    fs.renameSync(tmp, profileFile);
  }

  async function enroll(clips, { append = false, name = '', role = 'family' } = {}) {
    if (append) {
      if (role === 'owner') return { ok: false, reason: 'There is only one owner. Add this person as a resident or a family visitor.' };
      if (!ROLES.includes(role)) return { ok: false, reason: 'Pick a role: resident or family visitor.' };
      if (!ownerId()) return { ok: false, reason: 'Enroll your own voice first.' };
      if (people().length >= MAX_PEOPLE) return { ok: false, reason: `I can keep at most ${MAX_PEOPLE} voices. Remove one first.` };
    }
    const made = [];
    for (const c of clips) {
      if ((c.pcm.length / c.rate) * 1000 < MIN_ENROLL_MS) continue;
      const e = await embed(c.pcm, c.rate);
      if (e) made.push(e);
    }
    if (made.length < 2) return { ok: false, reason: 'Not enough speech heard. Speak for about ten seconds.' };
    // the clips must agree with each other, or someone else was talking / noise
    const c0 = norm(made.reduce((a, p) => a.map((x, i) => x + p[i]), new Float32Array(256)));
    const low = made.filter(p => dot(p, c0) < 0.5).length;
    if (low > made.length / 2) return { ok: false, reason: 'The clips did not sound like one voice. Try again in a quiet room.' };
    if (!append) { try { if (prints.length) fs.copyFileSync(profileFile, profileFile + '.bak'); } catch { /* nothing to back up */ } prints = []; learned = []; ids = []; names = {}; roles = {}; }   // replacing keeps the old voices in voiceprint.json.bak
    const id = 'v' + Date.now().toString(36);
    names[id] = String(name || '').trim().slice(0, 40) || (append ? 'Another person' : 'Main voice');
    roles[id] = append ? role : 'owner';
    prints.push(...made); learned.push(...made.map(() => false)); ids.push(...made.map(() => id));
    cap(); save();
    return { ok: true, count: prints.length };
  }

  function clear() { prints = []; learned = []; ids = []; names = {}; roles = {}; recentScores = []; try { fs.rmSync(profileFile, { force: true }); } catch { /* gone */ } }

  // add the utterance as a learned print of person `id`; at that person's cap it only ever replaces their closest learned print
  function learn(e, id) {
    const mine = ids.map((x, i) => (x === id ? i : -1)).filter(i => i >= 0);
    const nLearned = mine.filter(i => learned[i]).length;
    if (mine.length < MAX_PRINTS && nLearned < MAX_LEARNED) { prints.push(e); learned.push(true); ids.push(id); }
    else {
      let best = -1, bs = -Infinity;
      for (const i of mine) { if (!learned[i]) continue; const d = dot(e, prints[i]); if (d > bs) { bs = d; best = i; } }
      if (best < 0) return;
      prints[best] = e;
    }
    try { save(); } catch (err) { log('speaker save failed: ' + err.message); }
  }

  let warned = false;
  // numbers only (never audio, prints, names or text); a failing recorder must not touch verify
  const note = r => { if (typeof record !== 'function') return; try { record({ t: Date.now(), ...r }); } catch { /* ignore */ } };
  // model down: with 2+ people enrolled an unknown voice could be anyone's (guest, as when the model cannot tell people apart); one person: unsure
  const downVerdict = () => (people().length > 1 ? 'guest' : 'unsure');
  const warnDown = () => { if (!warned) { warned = true; log('speaker model unavailable: unknown voices get limited tools'); } };

  // lenient: slightly lower bars, for audio with JARVIS's own voice mixed in (interrupts while it speaks)
  async function verify(pcm, rate = RATE, { lenient = false, strict = false, learn: learnOpt = true } = {}) {
    if (!enrolled()) return { ok: true, score: null, verdict: 'owner', reason: 'no gate' };
    // voices are enrolled but the model is missing: an unknown voice must not pass as the owner. 'error:' keeps a strict (spoken yes) check failing closed
    const ms = x => Math.round((x.length / (rate || RATE)) * 1000);
    if (!available()) { warnDown(); note({ score: null, second: null, people: people().length, verdict: downVerdict(), lenient, strict, ms: ms(pcm), threshold: null, guestBelow: null, reason: 'model-missing' }); return { ok: false, score: null, verdict: downVerdict(), reason: 'error: speaker model unavailable' }; }
    const cfg = getConfig() || {};
    const shift = lenient ? 0.1 : 0;
    const threshold = r3(num(cfg.speakerThreshold, 0.45) - shift);
    const guestBelow = Math.min(r3(num(cfg.speakerGuestBelow, 0.30) - shift), threshold);
    let e;
    try { e = await embed(pcm, rate); } catch (err) { warnDown(); note({ score: null, second: null, people: people().length, verdict: downVerdict(), lenient, strict, ms: ms(pcm), threshold, guestBelow, reason: 'embed-error' }); return { ok: false, score: null, verdict: downVerdict(), reason: 'error: ' + err.message }; }   // a broken model is never the owner: 'unsure' (limited tools), or 'guest' with several people enrolled
    if (!e) return { ok: !strict, score: null, verdict: null, reason: 'too short' };
    const margin = num(cfg.speakerMargin, 0.10);
    // each person's score: the mean of their top 3 cosines
    const ranked = people().map(id => {
      const sims = prints.filter((_, i) => ids[i] === id).map(p => dot(e, p)).sort((a, b) => b - a).slice(0, TOP_K);
      return { id, score: r3(sims.reduce((a, b) => a + b, 0) / sims.length) };
    }).sort((a, b) => b.score - a.score);
    const best = ranked[0], score = best.score;
    const confident = score >= threshold && (ranked.length < 2 || score - ranked[1].score >= margin - 1e-9);
    const role = roles[best.id] || 'family';
    let verdict = confident ? (role === 'owner' ? (lenient ? 'unsure' : 'owner') : role) : score >= guestBelow ? 'unsure' : 'guest';
    if (verdict === 'unsure' && ranked.length > 1 && !(confident && role === 'owner')) verdict = 'guest';   // with others enrolled an unsure voice could be anyone's
    recentScores.push({ t: Date.now(), score, verdict });
    if (recentScores.length > RECENT) recentScores.shift();
    note({ score, second: ranked.length > 1 ? ranked[1].score : null, people: ranked.length, verdict, lenient, strict, ms: ms(pcm), threshold, guestBelow });
    if (confident && verdict !== 'unsure' && learnOpt && cfg.speakerLearn !== false && score >= num(cfg.speakerLearnAbove, 0.60) && (to16k(pcm, rate).length / RATE) * 1000 >= MIN_LEARN_MS) learn(e, best.id);
    const ok = strict ? verdict === 'owner' : confident && role === 'owner';
    return { ok, score, verdict, threshold };
  }

  // each registered person: { id, name, enrolled, learned } (prints from the guided sentences, prints learned from use)
  function voices() {
    const out = [];
    prints.forEach((_, i) => {
      let v = out.find(x => x.id === ids[i]);
      if (!v) { v = { id: ids[i], name: names[ids[i]] || (ids[i] === 'v0' ? 'Main voice' : 'Voice'), role: roles[ids[i]] || 'family', enrolled: 0, learned: 0 }; out.push(v); }
      if (learned[i]) v.learned++; else v.enrolled++;
    });
    return out;
  }
  // forget one person; the last one removed, or the owner, clears the profile (nobody else may become the owner)
  function remove(id) {
    const keep = prints.map((_, i) => i).filter(i => ids[i] !== id);
    if (keep.length === prints.length) return false;
    if (!keep.length || roles[id] === 'owner') { clear(); return true; }
    prints = keep.map(i => prints[i]); learned = keep.map(i => learned[i]); ids = keep.map(i => ids[i]); delete names[id]; delete roles[id];
    save(); return true;
  }

  return { available, enrolled, embed, enroll, verify, clear, voices, remove, count: () => prints.length, counts, recent: () => recentScores.slice(), warm: () => load().then(() => true, () => false) };
}

module.exports = { createSpeaker, MIN_ENROLL_MS };
