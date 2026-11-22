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

const usd = x => (typeof x === 'number' && Number.isFinite(x) ? `USD ${x.toFixed(2)}` : 'n/a');
const big = x => (typeof x === 'number' && Number.isFinite(x) ? (x >= 1e9 ? `USD ${(x / 1e9).toFixed(1)} billion` : `USD ${(x / 1e6).toFixed(0)} million`) : 'n/a');

// one stock as words (research/insight.js): stored daily closes, the earnings calendar, the cost sampler, the shadow log and the sandbox; facts, not advice
function describeStock(s) {
  if (!s || !s.found) return `StockMan has no data for ${s?.symbol || 'that symbol'}${s?.reason ? `: ${s.reason}` : ''}.`;
  const r = s.ret || {}, b = s.spy;
  const vs = (k, label) => `${label} ${pc(r[k])}${b ? ` (SPY ${pc(b[k])})` : ''}`;
  const L = [`${s.symbol}${s.indexes?.length ? ` (${s.indexes.join(', ')})` : ''}: closed at ${usd(s.close)} on ${s.day}.`,
    `Returns: ${[vs('d1', 'day'), vs('d5', '5 days'), vs('m1', '1 month'), vs('m3', '3 months'), vs('m6', '6 months'), vs('y1', '1 year')].join(', ')}.`,
    `Trend: ${pc(s.vsAvg50)} from its 50-day average and ${s.vsAvg200 === null ? 'too little history for the 200-day average' : `${pc(s.vsAvg200)} from its 200-day average`}; 52-week range ${usd(s.lo52)} to ${usd(s.hi52)}, ${pc(s.offHigh)} from the high.`,
    `Risk and trading: volatility ${s.vol20 === null ? 'n/a' : `${(s.vol20 * 100).toFixed(0)}% a year`} (last 20 sessions), about ${big(s.dollarVol20)} traded a day${s.spreadBps === null ? '' : `, typical bid-ask spread ${s.spreadBps.toFixed(1)} basis points`}.`];
  const e = s.earnings || {};
  const eb = [];
  if (e.last) eb.push(`last report ${e.last.day}${e.last.eps !== null && e.last.eps !== undefined ? `: EPS ${e.last.eps} against ${e.last.forecast ?? 'n/a'} expected${typeof e.last.surprise === 'number' ? ` (${e.last.surprise >= 0 ? '+' : ''}${e.last.surprise.toFixed(1)}% surprise)` : ''}` : ''}`);
  if (e.beatRate) eb.push(`beat the estimate in ${e.beatRate.beats} of the last ${e.beatRate.of} reports`);
  eb.push(e.next ? `next report ${e.next.day}${e.next.timing && e.next.timing !== 'unknown' ? ` (${e.next.timing})` : ''}` : 'no next report date stored');
  L.push(`Earnings: ${eb.join('; ')}.`);
  const sh = (s.shadow || []).filter(x => x.eligible && x.rank !== null).map(x => `${x.build.startsWith('rev') ? 'reversal' : x.build.startsWith('mom') ? 'momentum' : x.build} rank ${x.rank} of ${x.of ?? '?'}${x.inBasket ? ' (in its basket)' : ''}`);
  if (sh.length) L.push(`Shadow rules on ${s.shadow[0].day} (research only): ${sh.join(', ')}.`);
  if (s.research) L.push(s.research.pick ? `Research agent: number ${s.research.pick.rank} of ${s.research.pick.of} on ${s.research.day} (revenue ${pc(s.research.pick.growth)} year on year, net margin ${pc(s.research.pick.margin)}).` : `Research agent: not in the top picks of ${s.research.day}.`);
  L.push(s.held ? `The paper sandbox holds it since ${s.held.entryDay}, entry about ${usd(s.held.entry)}, ${pc(s.held.pnl)} since then (paper money).` : 'The paper sandbox does not hold it.');
  L.push('Facts from stored data, not advice.');
  return L.join('\n');
}

// the whole index on the last stored day as words: breadth, leaders and laggards, SPY, earnings in the coming week
function describeMarket(m) {
  if (!m) return 'StockMan has no stored prices yet, so there is no market picture.';
  const L = [`Market on ${m.day} (${m.counted} of ${m.members} S&P 500 and Nasdaq 100 stocks): ${m.up} up, ${m.down} down, ${m.flat} flat; the average stock ${pc(m.avgRet, 2)}.`];
  if (m.spy) L.push(`SPY closed at ${usd(m.spy.close)}: day ${pc(m.spy.ret.d1, 2)}, 5 days ${pc(m.spy.ret.d5)}, 1 month ${pc(m.spy.ret.m1)}, 1 year ${pc(m.spy.ret.y1)}; ${pc(m.spy.offHigh)} from its 52-week high, ${pc(m.spy.vsAvg200)} from its 200-day average.`);
  L.push(`Breadth: ${pc(m.above50, 0).replace('+', '')} of stocks above their 50-day average, ${pc(m.above200, 0).replace('+', '')} above their 200-day; ${m.newHighs} new 52-week high${m.newHighs === 1 ? "" : "s"}, ${m.newLows} new low${m.newLows === 1 ? "" : "s"}.`);
  if (m.gainers?.length) L.push(`Best: ${m.gainers.map(x => `${x.symbol} ${pc(x.d1)}`).join(', ')}. Worst: ${m.losers.map(x => `${x.symbol} ${pc(x.d1)}`).join(', ')}.`);
  if (m.earningsSoon) L.push(m.earningsSoon.count ? `Earnings in the next 5 sessions (to ${m.earningsSoon.until}): ${m.earningsSoon.count} companies${m.earningsSoon.symbols.length ? `, including ${m.earningsSoon.symbols.join(', ')}` : ''}.` : `No stored earnings dates in the next 5 sessions (to ${m.earningsSoon.until}).`);
  L.push('Facts from stored daily closes, not advice.');
  return L.join('\n');
}

function createStockmanTools({ stockman }) {
  const ask = async (op, args, describe, what) => {
    if (typeof stockman.request !== 'function') return `${what} is not available: the StockMan engine is not running as its own process.`;
    try { return describe(await stockman.request(op, args)); } catch (err) { return `${what} could not be read: ${String(err.message).slice(0, 120)}.`; }
  };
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
  }, {
    name: 'stockman_stock', risk: 'safe', effect: 'read',
    examples: ['how is NVDA doing', 'tell me about apple stock', 'when does MSFT report earnings', 'is TSLA above its 200 day average'],
    hint: 'stockman_stock: facts about one S&P 500 or Nasdaq 100 stock from StockMan\'s own data: returns vs SPY, trend, 52-week range, volatility, earnings, shadow and research ranks, whether the paper sandbox holds it. Pass the ticker symbol. Not advice.',
    description: 'Look up one stock by ticker symbol (for example AAPL) in StockMan\'s stored data: last close, returns over a day to a year against SPY, distance from the 50- and 200-day averages, 52-week range, volatility, trading volume and spread, last and next earnings with surprise history, how the shadow rules and the research agent rank it, and whether the paper sandbox holds it. Facts from stored daily data, not live quotes and not advice.',
    params: { type: 'object', properties: { symbol: { type: 'string', description: 'ticker symbol, for example AAPL or BRK.B' } }, required: ['symbol'], additionalProperties: false },
    async run(args) { return ask('stock', { symbol: String(args?.symbol || '') }, describeStock, 'Stock data'); },
  }, {
    name: 'stockman_market', risk: 'safe', effect: 'read',
    examples: ['how did the market do today', 'market breadth', 'biggest movers today', 'which companies report earnings this week'],
    hint: 'stockman_market: the whole S&P 500 and Nasdaq 100 on the last stored day: how many stocks rose or fell, share above the 50- and 200-day averages, new highs and lows, best and worst movers, SPY trend, earnings in the next 5 sessions. Not advice.',
    description: 'Summarize the market on the last stored trading day from StockMan\'s own data: advancers and decliners, the share of stocks above their 50- and 200-day averages, new 52-week highs and lows, the five best and worst stocks, SPY returns and distance from its high, and the companies reporting earnings in the next 5 sessions. Facts, not advice.',
    params: { type: 'object', properties: {}, additionalProperties: false },
    async run() { return ask('market', undefined, describeMarket, 'The market summary'); },
  }];
}

module.exports = { createStockmanTools, describeHealth, describeResearch, describeStock, describeMarket };
