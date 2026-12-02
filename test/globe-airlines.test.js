// Plan 11 Task 4: the airline table of the voice tools (src/core/globe/airlines.js) and its parity with the wallpaper's flight filter (jarvis-desktop wallpaper/js/airlines.js).
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-military-filters-design.md §3 "airlines.js" and §4 "The tool".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TABLE, airlineCode, airlineName, normalize, SPOKEN } = require('../src/core/globe/airlines');

// the 56 entries of the spec, in its order: code, name. The wallpaper's test/airlines.test.js pins the same list; a change in one repo fails the other.
const PINNED = [
  ['DAL', 'Delta'], ['AAL', 'American'], ['UAL', 'United'], ['SWA', 'Southwest'], ['ASA', 'Alaska'], ['JBU', 'JetBlue'], ['FFT', 'Frontier'], ['NKS', 'Spirit'],
  ['ACA', 'Air Canada'], ['WJA', 'WestJet'], ['AMX', 'Aeromexico'], ['VOI', 'Volaris'], ['TAM', 'LATAM Brasil'], ['AVA', 'Avianca'], ['GLO', 'Gol'],
  ['BAW', 'British Airways'], ['DLH', 'Lufthansa'], ['AFR', 'Air France'], ['KLM', 'KLM'], ['RYR', 'Ryanair'], ['EZY', 'easyJet'], ['WZZ', 'Wizz Air'], ['IBE', 'Iberia'],
  ['SAS', 'Scandinavian'], ['FIN', 'Finnair'], ['SWR', 'Swiss'], ['TAP', 'TAP Portugal'], ['AUA', 'Austrian'], ['LOT', 'LOT'], ['VIR', 'Virgin Atlantic'],
  ['THY', 'Turkish'], ['UAE', 'Emirates'], ['QTR', 'Qatar'], ['ETD', 'Etihad'], ['ETH', 'Ethiopian'], ['ELY', 'El Al'],
  ['SIA', 'Singapore'], ['MAS', 'Malaysia'], ['THA', 'Thai'], ['CPA', 'Cathay Pacific'], ['ANA', 'All Nippon'], ['JAL', 'Japan Airlines'], ['KAL', 'Korean Air'], ['AAR', 'Asiana'],
  ['CCA', 'Air China'], ['CES', 'China Eastern'], ['CSN', 'China Southern'], ['QFA', 'Qantas'], ['ANZ', 'Air New Zealand'], ['AIC', 'Air India'],
  ['FDX', 'FedEx'], ['UPS', 'UPS'], ['SKW', 'SkyWest'], ['RPA', 'Republic'], ['ENY', 'Envoy'], ['EDV', 'Endeavor'],
];

test('the table is the 56 entries of the spec, codes and names pinned (the same list as the wallpaper\'s)', () => {
  assert.equal(PINNED.length, 56);
  assert.deepEqual(TABLE.map(e => [e.code, e.name]), PINNED);
  for (const c of ['SKW', 'RPA', 'ENY', 'EDV']) assert.ok(airlineName(c), c);
  assert.ok(Object.isFrozen(TABLE));
});

test('every code is three capital letters and appears once; no spoken form belongs to two airlines', () => {
  const codes = TABLE.map(e => e.code);
  for (const c of codes) assert.match(c, /^[A-Z]{3}$/);
  assert.equal(new Set(codes).size, codes.length);
  const seen = new Set();
  for (const e of TABLE) for (const n of [e.name, ...(e.aliases || [])]) { const k = normalize(n); assert.ok(k, n); assert.ok(!seen.has(k), 'duplicate name or alias: ' + n); seen.add(k); }
  assert.deepEqual([...SPOKEN].sort(), [...seen].sort());
});

test('parity: when the wallpaper repo is next to this one, its airlines.js has the same codes, names and aliases', t => {
  const siblings = ['jarvis-desktop-gev', 'jarvis-desktop'].map(d => path.join(__dirname, '..', '..', d, 'wallpaper', 'js', 'airlines.js'));
  const file = siblings.find(f => fs.existsSync(f));
  if (!file) return t.skip('the jarvis-desktop repo is not next to this one; the pinned list above is the check');
  const theirs = require(file);
  assert.deepEqual(theirs.TABLE.map(e => [e.code, e.name, ...(e.aliases || [])]), TABLE.map(e => [e.code, e.name, ...(e.aliases || [])]), `parity with ${file}`);
  for (const text of ['Delta', 'delta airlines', 'DAL', 'british', 'Federal Express', 'SkyWest', 'jet blue', 'Acme Air', '']) assert.equal(airlineCode(text), theirs.resolve(text), text);
});

test('airlineCode: a name, a name with airlines or airways, a code in any case', () => {
  for (const t of ['Delta', 'delta airlines', 'Delta Air Lines', 'DELTA', 'DAL', 'dal', ' Dal ']) assert.equal(airlineCode(t), 'DAL', t);
  assert.equal(airlineCode('United Airlines'), 'UAL');
  assert.equal(airlineCode('American Airlines'), 'AAL');
  assert.equal(airlineCode('british'), 'BAW');
  assert.equal(airlineCode('British Airways'), 'BAW');
  assert.equal(airlineCode('Air Canada'), 'ACA');
  assert.equal(airlineCode('jet blue'), 'JBU');
  assert.equal(airlineCode('Federal Express'), 'FDX');
  assert.equal(airlineCode('Cathay'), 'CPA');
  assert.equal(airlineCode('Lufthansa'), 'DLH');
  assert.equal(airlineCode('Gol'), 'GLO', 'a three-letter NAME of the table is that airline, not the letters GOL');
  assert.equal(airlineCode('Émirates'), 'UAE', 'accents are ignored');
});

test('airlineCode: three letters that are not in the table are taken as a code (an operator we do not list still filters); a longer name that is not in it is refused', () => {
  for (const [t, c] of [['XYZ', 'XYZ'], ['xyz', 'XYZ'], ['Del', 'DEL']]) assert.equal(airlineCode(t), c, t);
  for (const t of ['Acme Air', 'Deltaa', 'airlines', 'american eagle', 'delta connection', '', '   ', 'air lines', 'Air Lines']) assert.equal(airlineCode(t), null, JSON.stringify(t));
});

test('airlineCode and airlineName: junk in is null out, and a text named like an Object member is not found', () => {
  for (const t of [null, undefined, 5, {}, [], ['DAL'], true, 'constructor', '__proto__', 'toString', 'hasOwnProperty']) assert.equal(airlineCode(t), null, String(t));
  assert.equal(airlineName('DAL'), 'Delta');
  assert.equal(airlineName('dal'), null, 'codes are capital letters');
  for (const t of ['XYZ', '', null, undefined, 5, 'constructor', '__proto__']) assert.equal(airlineName(t), null, String(t));
});

test('every name of the old 27-entry table still resolves to the same code (nothing the voice could say before is lost)', () => {
  const old = { delta: 'DAL', united: 'UAL', american: 'AAL', southwest: 'SWA', jetblue: 'JBU', alaska: 'ASA', spirit: 'NKS', frontier: 'FFT', 'air canada': 'ACA', westjet: 'WJA',
    british: 'BAW', lufthansa: 'DLH', 'air france': 'AFR', klm: 'KLM', ryanair: 'RYR', easyjet: 'EZY', turkish: 'THY', emirates: 'UAE', qatar: 'QTR', etihad: 'ETD',
    qantas: 'QFA', singapore: 'SIA', cathay: 'CPA', 'cathay pacific': 'CPA', fedex: 'FDX', 'federal express': 'FDX', ups: 'UPS' };
  for (const [name, code] of Object.entries(old)) assert.equal(airlineCode(name), code, name);
  assert.equal(Object.keys(old).length, 27);
});
