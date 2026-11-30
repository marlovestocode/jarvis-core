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
  if (s.sector) {
    const x = s.sector;
    L.push(`Sector: ${x.name}${x.industry ? ` (${x.industry})` : ''}; its ${x.peers} other index members averaged ${pc(x.ret.d5)} over 5 days, ${pc(x.ret.m1)} over 1 month and ${pc(x.ret.m3)} over 3 months${x.rankM3 ? `; ${s.symbol} ranks ${x.rankM3} of ${x.ofM3} in the sector over 3 months` : ''}.`);
  }
  if (s.fundamentals) L.push(`Fundamentals (SEC, ${s.fundamentals.period}): revenue ${pc(s.fundamentals.growth)} year on year, net margin ${pc(s.fundamentals.margin)}.`);
  const e = s.earnings || {};
  const eb = [];
  if (e.last) eb.push(`last report ${e.last.day}${e.last.eps !== null && e.last.eps !== undefined ? `: EPS ${e.last.eps} against ${e.last.forecast ?? 'n/a'} expected${typeof e.last.surprise === 'number' ? ` (${e.last.surprise >= 0 ? '+' : ''}${e.last.surprise.toFixed(1)}% surprise)` : ''}` : ''}`);
  if (e.beatRate) eb.push(`beat the estimate in ${e.beatRate.beats} of the last ${e.beatRate.of} reports`);
  eb.push(e.next ? `next report ${e.next.day}${e.next.timing && e.next.timing !== 'unknown' ? ` (${e.next.timing})` : ''}` : 'no next report date stored');
  if (e.moves) eb.push(`it moved ${pc(e.moves.avgAbs).replace('+', '')} on average (largest ${pc(e.moves.maxAbs).replace('+', '')}) around its last ${e.moves.n} reports`);
  if (e.implied) eb.push(`options priced a move of about ${pc(e.implied.move).replace('+', '')} by ${e.implied.expiry} (indicative quotes of ${e.implied.day})`);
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
  if (m.regime?.label) L.push(`Regime: ${m.regime.label}${m.regime.vol !== null ? ` (SPY 20-day volatility ${(m.regime.vol * 100).toFixed(0)}% a year${m.regime.volPct !== null ? `, higher than ${Math.round(m.regime.volPct * 100)}% of days since 2019` : ''}${m.regime.impliedVol !== null ? `; options imply ${(m.regime.impliedVol * 100).toFixed(0)}%` : ''})` : ''}.`);
  if (m.spy) L.push(`SPY closed at ${usd(m.spy.close)}: day ${pc(m.spy.ret.d1, 2)}, 5 days ${pc(m.spy.ret.d5)}, 1 month ${pc(m.spy.ret.m1)}, 1 year ${pc(m.spy.ret.y1)}; ${pc(m.spy.offHigh)} from its 52-week high, ${pc(m.spy.vsAvg200)} from its 200-day average.`);
  L.push(`Breadth: ${pc(m.above50, 0).replace('+', '')} of stocks above their 50-day average, ${pc(m.above200, 0).replace('+', '')} above their 200-day; ${m.newHighs} new 52-week high${m.newHighs === 1 ? "" : "s"}, ${m.newLows} new low${m.newLows === 1 ? "" : "s"}.`);
  if (m.sectors?.length) L.push(`Sectors over 1 month: ${m.sectors.map(x => `${x.name} ${pc(x.m1)}`).join(', ')}.`);
  if (m.gainers?.length) L.push(`Best: ${m.gainers.map(x => `${x.symbol} ${pc(x.d1)}`).join(', ')}. Worst: ${m.losers.map(x => `${x.symbol} ${pc(x.d1)}`).join(', ')}.`);
  if (m.earningsSoon) L.push(m.earningsSoon.count ? `Earnings in the next 5 sessions (to ${m.earningsSoon.until}): ${m.earningsSoon.count} companies${m.earningsSoon.symbols.length ? `, including ${m.earningsSoon.symbols.join(', ')}` : ''}.` : `No stored earnings dates in the next 5 sessions (to ${m.earningsSoon.until}).`);
  L.push('Facts from stored daily closes, not advice.');
  return L.join('\n');
}

const bps = x => (typeof x === 'number' && Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(1)} bps` : 'n/a');

// the post-trade breakdown as words (research/attribution.js): market part vs the stock's own part, and what the fills really cost
function describeTrades(t) {
  if (!t) return 'No trade breakdown is available.';
  const c = t.counts || {}, S = t.summary || {};
  const what = t.status === 'open' ? 'open paper positions, marked at the last close' : 'closed paper trades';
  if (!S.all) return `No ${what} to break down yet (${c.open ?? 0} open, ${c.closed ?? 0} closed live paper positions). The first live exits are due from 2026-11-23.`;
  const L = [`Breakdown of ${S.all.n} ${what} (${c.open ?? 0} open, ${c.closed ?? 0} closed in all). Paper money, not advice:`];
  for (const [g, x] of Object.entries(S.byGroup)) {
    const bits = [`${x.n} trade${x.n === 1 ? '' : 's'}: average ${pc(x.meanGross, 2)}, ${pc(x.meanExcess, 2)} against SPY`, `market part ${pc(x.meanMarket, 2)} (beta ${x.meanBeta === null ? 'n/a' : x.meanBeta.toFixed(2)})${x.meanSector === null ? '' : `, sector part ${pc(x.meanSector, 2)}`}, stock's own part ${pc(x.meanOwn, 2)}`];
    if (x.winShare !== null) bits.push(`${Math.round(x.winShare * 100)}% beat SPY`);
    if (x.realizedRoundTripBps !== null) bits.push(`real trading cost ${bps(x.realizedRoundTripBps)} round trip over ${x.roundTrips} trade${x.roundTrips === 1 ? '' : 's'} against ${S.assumedBps} bps assumed`);
    else if (x.meanEntrySlipBps !== null) bits.push(`entry fills ${bps(x.meanEntrySlipBps)} from the official open over ${x.entryFills} fill${x.entryFills === 1 ? '' : 's'}`);
    if (x.meanOvernightBps !== null) bits.push(`overnight move from signal to open ${bps(x.meanOvernightBps)}`);
    L.push(`- ${g}: ${bits.join('; ')}.`);
  }
  if (t.recent?.length) L.push(`Latest: ${t.recent.slice(0, 5).map(r => `${r.symbol} ${pc(r.gross)} (SPY ${pc(r.bench)}, own ${pc(r.own)})`).join(', ')}.`);
  L.push('Market part = beta x SPY from the 252 sessions before entry; sector part = the rest of its sector against SPY; the own part is what is left. Costs are measured on Alpaca paper fills only.');
  return L.join('\n');
}

// the forward-test scoreboard as words (research/scoreboard.js)
function describeScoreboard(b) {
  if (!b) return 'The scoreboard is not available.';
  const L = [b.headline];
  const shown = b.tracks.filter(t => t.verdict !== 'too early').sort((x, y) => (y.lower95 ?? -1) - (x.lower95 ?? -1)).slice(0, 6);
  for (const t of shown) {
    const tr = t.byTrend ? Object.entries(t.byTrend).map(([k, v]) => `${k} ${pc(v.mean, 2)} (${v.windows})`).join(', ') : '';
    L.push(`- ${t.label}: ${pc(t.mean, 2)} per 5 sessions after costs over ${t.windows} windows, 95% range ${pc(t.lower95, 2)} to ${pc(t.upper95, 2)}: ${t.verdict}${tr ? `; by market trend: ${tr}` : ''}.`);
  }
  const early = b.tracks.filter(t => t.verdict === 'too early');
  if (early.length) L.push(`${early.length} track${early.length === 1 ? ' is' : 's are'} too early to judge (fewer than ${b.minWindows} independent windows).`);
  const acct = b.tracks.find(t => t.id === 'account');
  if (acct?.accountPct !== undefined && acct.accountPct !== null) L.push(`Alpaca paper account since ${acct.from}: ${pc(acct.accountPct, 2)} against SPY ${pc(acct.spyPct, 2)}.`);
  if (b.liveStart) {
    const next = b.checkpoints.find(c => !c.reached);
    const done = b.checkpoints.filter(c => c.reached);
    for (const c of done) L.push(`${c.months}-month checkpoint (${c.due}): primary reversal ${pc(c.primaryMean, 2)} over ${c.primaryWindows} windows${c.killMet ? '; the 12-month stop rule is MET, so no edge may be claimed' : ''}.`);
    if (next) L.push(`Live logging started ${b.liveStart}; the next checkpoint is ${next.months} months, on ${next.due}.`);
  }
  if (b.calibration) L.push(b.calibration);
  L.push('Forward results only, not the holdout test, not advice.');
  return L.join('\n');
}

// the portfolio risk view as words (research/risk.js)
function describeRisk(r) {
  if (!r || !r.positions) return `The ${r?.scope ?? 'sandbox'} portfolio has nothing to measure: ${r?.note ?? 'nothing is held'}.`;
  const L = [`${r.scope === 'all' ? 'All Alpaca paper positions' : r.scope === 'router' ? 'The router\'s paper positions' : 'The paper sandbox'} on ${r.day}: ${r.positions} names${r.lots > r.positions ? ` in ${r.lots} positions` : ''}${r.totalValue !== null ? `, worth ${usd(r.totalValue)}` : ' (weights from the plan: share counts unknown)'}.`];
  L.push(`Market risk: beta ${r.beta === null ? 'n/a' : r.beta.toFixed(2)} to SPY; volatility ${r.volatility === null ? 'n/a' : `${(r.volatility * 100).toFixed(0)}% a year`} against SPY's ${r.spyVolatility === null ? 'n/a' : `${(r.spyVolatility * 100).toFixed(0)}%`}.`);
  const c = r.concentration;
  L.push(`Concentration: largest name ${pc(c.top1, 0).replace('+', '')}, largest three ${pc(c.top3, 0).replace('+', '')}, about ${c.effectiveNames === null ? 'n/a' : c.effectiveNames.toFixed(1)} names' worth of spread; average correlation between holdings ${r.avgCorrelation === null ? 'n/a' : r.avgCorrelation.toFixed(2)}${r.topPairs?.length ? ` (most alike: ${r.topPairs.map(p => `${p.a}/${p.b} ${p.corr.toFixed(2)}`).join(', ')})` : ''}.`);
  if (r.holdings?.length) L.push(`Largest: ${r.holdings.slice(0, 5).map(h => `${h.symbol} ${pc(h.weight, 0).replace('+', '')}${h.pnl !== null ? ` (${pc(h.pnl)})` : ''}`).join(', ')}.`);
  const t = r.tilt;
  if (t) L.push(`Tilt: 12-1 month momentum ${pc(t.momentum, 0)} against ${pc(t.indexMedianMomentum, 0)} for the median index stock; volatility ${t.volatility === null ? 'n/a' : `${(t.volatility * 100).toFixed(0)}%`} against ${t.indexMedianVolatility === null ? 'n/a' : `${(t.indexMedianVolatility * 100).toFixed(0)}%`}.`);
  const s = r.stress;
  if (s) L.push(`Replayed over ${s.from} to ${s.to}: worst day ${pc(s.worstDay?.ret)} on ${s.worstDay?.day} (SPY ${pc(s.worstDay?.spy)}), worst 5 sessions ${pc(s.worst5?.ret)} to ${s.worst5?.to} (SPY ${pc(s.worst5?.spy)}); 1 day in 20 lost more than ${pc(-s.var95).replace('+', '')}${s.valueAtVar95 !== null ? ` (about ${usd(s.valueAtVar95)})` : ''}.`);
  if (r.leftOut?.length) L.push(`Left out of the risk numbers for short history: ${r.leftOut.join(', ')}.`);
  if (r.sectors?.length) L.push(`Sectors: ${r.sectors.slice(0, 5).map(x => `${x.name} ${pc(x.weight, 0).replace('+', '')}`).join(', ')}${r.sectors.length > 5 ? `, ${r.sectors.length - 5} more` : ''}.`);
  L.push('History is not a forecast; paper money.');
  return L.join('\n');
}

// held names worth a look (research/watch.js)
function describeWatch(w) {
  if (!w || !w.held) return 'The Alpaca paper account holds nothing, so there is nothing to watch.';
  if (!w.items.length) return `Nothing stands out among the ${w.held} held names on ${w.day}: no report in the next 2 sessions, no move of 5% or more on the day, none 10% or more below its entry.`;
  const names = new Set(w.items.map(x => x.symbol)).size;
  const L = [`Held names worth a look on ${w.day}: ${names} of ${w.held} held name${w.held === 1 ? '' : 's'}, ${w.items.length} flag${w.items.length === 1 ? '' : 's'} (paper money; nothing is sold because of this):`];
  for (const x of w.items) {
    if (x.kind === 'earnings') L.push(`- ${x.symbol} (${x.who}): reports on ${x.day}${x.timing && x.timing !== 'unknown' ? ` (${x.timing})` : ''}.`);
    else if (x.kind === 'big day') L.push(`- ${x.symbol} (${x.who}): moved ${pc(x.move)} on the day.`);
    else L.push(`- ${x.symbol} (${x.who}): ${pc(x.since)} since its entry on ${x.entryDay}.`);
  }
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
  }, {
    name: 'stockman_trades', risk: 'safe', effect: 'read',
    examples: ['how did my paper trades do', 'why did that trade lose', 'what are the real trading costs', 'break down the open positions'],
    hint: 'stockman_trades: breakdown of StockMan\'s live paper trades: how much came from the market (beta x SPY) and how much from the stock itself, and what the Alpaca paper fills really cost against the official open and close. status "open" marks open positions at the last close. Paper money, not advice.',
    description: 'Break down StockMan\'s live paper trades (internal opener, Alpaca router, sandbox): average result against SPY, the market part (beta from the year before entry times SPY) and the stock\'s own part, win share, and the real cost of the Alpaca paper fills compared with the assumed 10 basis points. Closed trades by default; status "open" marks open positions at the last close.',
    params: { type: 'object', properties: { status: { type: 'string', enum: ['closed', 'open'], description: 'closed trades (default) or open positions' } }, additionalProperties: false },
    async run(args) { return ask('trades', { status: args?.status === 'open' ? 'open' : 'closed' }, describeTrades, 'The trade breakdown'); },
  }, {
    name: 'stockman_scoreboard', risk: 'safe', effect: 'read',
    examples: ['is anything working yet', 'stockman scoreboard', 'are the strategies beating the market', 'how are the shadow rules doing'],
    hint: 'stockman_scoreboard: every StockMan track (12 shadow rule variants, research picks, paper opener, router, sandbox, the paper account) against SPY with a 95% range on independent 5-session windows, plus the 3, 6 and 12-month checkpoints. Answers "is anything working". Not advice.',
    description: 'Show the forward-test scoreboard: for each track StockMan runs live (the 12 shadow variants of the reversal and momentum rules, the research agent\'s picks, the internal paper opener, the Alpaca router, the sandbox and the paper account) its mean result against SPY after costs per independent 5-session window, the 95% range, and a verdict (too early, beats SPY, lags SPY, no difference shown), plus the live checkpoints at 3, 6 and 12 months. Forward data only, never the holdout; not advice.',
    params: { type: 'object', properties: {}, additionalProperties: false },
    async run() { return ask('scoreboard', undefined, describeScoreboard, 'The scoreboard'); },
  }, {
    name: 'stockman_risk', risk: 'safe', effect: 'read',
    examples: ['how risky is the sandbox portfolio', 'what is the portfolio beta', 'how concentrated is the paper portfolio', 'worst day for the current holdings'],
    hint: 'stockman_risk: risk of what the paper sandbox holds now: beta, volatility vs SPY, concentration, correlation between holdings, momentum and volatility tilt, and the worst day and week if today\'s holdings had been held over the stored history. scope "router" or "all" for the other Alpaca paper positions. Not advice.',
    description: 'Measure the risk of the current Alpaca paper holdings as one portfolio (the sandbox by default; scope "router" or "all"): value, weights, beta to SPY, annual volatility against SPY, largest names and effective number of names, average and highest correlations between holdings, momentum and volatility tilt against the median index stock, and a replay of today\'s weights over stored history (worst day, worst 5 sessions, the 1-in-20 daily loss). History, not a forecast; paper money.',
    params: { type: 'object', properties: { scope: { type: 'string', enum: ['sandbox', 'router', 'all'], description: 'which paper positions (default sandbox)' } }, additionalProperties: false },
    async run(args) { return ask('risk', { scope: ['router', 'all'].includes(args?.scope) ? args.scope : 'sandbox' }, describeRisk, 'The risk view'); },
  }, {
    name: 'stockman_watch', risk: 'safe', effect: 'read',
    examples: ['anything I should know about my holdings', 'which held stocks report earnings soon', 'did any of my paper positions drop a lot'],
    hint: 'stockman_watch: held paper names worth a look: an earnings report in the next 2 sessions, a move of 5% or more on the last day, or 10% or more below the entry. Never sells anything. Not advice.',
    description: 'List the Alpaca paper holdings (sandbox and router) that deserve a look: a stored earnings report in the next 2 sessions, a move of 5% or more on the last stored day, or a drop of 10% or more since the entry fill. From stored daily data; it places and changes no order.',
    params: { type: 'object', properties: {}, additionalProperties: false },
    async run() { return ask('watch', undefined, describeWatch, 'The watch list'); },
  }];
}

module.exports = { createStockmanTools, describeHealth, describeResearch, describeStock, describeMarket, describeTrades, describeScoreboard, describeRisk, describeWatch };
