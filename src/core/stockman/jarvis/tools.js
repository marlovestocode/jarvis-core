// The framework's own jarvis tools: read-only health. Feature tools are added by features (see app.use in ../app.js).
// Tool contract (src/core/tools/registry.js): { name, description, params (JSON Schema), run(args, ctx) → string, risk?, effect?, hint?, examples?, untrusted? }
// Not marked untrusted: the text is built from StockMan's own state, no web text in it (vault D11).
const ago = ms => (ms < 60000 ? `${Math.max(0, Math.round(ms / 1000))} s` : ms < 3600000 ? `${Math.round(ms / 60000)} min` : `${Math.round(ms / 3600000)} h`);

function describeHealth(h, now = Date.now()) {
  if (!h.started) {
    const p = h.process;   // only present when the engine runs as its own process (process.js)
    return p && p.state !== 'stopped' ? `StockMan engine is ${p.state}${p.failReason ? ` (${p.failReason})` : ''}.` : 'StockMan is not started.';
  }
  const parts = [`StockMan framework: database ${h.db.ok ? `ok (schema v${h.db.version})` : 'NOT ok'}`];
  if (h.process?.restarts > 0) parts.push(`engine restarted ${h.process.restarts} time${h.process.restarts === 1 ? '' : 's'}`);
  const s = h.stocks;
  parts.push(`stock data from ${s.provider}, circuit ${s.breaker.state}`);
  parts.push(`${s.calls} call${s.calls === 1 ? '' : 's'}, ${s.failures} failed${s.lastOkAt ? `, last success ${ago(now - s.lastOkAt)} ago` : ', none succeeded yet'}`);
  if (s.lastError) parts.push(`last error: ${s.lastError.message}`);
  if (h.features.length) parts.push(`features: ${h.features.join(', ')}`);
  // a feature's own one-line summary (e.g. the data layer's data_quality): shown as written, never invented here
  for (const s of Object.values(h.dataQuality || {})) if (typeof s?.summary === 'string' && s.summary) parts.push(s.summary.replace(/[.\s]+$/, ''));
  return parts.join('; ') + '.';
}

const pc = (x, d = 1) => (typeof x === 'number' && Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%` : 'n/a');
// the nightly research report as words: numbers from the engine's own file only (no headline text is ever kept), labeled research, not advice
function describeResearch(f) {
  const L = f && f.latest;
  if (!L || !Array.isArray(L.picks) || !L.picks.length) return 'The research agent has no report yet. It runs after the close once the prices of the day are stored.';
  const lines = [`Research candidates for ${L.day} (SEC revenue ${L.period}, ${L.counts?.eligible ?? '?'} eligible of ${L.counts?.members ?? '?'} stocks). Research only, no orders placed, not advice and not evidence of an edge:`];
  for (const p of L.picks) lines.push(`${p.rank}. ${p.symbol}: revenue ${pc(p.growth)} year on year, net margin ${pc(p.margin)}, 12-1 month momentum ${pc(p.mom)}, ${p.news3d ?? 'n/a'} headlines in 3 days${p.earnings ? ', earnings due within the next 5 sessions' : ''}`);
  const ev = Object.values(f.evals || {});
  if (ev.length) { const m = ev.reduce((s, e) => s + e.excess, 0) / ev.length; lines.push(`Forward test so far: ${ev.length} report${ev.length === 1 ? '' : 's'} measured, mean ${pc(m, 2)} against SPY over 5 sessions, before costs.`); }
  else lines.push('Forward test: no report is five sessions old yet, so there is no result.');
  return lines.join('\n');
}

function createStockmanTools({ stockman }) {
  return [{
    name: 'stockman_status', risk: 'safe', effect: 'read',
    examples: ['is stockman working', 'stockman status'],
    hint: 'stockman_status: health of the StockMan backend (database, stock data provider). Plumbing only: it has no prices or advice.',
    description: 'Report whether the StockMan backend framework is running: database state, stock data provider, circuit breaker and recent errors.',
    params: { type: 'object', properties: {}, additionalProperties: false },
    async run() { return describeHealth(stockman.health()); },
  }, {
    name: 'stockman_research', risk: 'safe', effect: 'read',
    examples: ['what are the research picks', 'any good stocks from the research agent', 'stockman research'],
    hint: 'stockman_research: the latest research candidates (SEC revenue growth, momentum, margin, low volatility) and how earlier picks fared against SPY. Research only: no orders, not advice.',
    description: 'Read the latest report of the research agent: the top candidate stocks with revenue growth, net margin, momentum and recent headline count, plus the forward test of earlier picks against SPY. Analysis for the owner, never a guarantee; it places no orders.',
    params: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      if (typeof stockman.request !== 'function') return 'The research agent is not available: the StockMan engine is not running as its own process.';
      try { return describeResearch(await stockman.request('research')); } catch (err) { return `The research agent could not be read: ${String(err.message).slice(0, 120)}.`; }
    },
  }];
}

module.exports = { createStockmanTools, describeHealth, describeResearch };
