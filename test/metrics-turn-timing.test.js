// Turn timing in metrics (perf audit #2, 2026-12-08): which way the turn came in (phone, Discord, household), the time to the first
// reply token, and each pipeline stage's ms are stored as numbers and names only. Every text here is SYNTHETIC.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBus } = require('../src/core/bus');
const { createMetrics } = require('../src/core/metrics/collector');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { createFakeProvider } = require('./helpers/fake-provider');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jc-turn-timing-'));
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0);
const stored = dir => fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8').trim().split('\n').map(l => JSON.parse(l));

test('collector: a turn keeps via, first-token ms and stage ms; skipped stages and stage reasons are not stored', () => {
  const dir = tmp(), bus = createBus();
  const m = createMetrics({ dir, bus, now: () => T0, lag: false });
  bus.emit('turn', { source: 'text', via: 'phone', tier: 'deep', ms: 4000, firstTextMs: 3100, promptTokens: 10, completionTokens: 5, toolRounds: 0,
    stages: [{ name: 'perceive', status: 'ok', ms: 3 }, { name: 'status', status: 'ok', ms: 41 }, { name: 'recall', status: 'degraded', ms: 1500, reason: 'purple zebra' }, { name: 'intent', status: 'skipped', ms: 0 }] });
  bus.emit('turn', { source: 'voice', tier: 'fast', ms: 900 });
  m.flush();
  const turns = stored(dir).filter(e => e.k === 'turn');
  assert.equal(turns.length, 2);
  assert.equal(turns[0].via, 'phone');
  assert.equal(turns[0].firstTextMs, 3100);
  assert.deepEqual(turns[0].st, { perceive: 3, status: 41, recall: 1500 });
  assert.deepEqual(turns[0].deg, ['recall']);
  assert.ok(!JSON.stringify(turns).includes('zebra'), 'a stage reason is never stored');
  assert.equal(turns[1].via, undefined, 'a local turn has no via');
  assert.equal(turns[1].st, undefined);
  m.close();
});

function setup() {
  const dir = tmp(), bus = createBus(), turns = [];
  bus.on('turn', e => turns.push(e));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider);
  const fp = createFakeProvider([{ type: 'token', text: 'The tower is tall.' }, { type: 'done' }]);
  providers.add(fp);
  const her = createSessionStore(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-turn-timing-her-')));
  const orc = createOrchestrator({ bus, sessions, providers, tools: createToolRunner([]), getConfig: () => ({ ...DEFAULTS, provider: fp.id }), sessionsFor: p => (p === 'p1' ? her : null) });
  const s = sessions.create(); sessions.save(s);
  return { orc, s, turns };
}

for (const [opts, via] of [[{ speaker: 'remote', channel: 'phone' }, 'phone'], [{ speaker: 'remote' }, 'discord'], [{ speaker: 'household', person: 'p1' }, 'household'], [{}, null]]) {
  test(`orchestrator: the turn event says via ${via} and when the first reply token came`, async () => {
    const t = setup();
    await t.orc.send(opts.person ? null : t.s.id, 'how tall is the tower', { source: 'text', ...opts });
    assert.equal(t.turns.length, 1);
    assert.equal(t.turns[0].via, via);
    assert.equal(t.turns[0].source, 'text', 'source is unchanged');
    assert.ok(Number.isFinite(t.turns[0].firstTextMs) && t.turns[0].firstTextMs >= 0 && t.turns[0].firstTextMs <= t.turns[0].ms);
  });
}

test('scripts/turn-timing: per door and per stage percentiles, and it writes nothing', () => {
  const report = require('../scripts/turn-timing');
  const dir = tmp();
  const m = createMetrics({ dir, now: () => T0, lag: false });
  for (let i = 1; i <= 20; i++) m.add({ k: 'turn', via: i % 2 ? 'phone' : undefined, ms: i * 100, firstTextMs: i * 50, st: { recall: i, status: 2 }, ...(i === 3 && { deg: ['recall'] }) });
  m.add({ k: 'turn', ms: 5 });   // an old turn: no door, no stages
  m.flush(); m.close();
  const before = fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
  const out = [];
  const t = report.main({ argv: ['--metrics', dir, '--days', '2'], now: T0 + 1000, log: l => out.push(l) });
  assert.deepEqual(t.doors.phone.ms, { n: 10, p50: 900, p95: 1900, p99: 1900 });
  assert.equal(t.doors.pc.ms.n, 11);
  assert.equal(t.doors.pc.first.n, 10);
  assert.equal(t.stages.recall.n, 20);
  assert.equal(t.stages.recall.degraded, 1);
  assert.deepEqual(Object.keys(t.stages), ['recall', 'status'], 'slowest p95 first');
  assert.match(out.join('\n'), /phone turn/);
  assert.equal(fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join(''), before);
  assert.throws(() => report.parseArgs(['--days', '0']), /whole number/);
});
