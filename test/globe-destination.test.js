const test = require('node:test');
const assert = require('node:assert/strict');
const { normaliseDestination, matchDestination, portLocode, PORTS } = require('../src/core/globe/destination');

const n = raw => normaliseDestination(raw);

test('a UN/LOCODE, with or without a space or hyphen, is a locode', () => {
  for (const raw of ['USHOU', 'US HOU', 'US-HOU', 'ushou', ' US  HOU ']) assert.deepEqual(n(raw), { name: null, locode: 'USHOU' }, raw);
  assert.deepEqual(n('NLRTM'), { name: null, locode: 'NLRTM' });
  assert.deepEqual(n('CN SH1'), { name: null, locode: 'CNSH1' }, 'digits are allowed in the last three');
});

test('a name loses a trailing state or country and a leading PORT OF', () => {
  assert.deepEqual(n('HOUSTON TX'), { name: 'HOUSTON', locode: null });
  assert.deepEqual(n('HOUSTON, TEXAS'), { name: 'HOUSTON', locode: null });
  assert.deepEqual(n('HOUSTON USA'), { name: 'HOUSTON', locode: null });
  assert.deepEqual(n('HOUSTON TX USA'), { name: 'HOUSTON', locode: null });
  assert.deepEqual(n('Houston Texas'), { name: 'HOUSTON', locode: null });
  assert.deepEqual(n('PORT OF HOUSTON'), { name: 'HOUSTON', locode: null });
  assert.deepEqual(n('NEW ORLEANS, LA'), { name: 'NEW ORLEANS', locode: null });
  assert.deepEqual(n('ROTTERDAM, NETHERLANDS'), { name: 'ROTTERDAM', locode: null });
  assert.deepEqual(n('  singapore  '), { name: 'SINGAPORE', locode: null });
  assert.deepEqual(n('NEW YORK'), { name: 'NEW YORK', locode: null }, 'YORK is not a state');
  assert.deepEqual(n('TX'), { name: 'TX', locode: null }, 'nothing is left to strip, so it stays');
});

test('a route keeps its last leg', () => {
  assert.deepEqual(n('SINGAPORE>HOUSTON'), { name: 'HOUSTON', locode: null });
  assert.deepEqual(n('SINGAPORE > HOUSTON TX'), { name: 'HOUSTON', locode: null });
  assert.deepEqual(n('A => B'), { name: 'B', locode: null });
  assert.deepEqual(n('ANTWERP TO NEW ORLEANS'), { name: 'NEW ORLEANS', locode: null });
  assert.deepEqual(n('SGSIN>USHOU'), { name: null, locode: 'USHOU' });
  assert.equal(n('HOUSTON>FOR ORDERS'), null, 'the last leg is a placeholder');
  assert.deepEqual(n('TOKYO'), { name: 'TOKYO', locode: null }, 'TO inside a word is not a route');
});

test('placeholders and junk are no destination', () => {
  for (const raw of ['', '   ', null, undefined, 'NONE', 'N/A', 'NA', 'NIL', 'TBA', 'TBD', 'TBC', 'UNKNOWN', 'FOR ORDERS', 'ORDERS', 'F/O', 'AT SEA', 'at sea',
    '0', '0000', '....', '-- --', '@@@@', 12]) assert.equal(n(raw), null, String(raw));
});

test('a long junk string stays bounded', () => {
  const r = n('X'.repeat(500));
  assert.ok(r && r.name && r.name.length <= 80);
  const ctl = n('HOU\u0000STON\u0007');
  assert.ok(ctl === null || !/[\u0000-\u001f]/.test(ctl.name || ctl.locode));
});

test('the port table pairs names and codes', () => {
  assert.equal(portLocode('HOUSTON'), 'USHOU');
  assert.equal(portLocode('NEW ORLEANS'), 'USMSY');
  assert.equal(portLocode('ROTTERDAM'), 'NLRTM');
  assert.equal(portLocode('SINGAPORE'), 'SGSIN');
  assert.equal(portLocode('SHANGHAI'), 'CNSHA');
  assert.equal(portLocode('NOWHERE'), null);
  const names = Object.keys(PORTS);
  assert.ok(names.length >= 38 && names.length <= 60, `about 40 ports, got ${names.length}`);
  assert.equal(new Set(Object.values(PORTS)).size, names.length, 'one code per port');
  for (const [k, v] of Object.entries(PORTS)) { assert.match(k, /^[A-Z ]+$/); assert.match(v, /^[A-Z]{2}[A-Z0-9]{3}$/); }
});

test('matching: by name, by code, by the port table, and not by a longer name', () => {
  const q = normaliseDestination('Houston');
  const ship = raw => normaliseDestination(raw);
  assert.equal(matchDestination(q, ship('HOUSTON TX')), true, 'name');
  assert.equal(matchDestination(q, ship('HOUSTON')), true);
  assert.equal(matchDestination(q, ship('HOUSTON SHIP CHANNEL')), true, 'followed by a space');
  assert.equal(matchDestination(q, ship('USHOU')), true, 'the ship says the code, the port table knows Houston');
  assert.equal(matchDestination(q, ship('US HOU')), true);
  assert.equal(matchDestination(q, ship('NEW HOUSTON')), false);
  assert.equal(matchDestination(q, ship('HOUSTONIA')), false, 'not a prefix of a word');
  assert.equal(matchDestination(q, ship('USMSY')), false);
  assert.equal(matchDestination(q, ship('FOR ORDERS')), false, 'no destination never matches');
  assert.equal(matchDestination(q, null), false);
  // a query that is a code matches the ship's name through the port table
  const qc = normaliseDestination('USHOU');
  assert.equal(matchDestination(qc, ship('HOUSTON')), true);
  assert.equal(matchDestination(qc, ship('USHOU')), true);
  assert.equal(matchDestination(qc, ship('NEW HOUSTON')), false);
  // a port that is not in the table matches by name only
  const qd = normaliseDestination('Tiny Harbour');
  assert.equal(matchDestination(qd, ship('TINY HARBOUR')), true);
  assert.equal(matchDestination(qd, ship('USHOU')), false);
  // a five-letter name that looks like a code still matches when the ship typed it as a name
  assert.equal(matchDestination(normaliseDestination('Dakar'), ship('DAKAR')), true);
});

// If this ever flakes on a loaded machine, raise the 20 ms budget below; do not add more iterations (best-of already hides a noisy run).
test('normalising 6,000 strings takes under 20 ms', () => {
  const dests = [];
  for (let i = 0; i < 6000; i++) dests.push(i % 3 === 0 ? `PORT NUMBER ${i} TX` : i % 3 === 1 ? 'US' + String.fromCharCode(65 + (i % 26), 65 + ((i >> 3) % 26), 65 + ((i >> 5) % 26)) : `A${i}>CITY ${i}, TEXAS`);
  let best = Infinity;
  for (let k = 0; k < 12; k++) { const t = process.hrtime.bigint(); for (const d of dests) normaliseDestination(d); best = Math.min(best, Number(process.hrtime.bigint() - t) / 1e6); }
  assert.ok(best < 20, `took ${best.toFixed(1)} ms`);
});

test('prototype names are not ports', () => {
  assert.equal(portLocode('constructor'), null);
  assert.equal(portLocode('toString'), null);
  assert.equal(matchDestination(normaliseDestination('constructor'), normaliseDestination('constructor')), true, 'an ordinary name');
});
