// Audit B2 (vault note 11, CL-0144): a ticker can be reused by another security. deepen() stores a former member's series only when the
// provider's company is the listed one and the series covers its membership; what fails is `not_found` for recovery. Current members are exempt.
// Also the stored-series audit (report, and --apply) and universe.identityOf. No network, in-memory databases (the CLI test uses a temp folder).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createStockman } = require('../src/core/stockman/app');
const { createMockProvider } = require('../src/core/stockman/stocks/mock');
const { createBars } = require('../src/core/stockman/features/bars');
const { createRecover } = require('../src/core/stockman/features/recover');
const { createUniverse } = require('../src/core/stockman/features/universe');
const { nameMatches, identityVerdict } = require('../src/core/stockman/features/identity');
const { nyWallToMs } = require('../src/core/stockman/features/ny-time');
const { tradingDays } = require('../src/core/stockman/features/calendar-rules');

const bar = (day, px = 100) => ({ t: nyWallToMs(day, '09:30'), open: px, high: px + 2, low: px - 2, close: px + 1, adjClose: px + 0.5, volume: 1000 });
const days = (a, b) => tradingDays(a, b);
const TARGET = '2026-11-16', FROM = '2026-11-02';
const ticking = () => { let t = Date.parse('2026-11-17T01:00:00Z'); return () => (t += 1); };

// a provider that answers from a map { SYMBOL: { name, bars } }
const provider = map => ({ name: 'idmock', capabilities: { ranges: ['1mo', '10y'], intervals: ['1d'] }, async getQuote() { throw new Error('x'); },
  async getHistory({ symbol }) {
    const m = map[symbol];
    if (!m) { const e = new Error(`no ${symbol}`); e.code = 'NOT_FOUND'; throw e; }
    return { symbol, currency: 'USD', range: '10y', interval: '1d', source: 'yahoo', fetchedAt: 1, stale: false, ageMs: 0, bars: m.bars, name: m.name, skipped: 0 };
  } });
async function make(map, { withRecover = false, alpaca = { dailyBars: async () => [] } } = {}) {
  const now = ticking();
  const built = createBars({ now, sleep: async () => {} });
  const rec = withRecover ? createRecover({ alpaca, now, sleep: async () => {}, opts: { autoRun: false } }) : null;
  const app = createStockman({ env: {}, dataDir: os.tmpdir(), dbFile: ':memory:', log: () => {}, provider: provider(map), now, sleep: async () => {} });
  app.use(built.feature); if (rec) app.use(rec.feature);
  await app.start();
  return { app, b: built.api, rec: rec && rec.api };
}
const series = (a, b) => days(a, b).map(d => bar(d));
const FORMER = { current: false, names: ['Paramount Global'], firstMember: '2022-04-01', lastMember: '2026-10-01' };
const row = (app, s) => app.db.stmt('SELECT * FROM bar_history WHERE symbol = ?').get(s);
const nBars = (app, s) => Number(app.db.stmt('SELECT COUNT(*) AS n FROM bar WHERE symbol = ?').get(s).n);

test('identity T1: the name matcher refuses PARA and accepts the same company under another spelling', () => {
  const accept = [
    ['International Business Machines Corporation', 'IBM', 'IBM'], ['NOV Inc.', 'National Oilwell Varco Inc.', 'NOV'],
    ['The Bank of New York Mellon Corporation', 'BNY Mellon', 'BK'], ['Eli Lilly and Company', 'Lilly (Eli)', 'LLY'], ["The Campbell's Company", 'Campbell Soup', 'CPB'],
    ['3M Company', '3M', 'MMM'], ['D.R. Horton, Inc.', 'D. R. Horton', 'DHI'], ['W.W. Grainger, Inc.', 'W. W. Grainger', 'GWW'],
    ['The Walt Disney Company', 'Walt Disney Company (The)', 'DIS'], ['V.F. Corporation', 'VF Corporation', 'VFC'], ['Nestlé S.A.', 'Nestle', 'NSRGY'],
  ];
  for (const [prov, list] of accept) assert.equal(nameMatches(prov, [list]).ok, true, `${prov} / ${list}`);
  const refuse = [
    ['Parabolic Technologies, Inc.', 'Paramount Global', 'PARA'], ['Parabolic Technologies, Inc.', 'Paramount', 'PARA'],
    ['ProShares S&P 500 Dynamic Daily Buffer ETF', 'Facebook, Inc.', 'FB'], ['LandBridge Corporation', 'L Brands Inc.', 'LB'],
    ['Harbor PanAgora Dynamic Large Cap Core ETF', 'IHS Markit Ltd.', 'INFO'], ['Global Technologies Ltd', 'Paramount Global', 'PARA'],
    [null, 'Paramount Global', 'PARA'], ['', 'Paramount Global', 'PARA'],
    // matched only through the ticker, never through the listed name: refused. SLB is a current member, so deepen exempts it anyway;
    // a refused former member only goes to recovery. A new owner of a reused ticker often has a name that fits its own ticker, so the
    // ticker must not vouch for a name (review of CL-0144).
    ['SLB N.V.', 'Schlumberger', 'SLB'],
    ['Alpha Beta Corp', 'Zenith Motors', 'AB'],        // the provider's initials spell the ticker, and nothing ties it to the listed company
    ['AB Holdings Inc.', 'Zenith Motors', 'AB'],       // the ticker is a whole word of the provider name, and nothing else ties it
  ];
  for (const [prov, list] of refuse) assert.equal(nameMatches(prov, [list]).ok, false, `${prov} / ${list}`);
  assert.equal(nameMatches('Parabolic Technologies, Inc.', ['Paramount', 'Paramount Global', 'Viacom']).ok, false, 'every list name is tried');
  assert.equal(nameMatches('Viacom Inc.', ['Paramount', 'Viacom']).ok, true, 'any list name may match');
});

test('identity T2: a former member whose provider name is another company stores nothing and becomes not_found', async () => {
  const { app, b } = await make({ PARA: { name: 'Parabolic Technologies, Inc.', bars: series('2026-11-02', '2026-11-16') } });
  const r = await b.deepen({ symbols: ['PARA'], from: FROM, target: TARGET, identity: () => FORMER });
  assert.equal(r.identityRefused, 1);
  assert.equal(r.ok, 0);
  assert.equal(nBars(app, 'PARA'), 0, 'nothing stored');
  const h = row(app, 'PARA');
  assert.equal(h.status, 'not_found');
  assert.match(h.note, /^identity check failed: name /);
  assert.match(h.note, /provider "Parabolic Technologies, Inc\."/);
  assert.match(h.note, /list "Paramount Global"/);
  assert.match(h.note, /membership 2022-04-01\.\.2026-10-01/);
  assert.ok(!h.note.startsWith('recover:'));
  assert.equal(b.deepPending({ symbols: ['PARA'], from: FROM }).length, 0, 'not asked again by the history step');
  await app.stop();
});

test('identity T3: a series that starts after the membership ended is refused by coverage, even with the right name', async () => {
  const { app, b } = await make({ SBNY: { name: 'Signature Bank', bars: series('2026-11-09', '2026-11-16') } });
  const r = await b.deepen({ symbols: ['SBNY'], from: FROM, target: TARGET, identity: () => ({ current: false, names: ['Signature Bank'], firstMember: '2022-01-01', lastMember: '2023-01-01' }) });
  assert.equal(r.identityRefused, 1);
  assert.equal(nBars(app, 'SBNY'), 0);
  assert.match(row(app, 'SBNY').note, /^identity check failed: coverage /);
  // within the 100-day margin after the last snapshot it is accepted
  const id = { current: false, names: ['Xylo'], firstMember: '2022-01-01', lastMember: '2023-01-01' };
  assert.equal(identityVerdict(id, { providerName: 'Xylo Corp', firstDay: '2023-04-01', lastDay: '2023-05-01' }).ok, true);
  assert.equal(identityVerdict(id, { providerName: 'Xylo Corp', firstDay: '2023-04-12', lastDay: '2023-05-01' }).ok, false);
  await app.stop();
});

test('identity T4: a CURRENT member whose provider name differs completely is stored as before', async () => {
  const { app, b } = await make({ SLB: { name: 'Totally Different Name Corp', bars: series('2026-11-02', '2026-11-16') } });
  const r = await b.deepen({ symbols: ['SLB'], from: FROM, target: TARGET, identity: () => ({ ...FORMER, current: true, names: ['Schlumberger'] }) });
  assert.equal(r.identityRefused, 0);
  assert.equal(r.ok, 1);
  assert.equal(nBars(app, 'SLB'), 11);
  assert.equal(row(app, 'SLB').status, 'ok');
  await app.stop();
});

test('identity T5: without an identity argument, and for the benchmark (identity null), behaviour is unchanged', async () => {
  const map = { PARA: { name: 'Parabolic Technologies, Inc.', bars: series('2026-11-02', '2026-11-16') }, SPY: { name: 'SPDR S&P 500 ETF Trust', bars: series('2026-11-02', '2026-11-16') } };
  const A = await make(map);
  const r1 = await A.b.deepen({ symbols: ['PARA'], from: FROM, target: TARGET });
  assert.deepEqual([r1.ok, r1.identityRefused], [1, 0]);
  assert.equal(nBars(A.app, 'PARA'), 11);
  await A.app.stop();
  const B = await make(map);
  const r2 = await B.b.deepen({ symbols: ['SPY'], from: FROM, target: TARGET, identity: s => (s === 'SPY' ? null : FORMER) });
  assert.deepEqual([r2.ok, r2.identityRefused], [1, 0]);
  await B.app.stop();
});

test('identity T6: a refused symbol is then picked up by recovery (not_found, note without the recover: mark)', async () => {
  const calls = [];
  const { app, b, rec } = await make({ PARA: { name: 'Parabolic Technologies, Inc.', bars: series('2026-11-02', '2026-11-16') } },
    { withRecover: true, alpaca: { dailyBars: async (s, o) => { calls.push([s, o.adjustment]); return []; } } });
  await b.deepen({ symbols: ['PARA'], from: FROM, target: TARGET, identity: () => FORMER });
  const r = await rec.step();
  assert.equal(r.tried, 1, 'recovery tried the symbol');
  assert.ok(calls.some(c => c[0] === 'PARA'), 'it asked Alpaca for the listed company history');
  assert.match(row(app, 'PARA').note, /^recover: /, 'now marked tried');
  await app.stop();
});

test('identity T7: identityOf reports a current member, a former member and an unknown symbol from the stored lists', async () => {
  const now = () => Date.parse('2026-11-17T20:00:00Z');
  const u = createUniverse({ fetcher: { getText: async () => { throw new Error('no network'); } }, now });
  const app = createStockman({ env: {}, dataDir: os.tmpdir(), dbFile: ':memory:', log: () => {}, provider: createMockProvider(), now, sleep: async () => {} });
  app.use(u.feature); await app.start();
  const snap = (kind, asOf, members, status = 'ok') => {
    const id = Number(app.db.stmt('INSERT INTO universe_snapshot(index_name, kind, as_of, source, fetched_at, status, n) VALUES (?,?,?,?,?,?,?)').run('sp500', kind, asOf, 'wikipedia', 1, status, members.length).lastInsertRowid);
    for (const [s, n] of members) app.db.stmt('INSERT INTO universe_member(snapshot_id, symbol, yahoo_symbol, name) VALUES (?,?,?,?)').run(id, s, s, n);
  };
  snap('history', '2022-04-01', [['PARA', 'Paramount'], ['AAPL', 'Apple Inc.']]);
  snap('history', '2025-07-01', [['PARA', 'Paramount Global'], ['AAPL', 'Apple Inc.']]);
  snap('history', '2024-01-01', [['BAD', 'Bad Co']], 'failed');
  snap('current', '2026-11-17', [['AAPL', 'Apple Inc.'], ['NEWB', 'New Co']]);
  assert.deepEqual(u.api.identityOf('PARA'), { current: false, names: ['Paramount', 'Paramount Global'], firstMember: '2022-04-01', lastMember: '2025-07-01' });
  assert.equal(u.api.identityOf('AAPL').current, true);
  assert.deepEqual([u.api.identityOf('NEWB').firstMember, u.api.identityOf('NEWB').lastMember], ['2026-11-17', '2026-11-17']);
  assert.equal(u.api.identityOf('BAD'), null, 'a snapshot that is not ok does not count');
  assert.equal(u.api.identityOf('NOPE'), null);
  await app.stop();
});

test('identity T8: the audit reports stored bad series and changes nothing; apply resets them and keeps recovered bars', async () => {
  const map = { PARA: { name: 'Parabolic Technologies, Inc.', bars: series('2026-11-02', '2026-11-16') }, IBM: { name: 'International Business Machines Corporation', bars: series('2026-11-02', '2026-11-16') },
    SLB: { name: 'Totally Different Name Corp', bars: series('2026-11-02', '2026-11-16') } };
  const { app, b } = await make(map);
  await b.deepen({ symbols: ['PARA', 'IBM', 'SLB'], from: FROM, target: TARGET });                // stored as before: all three "ok"
  app.db.stmt("INSERT INTO bar(symbol, day, open, high, low, close, adj_close, volume, source, fetched_at) VALUES ('PARA','2021-01-04',1,2,1,1,1,1,'alpaca-sip',1)").run();
  const ids = { PARA: FORMER, IBM: { current: false, names: ['IBM'], firstMember: '2020-01-01', lastMember: '2026-10-01' }, SLB: { current: true, names: ['Schlumberger'], firstMember: '2020-01-01', lastMember: '2026-11-17' } };
  const identity = s => ids[s] || null;
  const before = nBars(app, 'PARA');
  const rep = b.identityAudit({ identity });
  assert.deepEqual(rep.map(r => [r.symbol, r.rule]), [['PARA', 'name']], 'IBM matches, SLB is current');
  assert.equal(nBars(app, 'PARA'), before, 'report only');
  assert.equal(row(app, 'PARA').status, 'ok');
  const done = b.identityAudit({ identity, apply: true });
  assert.equal(done[0].deleted, 11);
  assert.equal(nBars(app, 'PARA'), 1, 'only the alpaca-sip bar is left');
  const h = row(app, 'PARA');
  assert.deepEqual([h.status, h.n, h.first_day], ['not_found', 0, null]);
  assert.match(h.note, /^identity check failed: name /);
  assert.equal(nBars(app, 'IBM'), 11); assert.equal(nBars(app, 'SLB'), 11);
  assert.deepEqual(b.identityAudit({ identity, apply: true }), [], 'a second run finds nothing');
  await app.stop();
});

test('identity T8: the CLI command `data identity-audit` reports, and `--apply` resets, on a database file in a temp folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-identity-'));
  const keep = process.env.STOCKMAN_DATA_DIR;
  process.env.STOCKMAN_DATA_DIR = dir;
  try {
    const { main } = require('../src/core/stockman/cli');
    const lines = [], out = l => lines.push(String(l));
    assert.equal(await main(['data', 'status'], out), 0);   // opens the database with every data migration applied
    const raw = new DatabaseSync(path.join(dir, 'stockman.db'));
    const sid = Number(raw.prepare("INSERT INTO universe_snapshot(index_name, kind, as_of, source, fetched_at, status, n) VALUES ('sp500','history','2022-04-01','wikipedia',1,'ok',1)").run().lastInsertRowid);
    raw.prepare("INSERT INTO universe_member(snapshot_id, symbol, yahoo_symbol, name) VALUES (?, 'PARA', 'PARA', 'Paramount Global')").run(sid);
    raw.prepare("INSERT INTO bar_history(symbol, status, from_day, first_day, last_day, n, provider_name, attempts, note) VALUES ('PARA','ok','2019-01-01','2021-02-12','2026-11-16',1,'Parabolic Technologies, Inc.',1,NULL)").run();
    raw.prepare("INSERT INTO bar(symbol, day, open, high, low, close, adj_close, volume, source, fetched_at) VALUES ('PARA','2026-11-16',1,2,1,1,1,1,'yahoo',1)").run();
    lines.length = 0;
    assert.equal(await main(['data', 'identity-audit'], out), 0);
    assert.match(lines.join('\n'), /PARA: name; provider "Parabolic Technologies, Inc\."/);
    assert.match(lines.join('\n'), /1 stored series fail the identity check; nothing changed/);
    assert.equal(Number(raw.prepare("SELECT COUNT(*) AS n FROM bar WHERE symbol = 'PARA'").get().n), 1, 'the report changed nothing');
    lines.length = 0;
    assert.equal(await main(['data', 'identity-audit', '--apply'], out), 0);
    assert.match(lines.join('\n'), /1 bars deleted, now not_found/);
    assert.equal(Number(raw.prepare("SELECT COUNT(*) AS n FROM bar WHERE symbol = 'PARA'").get().n), 0);
    assert.equal(raw.prepare("SELECT status FROM bar_history WHERE symbol = 'PARA'").get().status, 'not_found');
    raw.close();
  } finally {
    if (keep === undefined) delete process.env.STOCKMAN_DATA_DIR; else process.env.STOCKMAN_DATA_DIR = keep;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a handle may still be open on Windows; it is a temp folder */ }
  }
});

test('identity T9: an identity lookup that throws for one symbol fails closed for it and does not stop the deep-history loop', async () => {
  const map = Object.fromEntries(['A', 'B', 'C'].map(s => [s, { name: `${s} Corp`, bars: series('2026-11-02', '2026-11-16') }]));
  const { app, b } = await make(map);
  const identity = s => { if (s === 'B') throw new Error('database is locked'); return { ...FORMER, current: true }; };
  const r = await b.deepen({ symbols: ['A', 'B', 'C'], from: FROM, target: TARGET, identity });
  assert.equal(r.aborted, null);
  assert.equal(r.ok, 2);
  assert.equal(r.failed, 1);
  assert.deepEqual(r.failures.map(f => [f.symbol, f.code]), [['B', 'IDENTITY']]);
  assert.equal(nBars(app, 'B'), 0, 'an unchecked series is not stored');
  assert.equal(nBars(app, 'A'), 11); assert.equal(nBars(app, 'C'), 11);
  const h = row(app, 'B');
  assert.equal(h.status, 'failed');
  assert.match(h.note, /^IDENTITY: database is locked/);
  await app.stop();
});
