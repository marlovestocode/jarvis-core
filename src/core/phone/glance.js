'use strict';
// Lines Jarvis puts on the phone's Home weather card (the phone_card tool; owner-approved 2026-12-05). The phone shows them first,
// one at a time, before its own weather lines. Kept in memory only: they end when they expire, when Jarvis clears them, or on restart.
const MAX_LINES = 4;
const MAX_LEN = 60;
const DEFAULT_MIN = 120;
const MAX_MIN = 24 * 60;

// one plain line: no control characters or markdown marks, spaces collapsed, cut at a word near MAX_LEN
function cleanLine(v) {
  let s = String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\*\*|__|`|#/g, '').replace(/\s+/g, ' ').trim();
  if (s.length > MAX_LEN) { const cut = s.lastIndexOf(' ', MAX_LEN - 1); s = s.slice(0, cut > 20 ? cut : MAX_LEN - 1).trimEnd() + '…'; }
  return s;
}

function createGlance({ now = Date.now } = {}) {
  let cur = null;   // { lines, until }
  const get = () => {
    if (cur && now() >= cur.until) cur = null;
    return cur ? cur.lines.slice() : [];
  };
  return {
    // set(lines, minutes) → { lines, until } as kept; throws when no line is left after cleaning
    set(lines, minutes) {
      const list = (Array.isArray(lines) ? lines : [lines]).flatMap(x => String(x ?? '').split('\n')).map(cleanLine).filter(Boolean);
      const kept = [...new Set(list)].slice(0, MAX_LINES);
      if (!kept.length) throw new Error('Give at least one short line for the card');
      const m = Number.isFinite(minutes) && minutes > 0 ? Math.min(Math.round(minutes), MAX_MIN) : DEFAULT_MIN;
      cur = { lines: kept, until: now() + m * 60e3 };
      return { lines: kept.slice(), until: cur.until };
    },
    clear() { const had = get().length > 0; cur = null; return had; },
    get,
    until: () => (get().length ? cur.until : null),
  };
}

module.exports = { createGlance, cleanLine, MAX_LINES, MAX_LEN, DEFAULT_MIN, MAX_MIN };
