'use strict';
// Crash and error reports from the native phone app (android ErrorLog.kt, You → Error log → Send to PC). Private: the phone keeps
// them until the owner taps Send, and they go only here. The app scrubs every line before it is written; this cleans again with the
// same rules, keeps only the known fields, and appends one JSON line per report to <data>/phone-errors.log (rotated at 512 KB, one
// old file kept). Nothing here is sent anywhere else.
//   POST /api/errors { app: { version, sdk, model }, entries: [{ t, kind, where, type, msg, stack, thread, count }] } → { ok, saved }
const fs = require('node:fs');
const path = require('node:path');

const LOG_MAX_BYTES = 512 * 1024;
const MAX_ENTRIES = 60;
const KINDS = new Set(['crash', 'anr', 'native', 'error']);
const CAP = { where: 80, type: 120, msg: 300, stack: 2000, thread: 40, version: 20, model: 40 };

// the same rules as the app's Scrub (ErrorLog.kt), in the same order
const RULES = [
  [/\bbearer\s+[^\s,;)}\]]+/gi, () => 'Bearer [hidden]'],
  [/\b(token|key|secret|password|passwd|pwd|auth|authorization|cookie|session|signature|challenge)\s*[=:]\s*(?!bearer\b)[^\s,;)}\]]+/gi, (_, k) => `${k}=[hidden]`],
  [/"[^"\n]*"/g, () => '"…"'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s,;)}\]]+/gi, () => '[url]'],
  [/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, () => '[email]'],
  [/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net\b/gi, () => '[pc]'],
  [/\b\d{1,3}(\.\d{1,3}){3}\b/g, () => '[ip]'],
  [/(?<![\w.])[0-9a-f]{0,4}(:[0-9a-f]{0,4}){4,7}(?![\w.])/gi, () => '[ip]'],
  [/-?\b\d{1,3}\.\d{4,}\b/g, () => '[n]'],
  [/[A-Za-z0-9_+/=-]{20,}/g, m => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '[hidden]' : m)],
  [/\+?\d[\d ().-]{6,}\d/g, () => '[n]'],
];

function scrub(s, max = 300) {
  let out = typeof s === 'string' ? s : '';
  for (const [re, to] of RULES) out = out.replace(re, to);
  out = out.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
  return out.length <= max ? out : `${out.slice(0, max - 1)}…`;
}

// a report as it may be kept: known fields only, cleaned and capped; null when it is not a report at all
function cleanEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const kind = KINDS.has(e.kind) ? e.kind : null;
  const t = Number(e.t);
  if (!kind || !Number.isFinite(t) || t <= 0) return null;
  return {
    t: Math.round(t), kind,
    where: scrub(e.where, CAP.where), type: scrub(e.type, CAP.type), msg: scrub(e.msg, CAP.msg),
    stack: scrub(e.stack, CAP.stack), thread: scrub(e.thread, CAP.thread),
    count: Math.max(1, Math.min(9999, Math.floor(Number(e.count)) || 1)),
  };
}

function createErrorReports({ file, now = Date.now, log = () => {} }) {
  function rotate() {
    try { if (fs.statSync(file).size < LOG_MAX_BYTES) return; } catch { return; }
    try { fs.renameSync(file, `${file}.1`); } catch (err) { log(`phone: error log rotate failed: ${err.message}`); }
  }

  // device: the paired phone that sent it (pairing.session). Its name and id go in the line so the owner knows which phone.
  function save(device, body) {
    const list = Array.isArray(body?.entries) ? body.entries.slice(0, MAX_ENTRIES) : null;
    if (!list) return { ok: false, why: 'no entries' };
    const app = body.app && typeof body.app === 'object' ? body.app : {};
    const from = {
      device: String(device?.id || '').slice(0, 64), name: scrub(device?.name, 40),
      version: scrub(String(app.version ?? ''), CAP.version), sdk: Number.isInteger(app.sdk) ? app.sdk : null, model: scrub(String(app.model ?? ''), CAP.model),
    };
    const entries = list.map(cleanEntry).filter(Boolean);
    if (!entries.length) return { ok: true, saved: 0 };
    const at = now();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    rotate();
    fs.appendFileSync(file, entries.map(e => JSON.stringify({ at, ...from, ...e })).join('\n') + '\n');
    return { ok: true, saved: entries.length, crashes: entries.filter(e => e.kind !== 'error').length };
  }

  // the newest n reports, newest first (for the PC's Settings → PHONE panel, or a quick look)
  function recent(n = 20) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    return text.split('\n').filter(Boolean).slice(-n).reverse().map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  }

  return { save, recent, file };
}

module.exports = { createErrorReports, scrub, cleanEntry, MAX_ENTRIES };
