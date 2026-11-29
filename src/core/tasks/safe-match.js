'use strict';
// Gate for model-written regexes (kept only so old task files still load and run). The literal matchers
// (expect.startsWith/contains, pick "after") are the way forward; this refuses the patterns that can
// freeze the main thread: too long, nested or overlapping repeats, back-references, lookbehind, stateful flags.
// The gate is static and input is capped, so the regex runs inline; a worker thread is not needed.
const MAX_PATTERN = 200;
const MAX_INPUT = 20000;
const MAX_REPEATS = 4;                  // unbounded quantifiers in one pattern: keeps any leftover backtracking polynomial and small
const FLAGS = new Set(['i', 'm', 's', 'u']);
const QUANT_BRACES = /^\{\d+(,\d*)?\}/;
const PLAIN_ALT = /^[^\\[\](){}.*+?^$|]*$/;   // an alternative with no regex syntax at all

/** @param {string} why @returns {{ ok: boolean, why?: string, re?: RegExp }} */
const bad = why => ({ ok: false, why });

// Two literal alternatives where one starts the other ("a|aa") make a repeated group exponential.
/** @param {string[]} alts */
function altsAmbiguous(alts) {
  return alts.some((a, i) => alts.some((b, j) => i !== j && b.startsWith(a)));
}

/** @typedef {{ alts: string[], cur: string, plain: boolean, repeat: boolean }} Frame */
/** @typedef {{ text: string, rep: boolean, group: Frame | null }} Atom */

/** @returns {Frame} */
function newFrame() { return { alts: [], cur: '', plain: true, repeat: false }; }

// Single left-to-right pass tracking groups and the last atom. Returns null when the pattern passes, else why.
/** @param {string} src */
function lint(src) {
  const stack = [newFrame()];
  let last = /** @type {Atom | null} */ (null), prev = /** @type {Atom | null} */ (null), repeats = 0;
  const top = () => stack[stack.length - 1];
  /** @param {string} text @param {boolean} [plain] */
  const atom = (text, plain = false) => {
    prev = last && last.rep ? last : null;
    last = { text, rep: false, group: null };
    const f = top();
    if (plain) f.cur += text; else f.plain = false;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      const n = src[i + 1];
      if (n === undefined) return null;   // RegExp reports the dangling escape
      if (/[1-9]/.test(n) || (n === 'k' && src[i + 2] === '<')) return 'back-references are not allowed';
      i++;
      if ('upP'.includes(n) && src[i + 1] === '{') i = Math.max(src.indexOf('}', i), i);   // \u{..} \p{..} braces are not quantifiers
      atom('\\' + n);
    } else if (c === '[') {
      let j = i + 1;
      while (j < src.length && src[j] !== ']') j += src[j] === '\\' ? 2 : 1;
      atom(src.slice(i, j + 1));
      i = j;
    } else if (c === '(') {
      if (src.startsWith('(?<=', i) || src.startsWith('(?<!', i)) return 'lookbehind is not allowed';
      stack.push(newFrame());
      if (src[i + 1] === '?') i += src[i + 2] === '<' && src[i + 3] !== '=' && src[i + 3] !== '!' ? Math.max(src.indexOf('>', i) - i, 1) : 2;
      last = prev = null;
    } else if (c === ')') {
      if (stack.length < 2) return null;   // RegExp reports the unbalanced paren
      const f = stack.pop();
      f.alts.push(f.cur);
      atom('(group)');
      last.group = f;
      if (f.repeat) top().repeat = true;
    } else if (c === '|') {
      const f = top();
      f.alts.push(f.cur);
      f.cur = '';
      last = prev = null;
    } else if (c === '*' || c === '+' || (c === '{' && QUANT_BRACES.test(src.slice(i)))) {
      if (c === '{') i += src.slice(i).indexOf('}');
      if (!last) return null;
      if (++repeats > MAX_REPEATS) return `more than ${MAX_REPEATS} repeats (*, + or {n,})`;
      const g = last.group;
      if (g && g.repeat) return 'nested repeat such as (a+)+ or (a*)*';
      if (g && g.alts.length > 1 && !(g.plain && g.alts.every(a => PLAIN_ALT.test(a)) && !altsAmbiguous(g.alts))) return 'repeated group with overlapping alternatives such as (a|aa)+';
      if (prev && (prev.text === '.' || last.text === '.' || prev.text === last.text)) return 'adjacent overlapping repeats such as .*.* or a*a*';
      last.rep = true;
      top().repeat = true;
      if (src[i + 1] === '?') i++;   // lazy
    } else if (c === '?') {
      if (src[i + 1] === '?') i++;
    } else if (c === '.') atom('.');
    else if (c === '^' || c === '$') { last = prev = null; top().plain = false; }
    else atom(c, true);
  }
  return null;
}

// Does not run the regex. Returns { ok:true, re } or { ok:false, why }.
/**
 * @param {any} src
 * @param {string} [flags]
 * @returns {{ ok: boolean, why?: string, re?: RegExp }} re when ok, why when not
 */
function compile(src, flags = '') {
  src = String(src);
  if (!src) return bad('the pattern is empty');
  if (src.length > MAX_PATTERN) return bad(`the pattern is ${src.length} characters; the limit is ${MAX_PATTERN}`);
  const badFlag = [...flags].find(f => !FLAGS.has(f));
  if (badFlag) return bad(`flag "${badFlag}" is not allowed; use only i, m, s or u`);
  const why = lint(src);
  if (why) return bad(why);
  try { return { ok: true, re: new RegExp(src, flags) }; } catch { return bad('it is not a valid regex'); }
}

// "/pattern/flags" form used by picks.
/**
 * @param {any} s
 * @returns {{ ok: boolean, why?: string, re?: RegExp }} re when ok, why when not
 */
function parseSlash(s) {
  s = String(s);
  if (s.length > MAX_PATTERN + 8) return bad(`the pattern is ${s.length} characters; the limit is ${MAX_PATTERN}`);
  const end = s.lastIndexOf('/');
  if (!s.startsWith('/') || end < 2) return bad('use the form /pattern/flags');
  return compile(s.slice(1, end), s.slice(end + 1));
}

/** @param {any} text */
const clip = text => String(text).slice(0, MAX_INPUT);

module.exports = { MAX_PATTERN, MAX_INPUT, compile, parseSlash, clip };
