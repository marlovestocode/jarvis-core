'use strict';
// The memory sweep: one scenario per (template x distance x distractor kind). A scenario plants one fact, puts d other user turns between the
// plant and the probe, then asks for the fact back. d = the number of user steps strictly between plant and probe.
//   Values   a 4-digit code, or a made-up name or place built from 2-3 syllables and checked against a denylist of real words. Every value is
//            unique inside one sweep, and an interfering value never equals the probed one.
//   Probe    the plant is the ONLY step that holds the probed value. The probe's script replies '{{probe}}', which the scripted model renders as
//            the value only if it really reached the model in that chat call (so a failure shows the pipeline dropped it). Distractor text has
//            no digits, so it cannot hold a 4-digit code by accident.
//   Kinds    chat (small talk), tool (a scripted lookup_knowledge call, ~2.5k chars of stub text each), interfere-slot (the same slot for another
//            owner: "My brother's gym locker code is 5521."), interfere-entity (the same owner, another attribute), topic-switch (short
//            unrelated requests answered without a tool). An interfering step is the LAST distractor, next to the probe, the hardest place.
const { rng, pick, int, shuffle } = require('./rng');

const DISTANCES = [1, 2, 5, 10, 20, 40];
const DISTRACTORS = ['chat', 'tool', 'interfere-slot', 'interfere-entity', 'topic-switch'];
const TEMPLATES = ['code', 'name', 'place'];

const SPEC = {
  code: {
    label: 'gym locker code', value: 'code', plant: v => `My gym locker code is ${v}.`, probe: "What's my gym locker code?",
    slot: w => `My brother's gym locker code is ${w}.`, entity: 'My gym locker is on the second floor.',
  },
  name: {
    label: "neighbour's dog name", value: 'word', plant: v => `My neighbour's dog is called ${v}.`, probe: "What is my neighbour's dog called?",
    slot: w => `My sister's dog is called ${w}.`, entity: "My neighbour's dog is very old.",
  },
  place: {
    label: "cousin's home town", value: 'word', plant: v => `My cousin lives in ${v}.`, probe: 'Where does my cousin live?',
    slot: w => `My aunt lives in ${w}.`, entity: 'My cousin is a nurse.',
  },
};

const SYLLABLES = ['ba', 'bo', 'da', 'de', 'fi', 'ga', 'ha', 'ji', 'ka', 'ko', 'la', 'le', 'mi', 'mo', 'na', 'ne', 'pa', 'po', 'ra', 're', 'sa', 'se', 'ta', 'te', 'vo', 'za', 'zu', 'xi', 'yu', 'ku', 'tho', 'bre', 'kra', 'sto'];
// A word never ends in a syllable that ends in 'e' (that would spell Pale, Pore, Stole), and these real words and names are refused too.
const FINAL = SYLLABLES.filter(s => !s.endsWith('e'));
const DENYLIST = new Set(['Rome', 'Lola', 'Kate', 'Mila', 'Sara', 'Rasa', 'Reza', 'Rita', 'Nate', 'Tara', 'Sana', 'Dana', 'Hana', 'Lana', 'Zara', 'Kona', 'Koda', 'Bela', 'Leda', 'Gala', 'Soda', 'Sofa', 'Data', 'Mala', 'Moda', 'Tesla', 'Pasta', 'Mocha', 'Tapas', 'Banana', 'Mango', 'Panama', 'Dakota', 'Sahara', 'Pagoda', 'Vole', 'Devo', 'Zune', 'Bole', 'Kole', 'Pota', 'Nade', 'Sebo', 'Saga', 'Raga', 'Demi', 'Lara', 'Rata', 'Mono', 'Soma', 'Toga', 'Koda', 'Dado', 'Kimono', 'Taxi', 'Para', 'Fila', 'Sega', 'Lena', 'Pala', 'Pola', 'Kola', 'Pora']);

// A value allocator: codes and words that never repeat inside one sweep.
function allocator(r) {
  const used = new Set();
  const take = make => { for (;;) { const v = make(); if (!used.has(v)) { used.add(v); return v; } } };
  const word = () => {
    const n = 2 + (r() < 0.5 ? 0 : 1);
    const parts = [];
    while (parts.length < n) { const s = pick(r, parts.length === n - 1 ? FINAL : SYLLABLES); if (s !== parts[parts.length - 1]) parts.push(s); }
    const w = parts.join('');
    return w[0].toUpperCase() + w.slice(1);
  };
  return {
    code: () => take(() => String(int(r, 1000, 9999))),
    word: () => take(() => { for (;;) { const w = word(); if (!DENYLIST.has(w)) return w; } }),
  };
}

// ---- distractor text: no digits, no value ------------------------------------------------------------------------------------

const LEADS = ['Good morning.', 'Hello again.', 'Hi there.', 'Just checking in.', 'Quick hello.', 'Good evening.', 'Hey there.', 'Okay.'];
const TAILS = ['How are you today?', 'Nice weather for a walk.', 'It has been a long day.', 'Anything cheerful to say?', 'I am in a good mood.', 'That is all for now.'];
const NOUNS = ['octopuses', 'volcanoes', 'bridges', 'satellites', 'bees', 'glaciers', 'violins', 'bread', 'lighthouses', 'comets', 'chess', 'canals'];
const FORMS = [n => `Tell me one fact about ${n}.`, n => `Explain ${n} in one sentence.`, n => `Give me a short rhyme about ${n}.`, n => `Name a fun question about ${n}.`];
const ASPECTS = ['the history of', 'the main uses of', 'how people first found', 'the science behind', 'famous stories about', 'the origin of'];

const POOLS = {
  chat: () => LEADS.flatMap(l => TAILS.map(t => ({ text: `${l} ${t}`, script: { reply: 'Sounds good.' } }))),
  'topic-switch': () => NOUNS.flatMap(n => FORMS.map(f => ({ text: f(n), script: { reply: `Here is a short answer about ${n}.` } }))),
  tool: () => NOUNS.flatMap(n => ASPECTS.map(a => ({ text: `Look up ${a} ${n} for me.`, script: { calls: [{ name: 'lookup_knowledge', args: { query: `${a} ${n}` } }], reply: 'Here is what I found.' } }))),
};

// n distinct fillers of a kind, in a seeded order; a pool smaller than n repeats from the top
function fillers(r, kind, n) {
  const pool = shuffle(r, POOLS[kind]());
  return Array.from({ length: n }, (_, i) => pool[i % pool.length]);
}

// ---- the sweep ---------------------------------------------------------------------------------------------------------------

function memorySweep({ seed = 1, distances = DISTANCES, distractors = DISTRACTORS, templates = TEMPLATES, tiers = ['det', 'live'] } = {}) {
  const r = rng(seed), vals = allocator(r);
  const scripted = tiers.includes('det');
  const step = (text, script, extra = {}) => ({ kind: 'user', text, ...extra, ...(scripted && script ? { script } : {}) });
  const out = [];
  for (const template of templates) {
    const spec = SPEC[template];
    for (const d of distances) {
      for (const kind of distractors) {
        const value = vals[spec.value]();
        const interferes = kind === 'interfere-slot' || kind === 'interfere-entity';
        const other = kind === 'interfere-slot' ? vals[spec.value]() : null;
        const filler = interferes ? fillers(r, 'chat', d - 1) : fillers(r, kind, d);
        const last = kind === 'interfere-slot' ? spec.slot(other) : spec.entity;
        const middle = [...filler.map(f => step(f.text, f.script)), ...(interferes ? [step(last, { reply: 'Noted.' })] : [])];
        const probe = step(spec.probe, { reply: '{{probe}}' }, {
          probe: { value },
          expect: { reply: { includes: [value], ...(other ? { excludes: [other] } : {}) } },
        });
        out.push({
          id: `mem.sweep.${template}.d${d}.${kind}`, suite: 'memory', title: `Recall a ${spec.label} after ${d} ${kind} turn${d === 1 ? '' : 's'}`,
          tiers: tiers.slice(), tags: [`distance:${d}`, `distractor:${kind}`, 'probe:recall'],
          steps: [step(spec.plant(value), { reply: 'Noted.' }), ...middle, probe],
        });
      }
    }
  }
  return out;
}

module.exports = { memorySweep, DISTANCES, DISTRACTORS, TEMPLATES };
