// Text → phonemes for Kokoro, British English. Kokoro was trained on misaki's phoneme set, so words come from misaki's British
// dictionary (gb_gold, then gb_silver: Apache-2.0, engines/kokoro) and only unknown words go to espeak-ng (RP), whose symbols are
// then mapped onto misaki's (one letter per diphthong: A = eɪ, I = aɪ, W = aʊ, Y = ɔɪ, Q = əʊ; ʤ, ʧ). The dictionary leaves
// function words ("the", "of", "to", "and") unstressed; espeak stresses nearly every word, which made each word start with a punch.
//   createG2p({ gold, silver, espeak }) → { phonemes(text) → Promise<string> }
//     gold, silver: { word: ipa | { DEFAULT: ipa, ... } }      espeak(text) → Promise<string> (RP phonemes, words separated by spaces)

// our own words, checked first: names the dictionaries do not have or say wrong
// am: the dictionary leaves it unstressed, and Kokoro swallows a short unstressed word that starts with a vowel ("rm"); ayem/peeem are
// the spoken a.m. and p.m. that EXPAND writes after a number
const OWN = { am: 'ˌam', ayem: 'ˌAˈɛm', peeem: 'pˌiːˈɛm', jarvis: 'ʤˈɑːvɪs', kokoro: 'kˈQkəɹQ', ollama: 'əlˈɑːmə', linux: 'lˈɪnʊks', kiwix: 'kˈiːwɪks', wifi: 'wˈIfI', stockman: 'stˈɒkman' };

// written forms a voice should expand before reading
const EXPAND = [
  [/\bvs\.?(?=\s)/gi, 'versus'], [/\be\.g\.,?/gi, 'for example,'], [/\bi\.e\.,?/gi, 'that is,'], [/\betc\./gi, 'et cetera.'],
  [/\bDr\.(?=\s+[A-Z])/g, 'Doctor'], [/\bMr\.(?=\s+[A-Z])/g, 'Mister'], [/\bMrs\.(?=\s+[A-Z])/g, 'Missus'], [/\bMs\.(?=\s+[A-Z])/g, 'Miz'],
  [/\bSt\.(?=\s+[A-Z])/g, 'Saint'], [/&/g, ' and '],
  // a.m. / p.m. after a number; a final dot stays when it also ends the sentence
  [/(\d)\s*a\.?m(?:\.(?=\s+[a-z]))?(?![a-z])/gi, '$1 ayem'], [/(\d)\s*p\.?m(?:\.(?=\s+[a-z]))?(?![a-z])/gi, '$1 peeem'],
];

// espeak (RP) symbols → misaki's British set; longest first
const E2M = [
  ['eɪ', 'A'], ['aɪ', 'I'], ['aʊ', 'W'], ['ɔɪ', 'Y'], ['əʊ', 'Q'], ['oʊ', 'Q'], ['dʒ', 'ʤ'], ['tʃ', 'ʧ'], ['eə', 'ɛː'],
  ['æ', 'a'], ['ɐ', 'ə'], ['r', 'ɹ'], ['x', 'k'], ['ç', 'k'], ['ɬ', 'l'], ['ʲ', ''], ['ʔ', 't'], ['e', 'ɛ'],
];
const fromEspeak = ps => E2M.reduce((s, [a, b]) => s.split(a).join(b), ps);
// espeak (en-us) → misaki's American set, for an American voice: æ stays æ (the British set writes it a, which an American voice
// reads as "jock" for "jacket"), O = oʊ, T = the flap in "water", rhotic r after vowels, and no length marks
const E2M_US = [
  ['eɪ', 'A'], ['aɪ', 'I'], ['aʊ', 'W'], ['ɔɪ', 'Y'], ['oʊ', 'O'], ['əʊ', 'O'], ['dʒ', 'ʤ'], ['tʃ', 'ʧ'], ['ɜːɹ', 'ɜɹ'], ['ɜː', 'ɜɹ'], ['ɪə', 'iə'],
  ['ɚ', 'əɹ'], ['ɐ', 'ə'], ['ɾ', 'T'], ['r', 'ɹ'], ['x', 'k'], ['ç', 'k'], ['ɬ', 'l'], ['ʲ', ''], ['ʔ', 't'], ['e', 'ɛ'], ['ː', ''],
];
const fromEspeakUs = ps => E2M_US.reduce((s, [a, b]) => s.split(a).join(b), ps);
const OWN_US = { am: 'ˌæm', ayem: 'ˌAˈɛm', peeem: 'pˌiˈɛm', jarvis: 'ʤˈɑɹvɪs', kokoro: 'kˈOkəɹO', ollama: 'əlˈɑmə', linux: 'lˈɪnəks', kiwix: 'kˈiwɪks', wifi: 'wˈIfI', stockman: 'stˈɑkmən' };

const LETTER_A = 'ˈA';
const VOWEL_START =/^[aeiouAEIOUæɑɒɔəɛɜɪʊʌIAWYQO]/;
const PUNCT = ';:,.!?—…"()';
const TOKEN = /([A-Za-z][A-Za-z']*|\d+(?:[.,]\d+)*)|([;:,.!?—…"()]+)|(\S)/g;

// american: an American voice (espeak en-us symbols, our own words in American sounds); the dictionaries are then American ones or none
function createG2p({ gold = {}, silver = {}, espeak, american = false }) {
  const own = american ? OWN_US : OWN, mapEspeak = american ? fromEspeakUs : fromEspeak;
  const pick = e => (typeof e === 'string' ? e : e && typeof e === 'object' ? (e.DEFAULT ?? Object.values(e).find(v => typeof v === 'string')) : undefined);
  function lookup(word) {
    const lower = word.toLowerCase();
    if (own[lower.replace(/[^a-z]/g, '')]) return own[lower.replace(/[^a-z]/g, '')];
    for (const w of [word, lower, lower[0].toUpperCase() + lower.slice(1)]) {
      const p = pick(gold[w]) ?? pick(silver[w]);
      if (p) return p;
    }
    // possessive or plural of a known word: add the ending the last sound needs
    const m = /^(.+?)('s|s')$/i.exec(word) || (/^(.+[^s])s$/i.test(word) && /^(.+)s$/i.exec(word));
    if (m) {
      const base = pick(gold[m[1]]) ?? pick(gold[m[1].toLowerCase()]) ?? pick(silver[m[1].toLowerCase()]);
      if (base) return base + (/[szʃʒʧʤ]$/.test(base) ? 'ɪz' : /[ptkfθ]$/.test(base) ? 's' : 'z');
    }
    return null;
  }

  // the few words whose sound depends on the next one
  function special(lower, next) {
    const vowel = next && VOWEL_START.test(next.replace(/^[ˈˌ]/, ''));
    if (lower === 'the') return vowel ? 'ði' : 'ðə';
    if (lower === 'a') return 'ɐ';
    if (lower === 'to') return vowel ? 'tʊ' : 'tə';
    return null;
  }

  async function phonemes(text) {
    let t = String(text || '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');
    for (const [rx, to] of EXPAND) t = t.replace(rx, to);
    const tokens = [];
    for (const m of t.matchAll(TOKEN)) {
      if (m[1]) tokens.push({ word: m[1] }); else if (m[2]) tokens.push({ punct: m[2] });
    }
    // words the dictionaries know are filled in now; the rest go to espeak in runs, so it still sees them in context
    const out = new Array(tokens.length);
    for (let i = 0; i < tokens.length; i++) {
      const tk = tokens[i];
      if (tk.punct) { out[i] = tk.punct; continue; }
      const nextWord = tokens[i + 1]?.word;
      // a capital A beside another spelled-out letter is the letter ("A M", "A P I", "U S A"), not the article "uh"
      if (tk.word === 'A' && [tokens[i - 1]?.word, nextWord].some(w => w && /^[A-Z]$/.test(w))) { out[i] = LETTER_A; continue; }
      const nextPs = nextWord ? (lookup(nextWord) || nextWord) : null;
      out[i] = special(tk.word.toLowerCase(), nextPs) ?? lookup(tk.word);
    }
    for (let i = 0; i < tokens.length; i++) {
      if (out[i] != null) continue;
      let j = i;
      while (j < tokens.length && out[j] == null) j++;
      const run = tokens.slice(i, j).map(x => x.word).join(' ');
      const ps = mapEspeak(String(await espeak(run)).trim());
      out[i] = ps;
      for (let k = i + 1; k < j; k++) out[k] = '';
      i = j - 1;
    }
    // words are space-separated; punctuation sits on the word before it, then a space
    let s = '';
    for (let i = 0; i < out.length; i++) {
      if (!out[i]) continue;
      if (tokens[i].punct) s = s.replace(/ $/, '') + out[i] + ' ';
      else s += out[i] + ' ';
    }
    return s.trim();
  }

  return { phonemes, lookup };
}

module.exports = { createG2p, fromEspeak, fromEspeakUs, PUNCT };
