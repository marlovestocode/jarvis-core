'use strict';
// CL-0119: sectors, market regime, earnings moves and implied move, fundamentals for every member, the held-stock watch list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { parseSpSectors, parseNdxSectors, createSectors } = require('../src/core/stockman/research/sectors');
const { regimeSeries, breadthState, label } = require('../src/core/stockman/research/regime');
const { createInsight, earningsMoves } = require('../src/core/stockman/research/insight');
const { createWatch } = require('../src/core/stockman/research/watch');
const { describeStock, describeMarket, describeWatch } = require('../src/core/stockman/jarvis/tools');
const { buildReport } = require('../src/core/stockman/jarvis/hourly-report');

const FIX = path.join(__dirname, 'fixtures', 'stockman-data');

test('sectors: GICS from the S&P 500 page, ICB mapped to GICS from the Nasdaq-100 page', () => {
  const sp = parseSpSectors(fs.readFileSync(path.join(FIX, 'sp500-now-excerpt.html'), 'utf8'));
  assert.deepEqual(sp[0], { symbol: 'MMM', sector: 'Industrials', industry: 'Industrial Conglomerates', scheme: 'GICS' });
  const ndx = parseNdxSectors(fs.readFileSync(path.join(FIX, 'ndx-list-now-excerpt.html'), 'utf8'));
  assert.deepEqual(ndx.find(r => r.symbol === 'ADBE'), { symbol: 'ADBE', sector: 'Information Technology', industry: 'Software', scheme: 'ICB' });
  assert.equal(parseSpSectors('<html>no table</html>'), null);
});

test('sectors: refresh writes the file, S&P wins over ICB, an implausible page keeps the last good file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-sectors-'));
  const file = path.join(dir, 'stockman.sectors.json');
  const sp = fs.readFileSync(path.join(FIX, 'sp500-now-excerpt.html'), 'utf8'), ndx = fs.readFileSync(path.join(FIX, 'ndx-list-now-excerpt.html'), 'utf8');
  const calls = [];
  const fetcher = { getText: async (source, url) => { calls.push([source, url]); return { data: url.includes('S%26P') ? sp : ndx }; } };
  const s = createSectors({ fetcher, file, sleep: async () => {}, opts: { autoRun: false, minSp: 3 } });
  const c = await s.api.refresh();
  assert.ok(c.total >= c.sp500); assert.ok(calls.every(([src]) => src === 'wiki'));
  assert.equal(s.api.sectorOf('mmm').sector, 'Industrials');
  const spSyms = new Set(parseSpSectors(sp).map(r => r.symbol)), onlyNdx = parseNdxSectors(ndx).find(r => !spSyms.has(r.symbol)), both = parseNdxSectors(ndx).find(r => spSyms.has(r.symbol));
  if (onlyNdx) assert.equal(s.api.sectorOf(onlyNdx.symbol).scheme, 'ICB');
  if (both) assert.equal(s.api.sectorOf(both.symbol).scheme, 'GICS', 'the S&P 500 GICS sector wins');
  assert.ok(onlyNdx || both);
  assert.match(s.feature.health().summary, /^sectors: \d+ symbols classified/);
  const bad = createSectors({ fetcher: { getText: async () => ({ data: '<p>changed layout</p>' }) }, file, sleep: async () => {}, opts: { autoRun: false } });
  await assert.rejects(bad.api.refresh(), /the last good file is kept/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).bySymbol.MMM.sector, 'Industrials');
  assert.equal((await s.api.step()).status, 'fresh');
});

test('regime: trend from the 200-day average, volatility ranked against its own history, breadth bands', () => {
  const s = { day: [], adj: [] };
  let p = 100;
  for (let i = 0; i < 600; i++) { const r = i < 300 ? (i % 2 ? 0.021 : -0.019) : i < 500 ? (i % 2 ? 0.004 : -0.003) : (i % 2 ? 0.03 : -0.035); p *= 1 + r; s.day.push(`d${String(i).padStart(4, '0')}`); s.adj.push(p); }
  const m = regimeSeries(s);
  assert.equal(m.get('d0100').trend, null); assert.equal(m.get('d0450').trend, 'uptrend');
  assert.equal(m.get('d0450').volState, 'calm', 'small moves after a turbulent stretch');
  assert.equal(m.get('d0599').volState, 'stressed', 'large swings at the end'); assert.equal(m.get('d0599').trend, 'downtrend');
  assert.deepEqual([breadthState(0.7), breadthState(0.5), breadthState(0.3), breadthState(null)], ['broad', 'mixed', 'narrow', null]);
  assert.equal(label({ trend: 'uptrend', volState: 'calm', breadth: 'broad' }), 'uptrend, calm, broad breadth');
});

test('earnings moves: pre, after and unknown timing windows', () => {
  const s = { day: ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'], adj: [100, 110, 99, 99] };
  const mv = earningsMoves(s, [{ day: '2026-01-06', timing: 'pre' }, { day: '2026-01-06', timing: 'after' }, { day: '2026-01-06', timing: 'unknown' }]);
  assert.deepEqual(mv.map(x => x.move), [0.1, -0.1, -0.01]);
});

function rig() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(`CREATE TABLE bar(symbol TEXT, day TEXT, open REAL, high REAL, low REAL, close REAL, adj_close REAL, volume REAL);
    CREATE TABLE earnings_event(symbol TEXT, report_day TEXT, timing TEXT, kind TEXT, eps REAL, eps_forecast REAL, surprise_pct REAL, fiscal_quarter TEXT);
    CREATE TABLE spread_sample(symbol TEXT, sampled_at INTEGER, status TEXT, spread_bps REAL);
    CREATE TABLE candidate(symbol TEXT, day TEXT, scoring_build TEXT, eligible INTEGER, rank INTEGER, in_basket INTEGER, variants TEXT);
    CREATE TABLE paper_position(id INTEGER PRIMARY KEY, source TEXT, symbol TEXT, status TEXT, scoring_build TEXT, quantity REAL, entry_day TEXT, fill_entry_price REAL, expected_entry_price REAL);
    CREATE TABLE paper_fill(id INTEGER PRIMARY KEY, position_id INTEGER, leg TEXT, quantity REAL);
    CREATE TABLE option_sample(underlying TEXT, day TEXT, sampled_at INTEGER, expiry TEXT, dte INTEGER, strike REAL, under_price REAL, kind TEXT, mid REAL, iv REAL);`);
  const days = [];
  for (let d = Date.parse('2025-06-02T12:00:00Z'); d <= Date.parse('2026-11-20T12:00:00Z'); d += 86400000) { const w = new Date(d).getUTCDay(); if (w && w !== 6) days.push(new Date(d).toISOString().slice(0, 10)); }
  // tech names rise, energy names fall; TEC1 drops 8% on the last day
  const path_ = { TEC1: i => 100 * 1.002 ** i * (i === days.length - 1 ? 0.92 : 1), TEC2: i => 50 * 1.001 ** i, TEC3: i => 80 * 1.0015 ** i, NRG1: i => 60 * 0.999 ** i, SPY: i => 500 * 1.0004 ** i * (1 + 0.002 * (i % 2)) };
  const ins = raw.prepare('INSERT INTO bar VALUES (?,?,?,?,?,?,?,?)');
  for (const [s, f] of Object.entries(path_)) days.forEach((day, i) => { const p = f(i); ins.run(s, day, p, p, p, p, p, 1e6); });
  raw.exec(`INSERT INTO earnings_event VALUES ('TEC1','2026-10-28','unknown','actual',1,1,0,NULL), ('TEC1','2026-11-24','after','scheduled',NULL,1,NULL,NULL);
    INSERT INTO option_sample VALUES ('TEC1','2026-11-20',5,'2026-11-27',7,190,192,'call',6,0.5), ('TEC1','2026-11-20',5,'2026-11-27',7,190,192,'put',4,0.5),
      ('TEC1','2026-11-20',5,'2026-11-21',1,190,192,'call',3,0.5), ('TEC1','2026-11-20',4,'2026-11-27',7,190,192,'call',99,0.5),
      ('SPY','2026-11-20',5,'2026-12-19',29,600,600,'call',10,0.18), ('SPY','2026-11-20',5,'2026-12-19',29,600,600,'put',10,0.2);
    INSERT INTO paper_position(source, symbol, status, scoring_build, entry_day, fill_entry_price) VALUES ('broker-paper','TEC1','open','sbx-1','2026-11-02',230), ('broker-paper','TEC2','open','rev-v1.0/L5/vol','2026-11-18',60);`);
  const db = { stmt: s => raw.prepare(s) };
  const data = { bars: { lastBarDay: () => '2026-11-20' }, universe: { membersAsOf: () => ({ sp500: { symbols: ['TEC1', 'TEC2', 'TEC3', 'NRG1'] } }) } };
  const sectorMap = { TEC1: { sector: 'Information Technology', industry: 'Software', scheme: 'GICS' }, TEC2: { sector: 'Information Technology', industry: 'Software', scheme: 'GICS' }, TEC3: { sector: 'Information Technology', industry: null, scheme: 'ICB' }, NRG1: { sector: 'Energy', industry: 'Oil', scheme: 'GICS' } };
  const sectors = { sectorOf: s => sectorMap[s] || null, map: () => sectorMap };
  const research = { latest: () => ({ latest: null, fundamentals: { day: '2026-11-20', period: 'CY2026Q3', bySymbol: { TEC1: { growth: 0.25, margin: 0.18 } } } }) };
  return { raw, db, data, sectors, research, days };
}

test('stock card: sector against its peers, SEC fundamentals, past earnings moves and the options-implied move', () => {
  const { db, data, sectors, research } = rig();
  const s = createInsight({ data, getDb: () => db, research, sectors }).api.stock({ symbol: 'TEC1' });
  assert.equal(s.sector.name, 'Information Technology'); assert.equal(s.sector.peers, 2); assert.ok(s.sector.ret.m3 > 0);
  assert.deepEqual(s.fundamentals, { period: 'CY2026Q3', day: '2026-11-20', growth: 0.25, margin: 0.18 });
  assert.equal(s.earnings.moves.n, 1);
  // the report is after the close on 2026-11-24, so the reaction day is 2026-11-25: the first expiry on or after it is 2026-11-27, newest sample only
  assert.deepEqual(s.earnings.implied, { day: '2026-11-20', expiry: '2026-11-27', strike: 190, move: 0.0521 });
  const text = describeStock(s);
  assert.match(text, /Sector: Information Technology \(Software\); its 2 other index members averaged/);
  assert.match(text, /Fundamentals \(SEC, CY2026Q3\): revenue \+25\.0% year on year, net margin \+18\.0%/);
  assert.match(text, /around its last 1 reports; options priced a move of about 5\.2% by 2026-11-27/);
});

test('market: sector table and a regime label with SPY implied volatility', () => {
  const { db, data, sectors, research } = rig();
  const m = createInsight({ data, getDb: () => db, research, sectors }).api.market();
  assert.deepEqual(m.sectors.map(x => x.name), ['Information Technology', 'Energy']);
  assert.equal(m.regime.trend, 'uptrend'); assert.equal(m.regime.impliedVol, 0.19); assert.ok(m.regime.label.startsWith('uptrend'));
  const text = describeMarket(m);
  assert.match(text, /Regime: uptrend/); assert.match(text, /options imply 19%/); assert.match(text, /Sectors over 1 month: Information Technology [+-]/);
});

test('watch: earnings within 2 sessions, a big day, a drawdown from entry; quiet when nothing stands out', () => {
  const { raw, db } = rig();
  const w = createWatch({ getDb: () => db }).api.watch();
  assert.equal(w.held, 2); assert.equal(w.until, '2026-11-24');
  assert.deepEqual(w.items.map(x => [x.symbol, x.kind]), [['TEC1', 'earnings'], ['TEC1', 'drawdown'], ['TEC1', 'big day']]);
  assert.equal(w.items[0].who, 'sandbox'); assert.equal(w.items[2].move, -0.0782);
  const text = describeWatch(w);
  assert.match(text, /^Held names worth a look on 2026-11-20: 1 of 2 held names, 3 flags/); assert.match(text, /TEC1 \(sandbox\): reports on 2026-11-24 \(after\)/);
  raw.exec("DELETE FROM paper_position WHERE symbol = 'TEC1'");
  assert.match(describeWatch(createWatch({ getDb: () => db }).api.watch()), /^Nothing stands out among the 1 held names/);
  const { text: report } = buildReport({ state: { sandbox: { enabled: true, openPositions: [] }, watch: w, market: { day: '2026-11-20', up: 1, down: 1, newHighs: 0, newLows: 0, regime: { label: 'uptrend, calm, broad breadth' } } }, now: Date.parse('2026-11-22T18:00:00Z') });
  assert.match(report, /👀 Held\*\* · TEC1 reports Nov 24 · TEC1 -\d+\.\d% from entry · TEC1 -7\.8% day/);
  assert.match(report, /regime: uptrend, calm, broad breadth/);
});
