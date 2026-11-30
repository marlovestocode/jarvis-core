// The action journal (blueprint S6): one append-only file, <data>/actions.log, one JSON line per entry, for effectful calls only.
// Two kinds share it:
//   action: a PC action that ran, { id, at, what, args, result, ok, undo?, undid? }. undo: the moves to reverse ([{ from, to }]);
//           undid: the id an undo_last reversed. Written by pc/confirm.js and the files tools. (No `kind`: old files are all this.)
//   call:   an effectful tool call the ledger (tools/ledger.js) ran or lost, { id, kind: 'call', t, at, sid, name, k, effect, ok,
//           unknown, untrusted, turnId, stepKey?, text }. k is the ledger's call key, stepKey the task step key taskId:stepId:attempt.
//           unknown: it timed out and may have happened. It survives a restart, so the same call or step is not repeated blindly.
const fs = require('node:fs');
const path = require('node:path');

// Kept in memory and on disk: the newest KEEP entries once there are LIMIT; the file is rewritten then, so it
// holds between KEEP and LIMIT lines. The newest undoable move is always kept, however old, and so are the newest
// MAX_UNKNOWN calls whose outcome is unknown.
const KEEP = 500, LIMIT = 1000, MAX_UNKNOWN = 100;
const isCall = e => e.kind === 'call';

// the newest successful move that has not been undone
function newestUndoable(list) {
  const undone = new Set(list.filter(e => e.undid && e.ok).map(e => e.undid));
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e.ok && Array.isArray(e.undo) && e.undo.length && !undone.has(e.id)) return e;
  }
  return null;
}

// calls whose last word on their call key is "unknown" (a later done entry for the same key supersedes it)
function openUnknown(list) {
  const last = new Map();
  for (const e of list) if (isCall(e)) last.set(e.stepKey || e.sid + '|' + e.k, e);
  return [...last.values()].filter(e => e.unknown).slice(-MAX_UNKNOWN);
}

function createActionLog({ file, now = Date.now, log = () => {} }) {
  const entries = [];
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const e = JSON.parse(line); if (e && e.id) entries.push(e); } catch { /* skip a broken line */ }
    }
  } catch { /* no log yet */ }
  let seq = 0;

  function compact() {
    if (entries.length < LIMIT) return;
    const keep = entries.slice(-KEEP);
    for (const e of [newestUndoable(entries), ...openUnknown(entries)].reverse()) if (e && !keep.includes(e)) keep.unshift(e);
    keep.sort((a, b) => entries.indexOf(a) - entries.indexOf(b));
    entries.splice(0, entries.length, ...keep);
    try {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, entries.map(e => JSON.stringify(e) + '\n').join(''));
      fs.renameSync(tmp, file);
    } catch (err) { log(`action log trim failed: ${err.message}`); }
  }
  compact();   // a log that grew before this cap existed

  function append(e) {
    entries.push(e);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify(e) + '\n');
    } catch (err) { log(`action log write failed: ${err.message}`); }
    compact();
    return e;
  }
  const nextId = p => `${p}${now().toString(36)}${(seq++).toString(36)}`;

  function write({ what, args = {}, result = '', ok, undo, undid }) {
    const e = { id: nextId('a'), at: new Date(now()).toISOString(), what, args, result: String(result).slice(0, 500), ok: !!ok };
    if (undo) e.undo = undo;
    if (undid) e.undid = undid;
    return append(e);
  }

  // an effectful tool call, for the ledger: remembered across a restart
  function call({ sid, name, k, effect, ok = true, unknown = false, untrusted = false, turnId, stepKey, text = '' }) {
    const e = { id: nextId('c'), kind: 'call', t: now(), at: new Date(now()).toISOString(), sid, name, k, effect, ok: !!ok, unknown: !!unknown, untrusted: !!untrusted, text: String(text).slice(0, 500) };
    if (turnId) e.turnId = turnId;
    if (stepKey) e.stepKey = stepKey;
    return append(e);
  }

  return {
    write, call,
    calls: () => entries.filter(isCall),   // oldest first, so a later entry for a key wins when they are replayed
    lastUndoable: () => newestUndoable(entries),
    list: () => entries.filter(e => !isCall(e)),
    stats: () => ({ entries: entries.length, cap: LIMIT }),
  };
}

module.exports = { createActionLog };
