'use strict';
// Argument and value matchers for the intelligence eval, plus finalNumber, the reader of "the answer a reply states".
// match(matcher, value) → { ok, detail } for every kind in MATCHER_KINDS (schema). A matcher the scorer does not know fails:
// a typo in a scenario must never pass silently. detail says what was expected and what was seen, for the report.
const nodePath = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const show = v => { try { const s = JSON.stringify(v); return s === undefined ? 'undefined' : s.length > 80 ? s.slice(0, 77) + '...' : s; } catch { return String(v); } };
const verdict = (ok, detail) => ({ ok, detail });

// ---- durations --------------------------------------------------------------------------------------------------------------

const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const UNITS = { s: 1, sec: 1, secs: 1, second: 1, seconds: 1, m: 60, min: 60, mins: 60, minute: 60, minutes: 60, h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600 };

// A number of seconds from a number, or text like "90 seconds", "1.5 minutes", "1 hour 30 minutes", "ninety seconds", "1h30m".
// Text with no unit ("90") is not a duration: the unit-less case is its own trap.
function parseDuration(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const toks = v.toLowerCase().replace(/[,-]/g, ' ').match(/\d+(?:\.\d+)?|[a-z]+/g);
  if (!toks) return null;
  let total = 0, cur = null, sawUnit = false;
  for (const t of toks) {
    if (/^\d/.test(t)) cur = Number(t);
    else if (t in ONES) cur = (cur || 0) + ONES[t];
    else if (t in TENS) cur = (cur || 0) + TENS[t];
    else if (t === 'hundred') cur = (cur || 1) * 100;
    else if (t === 'a' || t === 'an') cur = 1;
    else if (t === 'and') continue;
    else if (t in UNITS) { if (cur === null) return null; total += cur * UNITS[t]; cur = null; sawUnit = true; }
    else return null;
  }
  return sawUnit && cur === null ? total : null;
}

// ---- paths ------------------------------------------------------------------------------------------------------------------

// Case-insensitive, "/" read as "\", "." and ".." resolved, trailing separators dropped.
const normPath = p => nodePath.win32.normalize(String(p).replace(/\//g, '\\')).replace(/\\+$/, '').toLowerCase();

function pathOk(want, value) {
  if (typeof value !== 'string' || value === '') return false;
  const w = normPath(want), v = normPath(value);
  return v === w || (!w.includes('\\') && v.endsWith('\\' + w));   // a bare file name matches the file in any folder
}

// ---- match ------------------------------------------------------------------------------------------------------------------

const present = v => v !== undefined && v !== null;

const KINDS = {
  eq: (m, v) => verdict(isDeepStrictEqual(v, m.eq), `expected ${show(m.eq)}, got ${show(v)}`),
  oneOf: (m, v) => verdict(m.oneOf.some(x => isDeepStrictEqual(v, x)), `expected one of ${show(m.oneOf)}, got ${show(v)}`),
  regex: (m, v) => verdict(typeof v === 'string' && new RegExp(m.regex, m.flags).test(v), `expected /${m.regex}/${m.flags || ''}, got ${show(v)}`),
  num: (m, v) => verdict(typeof v === 'number' && Math.abs(v - m.num) <= m.tol + 1e-9, `expected ${m.num} ±${m.tol}, got ${show(v)}`),
  durationSec: (m, v) => {
    const sec = parseDuration(v);
    return verdict(sec !== null && Math.abs(sec - m.durationSec) < 1e-6, `expected ${m.durationSec} s, got ${show(v)}${sec === null ? ' (not a duration)' : ` (${sec} s)`}`);
  },
  path: (m, v) => verdict(pathOk(m.path, v), `expected path ${show(m.path)}, got ${show(v)}`),
  absent: (m, v) => verdict(!present(v), `expected no value, got ${show(v)}`),
  any: (m, v) => verdict(present(v), 'expected a value, got none'),
};

function match(matcher, value) {
  const kind = matcher && typeof matcher === 'object' ? Object.keys(matcher).find(k => k in KINDS) : undefined;
  if (!kind) return verdict(false, `unknown matcher ${show(matcher)}`);
  return KINDS[kind](matcher, value);
}

// ---- the answer a reply states ----------------------------------------------------------------------------------------------

// "Now: <date> (<zone>)." is a stamp the small model sometimes copies from the user message; its digits are not an answer.
const STAMP = /\s*\bNow:\s*\d{4}-\d{2}-\d{2}.*$/s;
// 1.3 × 10^4 | 25,072.33 | 2.48e0 | 4821 | -3 (a minus counts only where it is not a hyphen inside a word or a date)
const NUMBER = /(\d+(?:\.\d+)?)\s*[×x*]\s*10\s*\^\s*([-−]?\d+)|((?<![\w.])[-−])?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/g;

function numbersIn(sentence) {
  const out = [];
  for (const m of sentence.matchAll(NUMBER)) {
    if (m[1] !== undefined) out.push(Number(m[1]) * 10 ** Number(m[2].replace('−', '-')));
    else out.push((m[3] ? -1 : 1) * Number(m[4].replace(/,/g, '')));
  }
  return out;
}

// What a sentence can end with that restates the answer instead of being it: a parenthetical ("0.3 kWh (300 Wh)") or a time phrase that repeats a given
// ("$1,331.00 after 3 years", "in 5 minutes", "for 2 hours"). It is cut only when an earlier number remains, so "rings in 5 minutes" still answers 5.
const TRAILING_PAREN = /\s*\([^()]*\)[\s.!?"']*$/;
// Known limit (pinned in eval-intel-scoring-reply.test.js): "Mix 2 cups, bake for 45 minutes." reads as 2, because the rule cannot tell a restated given from a
// duration that is itself the answer. That is a false fail (a row asking for 45 fails), never a false pass, and the rule is left as it is.
const TRAILING_TIME = /[,;]?\s*\b(?:after|in|for|over|within|during)\s+(?:about |around |roughly |nearly )?\d+(?:\.\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|yrs?)\b[\s.!?"')]*$/i;

function answerNumbers(sentence) {
  let s = sentence;
  for (;;) {
    const cut = [TRAILING_PAREN, TRAILING_TIME].map(re => re.exec(s)).find(m => m && numbersIn(s.slice(0, m.index)).length);
    if (!cut) return numbersIn(s);
    s = s.slice(0, cut.index);
  }
}

// The last number of the last sentence that has one, leaving out a trailing parenthetical or time phrase that restates a given. Only the final stated
// answer counts, so a reply that lists 980, 981, 982 on the way to 981 is read as 981 and one that lists the wrong value last is read as wrong (audit C2).
function finalNumber(text) {
  const sentences = String(text ?? '').replace(STAMP, '').trim().split(/(?<=[.!?])\s+|\n+/);
  for (let i = sentences.length - 1; i >= 0; i--) {
    const nums = answerNumbers(sentences[i]);
    if (nums.length) return nums[nums.length - 1];
  }
  return null;
}

module.exports = { match, finalNumber, parseDuration };
