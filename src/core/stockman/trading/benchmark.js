'use strict';
// The benchmark return of a broker paper position, and WHEN the position may be closed (audit B3, CL-0148). Shared by the broker router and the sandbox.
// A broker position has both fills as soon as the exit order fills, which is BEFORE the close of the exit day, but the benchmark's bar for that day is
// stored only after the close. Closing at once stored `benchmark_return` NULL for good (closed rows are never edited), and later code then dropped the
// trade or counted it as a win. So: close only when the benchmark's bars for the entry day and the exit day both exist; if they still do not exist
// GIVE_UP_SESSIONS sessions after the exit day (the newest stored bar of any symbol is that far on), close with NULL and let the caller say so in the note.
// The formula is the one the router and the sandbox always used: the benchmark's adjusted close on the exit day over its entry-day OPEN put on the exit
// day's adjustment basis (open * adj / close of the entry day), minus 1, so it matches an entry at the open and an exit at the close.
const { tradingDays } = require('../features/calendar-rules');
const { addDays } = require('../features/ny-time');

const GIVE_UP_SESSIONS = 3;
const usable = b => Boolean(b) && [b.open, b.close, b.adj].every(x => typeof x === 'number' && Number.isFinite(x) && x > 0);

// → { status: 'ok', value } | { status: 'wait', value: null } | { status: 'give-up', value: null }
function benchmarkFor(db, { benchmark = 'SPY', entryDay, exitDay }) {
  const q = db.stmt('SELECT open, close, adj_close AS adj FROM bar WHERE symbol = ? AND day = ?');
  const e = q.get(benchmark, entryDay), x = q.get(benchmark, exitDay);
  if (usable(e) && usable(x)) return { status: 'ok', value: x.adj / (e.open * (e.adj / e.close)) - 1 };
  const last = db.stmt('SELECT MAX(day) AS d FROM bar').get().d;
  const behind = last && last > exitDay ? tradingDays(addDays(exitDay, 1), last).length : 0;
  return { status: behind >= GIVE_UP_SESSIONS ? 'give-up' : 'wait', value: null };
}

module.exports = { benchmarkFor, GIVE_UP_SESSIONS };
