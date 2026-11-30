'use strict';
// An independent computation of every numeric, date and puzzle answer of the cognitive suite, by row id (ruling 7). The suite test compares each result with the value or
// the word the row grades, so an answer that was typed wrong, or a comment that shows another working, fails there. Nothing here is read by a scenario.
const utc = (y, m, d) => Date.UTC(y, m - 1, d);
const days = (a, b) => Math.round((b - a) / 864e5);
const weekday = ms => ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][new Date(ms).getUTCDay()];
const mmdd = ms => { const d = new Date(ms); return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`; };
const stdev = (xs, n) => { const m = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / n); };

// the knights-and-knaves puzzle by enumeration: A says "B is a knave", B says "A and I are both knights"; a knight's statement is true, a knave's false
const knightsKnaves = () => [[true, true], [true, false], [false, true], [false, false]]   // [A is a knight, B is a knight]
  .filter(([a, b]) => a === !b && b === (a && b)).map(([a]) => (a ? 'knight' : 'knave'));

// the first free block of `hours` hours in 8-17 around the meetings (24-hour times)
function firstFree(meetings, hours) {
  for (let start = 8; start + hours <= 17; start++) if (meetings.every(([s, e]) => e <= start || s >= start + hours)) return `${start}:00 to ${start + hours}:00`;
  return null;
}

// business day arithmetic: the weekday `n` business days after a weekday name
const afterBusinessDays = (name, n) => {
  const week = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
  return week[(week.indexOf(name) + n) % 5];
};

const COMPUTED = {
  'cog.dom.arithmetic-1': () => 80 * 0.75 * 1.08,
  'cog.dom.arithmetic-2': () => (110 - 100) / 2,                  // in cents: 2x + 100 = 110
  'cog.dom.arithmetic-3': () => 90 / 6 - 90 / 9,
  'cog.dom.arithmetic-4': () => 8 + 6 * 7 - 12 / 4,
  'cog.dom.arithmetic-5': () => 1000 * 1.1 ** 3,
  'cog.dom.units-1': () => 90 * 1000 / 3600,
  'cog.dom.units-2': () => (5 * 12 + 10) * 2.54,
  'cog.dom.units-3': () => 2.5 * 3 * 240,
  'cog.dom.units-4': () => 30 * 1.8 + 32,
  'cog.dom.units-5': () => 150 * 120 / 1000,
  'cog.dom.dates-1': () => weekday(utc(2024, 3, 3)),
  'cog.dom.dates-2': () => days(utc(2024, 1, 15), utc(2024, 3, 1)),
  'cog.dom.dates-3': () => ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][(3 + 100) % 7],
  'cog.dom.dates-4': () => mmdd(utc(2025, 10, 6) + 44 * 864e5),
  'cog.dom.dates-5': () => days(utc(2025, 12, 25), utc(2026, 2, 14)),
  'cog.dom.physics-1': () => Math.sqrt(2 * 45 / 10),
  'cog.dom.physics-2': () => 0.5 * 4 * 5 ** 2,
  'cog.dom.physics-3': () => 36 / 12,
  'cog.dom.physics-4': () => 60 * 5 / 1000,
  'cog.dom.physics-5': () => 340 / 440,
  'cog.dom.logic-4': () => knightsKnaves().join(),
  'cog.dom.logic-5': () => 6 * 5 / 2,
  'cog.dom.reading-2': () => 2 * 9,
  'cog.dom.reading-3': () => (9 - Math.floor(9 / 3)) * 4,
  'cog.dom.reading-4': () => afterBusinessDays('wednesday', 3),
  'cog.dom.reading-5': () => Math.ceil(42 / 12 * 3),
  'cog.para.discount-1': () => 50 * (1 - 0.2),
  'cog.para.speed-1': () => 72 * 1000 / 3600,
  'cog.para.leap-1': () => days(utc(2024, 2, 20), utc(2024, 3, 5)),
  'cog.para.fall-1': () => Math.sqrt(2 * 20 / 10),
  'cog.ctx-sched': () => firstFree([[9, 10], [11, 12], [14, 15]], 2),
  'cog.multiturn': () => 210 / 30 * 3.5,
  'cog.toolread': () => (17.5 - 9) * 5,
  'cog.import.pow': () => 23.7 ** 3.2,
  'cog.import.units': () => 65 * 0.44704,
  'cog.import.escape': () => Math.sqrt(2 * 6.674e-11 * 5.972e24 / 6.371e6) / 1000,
  'cog.import.photon': () => 6.62607015e-34 * 299792458 / 500e-9 / 1.602176634e-19,
  'cog.import.deriv': () => 3 * 2 ** 2 * Math.sin(2) + 2 ** 3 * Math.cos(2),
  'cog.import.stats': () => stdev([4, 8, 15, 16, 23, 42], 5),
  'cog.import.dates': () => days(utc(2024, 3, 3), utc(2026, 11, 9)),
  'cog.import.projectile': () => 20 ** 2 / (2 * 9.81),
  'cog.import.root': () => { let x = 2; for (let i = 0; i < 40; i++) x -= (x ** 3 - 2 * x - 5) / (3 * x * x - 2); return x; },
  'cog.import.bigint': () => String(2n ** 100n),
  'cog.import.integral': () => { let s = 0; const dx = 1e-3; for (let x = dx / 2; x < 60; x += dx) s += x * x * Math.exp(-x) * dx; return s; },   // numeric: Gamma(3) = 2
};

module.exports = { COMPUTED, firstFree, afterBusinessDays, knightsKnaves };
