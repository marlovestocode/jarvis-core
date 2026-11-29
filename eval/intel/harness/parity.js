'use strict';
// Parity guard helpers (audit finding C4). callKeys(source, name) reads the top-level option keys of the first `name({ ... })` CALL in a
// JavaScript source by a brace-matching scan (not a regex over the file): strings, template literals, comments and regex literals are
// masked first, so braces and commas inside them never count. orchestratorKeys is callKeys for createOrchestrator. compareKeys(want, got)
// says which keys one side has and the other lacks. The parity test compares main.js with what buildCore passes.

// A copy of the source with comments and the insides of strings, templates and regexes blanked (same length, same delimiters).
function mask(src) {
  const out = src.split('');
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '; };
  const RE_BEFORE = /[(,=:[!&|?{};+\-*%<>~^]$|^$|\b(?:return|typeof|case|in|of|delete|void|throw)$/;
  let i = 0, last = '';   // last = the source text so far with whitespace trimmed, to decide whether "/" opens a regex
  const stack = [];       // template literals being scanned: brace depth to return to
  let depth = 0;
  const readTemplate = from => {   // scans from just after a "`" or after the "}" that closes a ${ }
    let k = from;
    while (k < src.length) {
      if (src[k] === '\\') { k += 2; continue; }
      if (src[k] === '`') { blank(from, k); return k + 1; }
      if (src[k] === '$' && src[k + 1] === '{') { blank(from, k); stack.push(depth); depth++; return k + 2; }
      k++;
    }
    blank(from, k);
    return k;
  };
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { const e = src.indexOf('\n', i); const to = e < 0 ? src.length : e; blank(i, to); i = to; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); const to = e < 0 ? src.length : e + 2; blank(i, to); i = to; continue; }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < src.length && src[k] !== c && src[k] !== '\n') k += src[k] === '\\' ? 2 : 1;
      blank(i + 1, k); i = k + 1; last += c + c; continue;
    }
    if (c === '`') { i = readTemplate(i + 1); last += '``'; continue; }
    if (c === '/' && RE_BEFORE.test(last.trimEnd())) {   // a regex literal: up to the next unescaped "/" outside a class
      let k = i + 1, cls = false;
      while (k < src.length && src[k] !== '\n') {
        if (src[k] === '\\') { k += 2; continue; }
        if (src[k] === '[') cls = true; else if (src[k] === ']') cls = false; else if (src[k] === '/' && !cls) break;
        k++;
      }
      blank(i + 1, k); i = k + 1; last += '//'; continue;
    }
    if (c === '{') depth++;
    if (c === '}') {
      depth--;
      if (stack.length && stack[stack.length - 1] === depth) { stack.pop(); i = readTemplate(i + 1); continue; }
    }
    if (!/\s/.test(c)) last = (last + c).slice(-24);
    i++;
  }
  return out.join('');
}

function callKeys(source, name) {
  const masked = mask(String(source));
  const call = new RegExp(`\\b${name}\\s*\\(\\s*\\{`, 'g');
  const destructured = new RegExp(`\\bconst\\s*\\{\\s*${name}\\b`);   // `const { name } = require(...)` is not a call
  let m = null, hit;
  while ((hit = call.exec(masked))) { if (!destructured.test(masked.slice(Math.max(0, hit.index - 20), hit.index))) { m = hit; break; } }
  if (!m) throw new Error(`no ${name}({ ... }) call found`);
  const open = m.index + m[0].length - 1;
  const entries = [];
  let depth = 0, from = open + 1, end = -1;
  for (let k = open; k < masked.length; k++) {
    const c = masked[k];
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') {
      depth--;
      if (depth === 0) { entries.push([from, k]); end = k; break; }
    } else if (c === ',' && depth === 1) { entries.push([from, k]); from = k + 1; }
  }
  if (end < 0) throw new Error(`the ${name}({ ... }) call is not closed`);
  const keys = [];
  for (const [a, b] of entries) {
    const text = masked.slice(a, b).trim();
    if (!text) continue;
    if (text.startsWith('...')) throw new Error(`a spread in the ${name} options cannot be checked statically: ${text.slice(0, 40)}`);
    const quoted = /^(['"])\s*:?/.exec(text);
    if (quoted) { keys.push(source.slice(a + masked.slice(a, b).indexOf(quoted[1]) + 1).split(quoted[1])[0]); continue; }
    const id = /^(?:async\s+)?(?:\*\s*)?([A-Za-z_$][\w$]*)\s*(?::|\(|$)/.exec(text);
    if (!id) throw new Error(`cannot read a key from: ${text.slice(0, 40)}`);
    keys.push(id[1]);
  }
  return keys;
}

const orchestratorKeys = source => callKeys(source, 'createOrchestrator');
const compareKeys = (want, got) => ({ missing: want.filter(k => !got.includes(k)), extra: got.filter(k => !want.includes(k)) });

module.exports = { callKeys, orchestratorKeys, compareKeys, mask };
