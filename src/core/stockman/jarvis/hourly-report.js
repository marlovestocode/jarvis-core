'use strict';
// Hourly report for the phone (Discord webhook, CL-0101). Every hour on the hour jarvis builds ONE short, scannable message from numbers it already has:
// StockMan's dashboard state (engine, data freshness, sandbox plan and orders, paper account, shadow log) and jarvis's own process. Fixed words and numbers only:
// nothing a model, a web page or the broker wrote is sent, and no secret is in it. The first line says at a glance whether anything needs attention.
// Paper money only. A report that cannot read StockMan says so (that is itself a finding) instead of staying silent.
const { nyDate, nyWallToMs } = require('../features/ny-time');
const { dayInfo, isTradingDay, nextTradingDay } = require('../features/calendar-rules');

const MAX = 1900;
const num = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const usd = x => (num(x) === null ? 'n/a' : `USD ${Math.round(x).toLocaleString('en-US')}`);
const pct = (x, d = 2) => { if (num(x) === null) return 'n/a'; const t = x.toFixed(d); return /^-0\.?0*$/.test(t) ? `+${t.slice(1)}%` : `${x >= 0 ? '+' : ''}${t}%`; };
const dur = min => { const m = Math.max(0, Math.round(min)); const h = Math.floor(m / 60), r = m % 60; return h ? `${h}h ${r}m` : `${r}m`; };
const when = t => new Date(t).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const mdDay = d => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : 'n/a');

// → { open, text } where text is "open, closes in 1h 5m" or "closed, opens Fri 8:30 AM" (local time)
function marketLine(t) {
  const day = nyDate(t);
  if (isTradingDay(day)) {
    const i = dayInfo(day), o = nyWallToMs(day, i.open), c = nyWallToMs(day, i.close);
    if (t >= o && t < c) return { open: true, text: `open, closes in ${dur((c - t) / 60000)}` };
    if (t < o) return { open: false, text: `closed, opens ${when(o)} (in ${dur((o - t) / 60000)})` };
  }
  let d = day; for (let k = 0; k < 10; k++) { d = nextTradingDay(d); if (isTradingDay(d)) break; }
  return { open: false, text: `closed, opens ${when(nyWallToMs(d, dayInfo(d).open))}` };
}

// state: the engine's dashboard state (or null when it could not be read); proc: { state, restarts, pid }; extra: { uptimeS, rssMb, alertsOn }
function buildReport({ state = null, proc = null, error = null, uptimeS = null, rssMb = null, cortexTrades = null, now = Date.now() } = {}) {
  const issues = [], lines = [];
  const mk = marketLine(now);
  const procOk = proc?.state === 'running';
  if (!procOk) issues.push(`StockMan engine is ${proc?.state || 'unknown'}${proc?.failReason ? ` (${String(proc.failReason).slice(0, 80)})` : ''}`);
  if (!state && procOk) issues.push(`could not read StockMan${error ? ` (${String(error).slice(0, 80)})` : ''}`);

  const sb = state?.sandbox && !state.sandbox.error ? state.sandbox : null;
  const data = state?.data && !state.data.error ? state.data : null;
  const eng = state?.engine && !state.engine.error ? state.engine : null;
  const router = state?.router && !state.router.error ? state.router : null;

  if (sb?.killed) issues.push(`KILL SWITCH ON: ${String(sb.killed.reason || '').slice(0, 90)}`);
  if (sb?.dataHalt) issues.push(`data halt: only ${sb.dataHalt.fresh} of ${sb.dataHalt.total} stocks had ${mdDay(sb.dataHalt.day)} prices, so no plan`);
  if (sb?.strategyError) issues.push('the strategy file has an error (the last good version is running)');
  // the engine reports the breaker as an object { state, ... } (a bare string is accepted too); only a state that is not 'closed' is a problem
  const breaker = eng && eng.breaker !== null && typeof eng.breaker === 'object' ? eng.breaker.state : eng?.breaker;
  if (typeof breaker === 'string' && breaker && breaker !== 'closed') issues.push(`price feed circuit breaker is ${breaker.slice(0, 12)}`);
  if (data?.coverage && data.coverage.ratio !== null && data.coverage.ratio < 0.9) issues.push(`only ${data.coverage.fresh} of ${data.coverage.of} stocks have fresh prices`);
  if (proc?.restarts > 0) issues.push(`engine restarted ${proc.restarts} time${proc.restarts === 1 ? '' : 's'} since jarvis started`);
  const lp = sb?.lastPlan;
  const nyToday = nyDate(now);
  if (lp && lp.entryDay === nyToday && !lp.dryRun && !lp.executedAt && mk.open) {
    const t = nyWallToMs(nyToday, dayInfo(nyToday).open);
    if ((now - t) / 60000 > 40 && (lp.orders?.length ?? 0) > 0) {
      if (lp.lateExitsAt) { const e = lp.orders.filter(x => x.leg === 'entry').length, n = Number(lp.lateExits?.sent) || 0; issues.push(`the entry window was missed: ${n} planned exit order${n === 1 ? '' : 's'} went out late, none of the ${e} entries`); }
      else issues.push(`none of today's ${lp.orders.length} planned orders went out`);
    }
  }
  if (lp && !lp.dryRun && Array.isArray(lp.orders) && lp.orders.length === 0 && (sb.openPositions?.length ?? 0) === 0 && lp.entryDay >= nyToday) issues.push(`the sandbox holds nothing and planned NO orders for ${mdDay(lp.entryDay)} (${lp.rebalance ? 'nothing to buy' : 'not a rebalance day'})`);
  if (lp?.executed && Number(lp.executed.failed) > 0) issues.push(`${lp.executed.failed} order(s) failed on ${mdDay(lp.entryDay)}`);
  // the daily self-check (selfcheck.js, CL-0146): every failing error check is one issue; warnings only count on its own line below
  const self = state?.selfcheck && !state.selfcheck.error && Array.isArray(state.selfcheck.checks) ? state.selfcheck : null;
  if (self) {
    for (const c of self.checks) if (c.severity === 'error' && c.count > 0) issues.push(`self-check: ${String(c.title).slice(0, 90)} (${c.count}; ${(c.sample || []).slice(0, 2).join(', ')})`);
    if (num(cortexTrades) !== null && num(self.closedLive) !== null && self.closedLive > cortexTrades) issues.push(`cortex is behind the ledger: ${self.closedLive} closed live trades, ${cortexTrades} in the cortex`);
  }

  lines.push(`**${issues.length ? '🔴' : '🟢'} JARVIS hourly · ${when(now)}**`);
  lines.push(issues.length ? `**${issues.length} thing${issues.length === 1 ? ' needs' : 's need'} attention**\n${issues.map(i => `⚠️ ${i}`).join('\n')}` : '**All good.** Nothing needs attention.');

  lines.push('', `**📈 Market** · ${mk.text}`);
  // breadth of the index on the last stored day (research/insight.js, CL-0116): how wide a move is, which SPY alone does not show
  const br = state?.market && !state.market.error ? state.market : null;
  if (br && num(br.up) !== null) {
    const share = x => (num(x) === null ? 'n/a' : `${Math.round(x * 100)}%`);
    const b = [`${br.up} up / ${br.down} down`, `${share(br.above200)} above 200-day`, `${br.newHighs} new high${br.newHighs === 1 ? '' : 's'}, ${br.newLows} new low${br.newLows === 1 ? '' : 's'}`];
    if (br.spy && num(br.spy.offHigh) !== null) b.push(`SPY ${pct(br.spy.offHigh * 100, 1)} from its high`);
    lines.push(`**📊 Breadth** (${mdDay(br.day)}) · ${b.join(' · ')}`);
    if (br.regime?.label) lines.push(`   regime: ${br.regime.label}`);
    if (br.earningsSoon?.count) lines.push(`   earnings next 5 sessions: ${br.earningsSoon.symbols.slice(0, 8).join(', ')}${br.earningsSoon.count > 8 ? ` +${br.earningsSoon.count - 8}` : ''}`);
  }

  if (sb) {
    const eq = sb.lastEquity, p = sb.pnl;
    const acct = [];
    if (eq && num(eq.equity) !== null) acct.push(`${usd(eq.equity)} (${mdDay(eq.day)} close)`);
    if (sb.dayChange && num(sb.dayChange.equityPct) !== null) acct.push(`day ${pct(sb.dayChange.equityPct)} vs SPY ${pct(sb.dayChange.spyPct)}`);
    if (p) acct.push(`${pct(p.equityPct)} vs SPY ${pct(p.spyPct)} since ${mdDay(p.since)}`);
    lines.push(`**💼 Paper account** · ${acct.length ? acct.join(' · ') : 'no history yet'}`);
    // the sandbox book as one portfolio (research/risk.js, CL-0118): one compact line
    const rk = state?.risk && !state.risk.error && state.risk.positions ? state.risk : null;
    if (rk) {
      const r = [`beta ${num(rk.beta) === null ? 'n/a' : rk.beta.toFixed(2)}`];
      if (num(rk.volatility) !== null) r.push(`vol ${Math.round(rk.volatility * 100)}%${num(rk.spyVolatility) !== null ? ` (SPY ${Math.round(rk.spyVolatility * 100)}%)` : ''}`);
      if (num(rk.concentration?.top1) !== null) r.push(`top name ${Math.round(rk.concentration.top1 * 100)}%`);
      if (num(rk.stress?.var95) !== null) r.push(`1-in-20 day ${pct(rk.stress.var95 * 100, 1)}`);
      lines.push(`**🛡️ Risk** · ${r.join(' · ')}`);
    }
    // held names worth a look (research/watch.js, CL-0119)
    const wt = state?.watch && !state.watch.error && Array.isArray(state.watch.items) ? state.watch : null;
    if (wt?.items.length) {
      const f = x => (x.kind === 'earnings' ? `${x.symbol} reports ${mdDay(x.day)}` : x.kind === 'big day' ? `${x.symbol} ${pct(x.move * 100, 1)} day` : `${x.symbol} ${pct(x.since * 100, 1)} from entry`);
      lines.push(`**👀 Held** · ${wt.items.slice(0, 5).map(f).join(' · ')}${wt.items.length > 5 ? ` · +${wt.items.length - 5} more` : ''}`);
    }
    const bits = [];
    if (sb.killed) bits.push('KILLED');
    else if (sb.dryRun) bits.push('dry run, nothing is sent');
    else bits.push('live paper orders');
    bits.push(`${sb.openPositions?.length ?? 0} open position${(sb.openPositions?.length ?? 0) === 1 ? '' : 's'}`);
    lines.push(`**🤖 Sandbox** · ${bits.join(' · ')}`);
    if (lp) {
      const planned = Array.isArray(lp.orders) ? lp.orders.length : (lp.targets?.length ?? 0);
      let s = `plan for ${mdDay(lp.entryDay)}: ${planned} order${planned === 1 ? '' : 's'}${planned === 0 && !lp.rebalance ? ' (not a rebalance day)' : ''}`;
      if (lp.executedAt) s += ` · sent ${Number(lp.executed?.sent) || 0}, failed ${Number(lp.executed?.failed) || 0}`;
      else if (lp.lateExitsAt) s += ` · entries missed, ${Number(lp.lateExits?.sent) || 0} exit${Number(lp.lateExits?.sent) === 1 ? '' : 's'} sent late`;
      else if (lp.dryRun) s += ' · dry run';
      else s += lp.entryDay > nyToday || (lp.entryDay === nyToday && !mk.open && now < nyWallToMs(nyToday, dayInfo(nyToday).open)) ? ' · waiting for the open' : ' · not sent';
      if (Array.isArray(lp.refused) && lp.refused.length) s += ` · ${lp.refused.length} refused`;
      lines.push(`   ${s}`);
      if (lp.regime && lp.regime.reason) lines.push(`   regime: ${String(lp.regime.reason).slice(0, 60)}`);
    } else lines.push('   no plan yet (built after the close)');
    if (sb.openPositions?.length) lines.push(`   holding: ${sb.openPositions.slice(0, 12).map(x => x.symbol).join(', ')}${sb.openPositions.length > 12 ? ` +${sb.openPositions.length - 12}` : ''}`);
  } else if (procOk) lines.push('**🤖 Sandbox** · off or not readable');

  if (data) {
    const c = data.coverage;
    lines.push(`**🗂 Data** · prices through ${mdDay(c?.newestDay)}${c ? ` · ${c.fresh}/${c.of} stocks fresh` : ''}${num(data.dataAgeMs) !== null ? ` · ${dur(data.dataAgeMs / 60000)} old` : ''}`);
  }
  if (self) {
    const n = self.failing || 0, m = self.warnings || 0;
    lines.push(`**🩺 Self-check** · ${n || m ? `${n} error${n === 1 ? '' : 's'}, ${m} warning${m === 1 ? '' : 's'}` : 'all clear'}`);
  }
  if (router && router.positions) {
    const o = router.positions.open || 0, cl = router.positions.closed || 0;
    lines.push(`**🔁 Opener router** · ${o} open, ${cl} closed${router.last ? ` · last step ${router.last.status}` : ''}`);
  }
  if (state?.shadow) {
    const r = state.shadow.reversal, m = state.shadow.momentum;
    const f = x => (x && !x.error && num(x.days) !== null ? `${x.days} days, ${num(x.outcomesOk) ?? 0} results` : null);
    const bits = [['reversal', f(r)], ['momentum', f(m)]].filter(x => x[1]).map(x => `${x[0]} ${x[1]}`);
    if (bits.length) lines.push(`**🧪 Shadow log** · ${bits.join(' · ')} (research only)`);
  }
  // the forward-test scoreboard (research/scoreboard.js, CL-0118): how many tracks are measured and whether any beats SPY
  {
    const sc = state?.scoreboard && !state.scoreboard.error && Array.isArray(state.scoreboard.tracks) ? state.scoreboard : null;
    if (sc) {
      const measured = sc.tracks.filter(t => t.verdict !== 'too early').length;
      const next = (sc.checkpoints || []).find(c => !c.reached);
      const txt = !measured ? `too early (needs ${sc.minWindows} independent weeks)` : sc.beating.length ? `${sc.beating.length} of ${measured} beat SPY (lower bound > 0): ${sc.beating.slice(0, 3).join(', ')}` : `0 of ${measured} beat SPY`;
      lines.push(`**🏁 Scoreboard** · ${txt}${next ? ` · ${next.months}-month check ${mdDay(next.due)}` : ''}`);
    }
  }
  const rs = state?.research && !state.research.error ? state.research : null;
  if (rs?.latest?.picks?.length) {
    const top = rs.latest.picks.slice(0, 3).map(p => p.symbol).join(', '), s = rs.summary || {};
    lines.push(`**🔬 Research** · top picks from ${mdDay(rs.latest.day)}: ${top}${s.evaluated ? ` · forward test ${s.evaluated} report${s.evaluated === 1 ? '' : 's'}, ${pct((s.meanExcess ?? NaN) * 100)} vs SPY` : ' · forward test starting'} (no orders, not advice)`);
  }
  lines.push(`**⚙️ Jarvis** · engine ${procOk ? 'running' : proc?.state || 'unknown'}${uptimeS !== null ? ` · up ${dur(uptimeS / 60)}` : ''}${rssMb !== null ? ` · ${Math.round(rssMb)} MB` : ''}`);
  lines.push('', '_Paper money only. Not evidence of an edge._');

  let text = lines.join('\n');
  if (text.length > MAX) text = text.slice(0, MAX - 1) + '…';
  return { text, issues };
}

// Every hour on the hour (local). send(text) → Promise<{ ok }>. getInfo() → { state, proc, ... } (may reject: the report then says it could not read StockMan).
function createHourlyReporter({ getInfo, send, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = () => {}, offsetMs = 5000 } = {}) {
  if (typeof getInfo !== 'function' || typeof send !== 'function') throw new TypeError('hourly reporter needs getInfo and send');
  let handle = null, stopped = true, lastHour = null;
  const nextDelay = () => { const t = now(), d = new Date(t); d.setMinutes(0, 0, 0); d.setHours(d.getHours() + 1); return Math.max(1000, d.getTime() - t + offsetMs); };

  async function runOnce() {
    const t = now(), hourKey = Math.floor(t / 3600000);
    if (hourKey === lastHour) return { skipped: 'already sent this hour' };
    lastHour = hourKey;
    let info = {}, error = null;
    try { info = (await getInfo()) || {}; } catch (err) { error = err?.message || String(err); }
    const { text, issues } = buildReport({ ...info, error: error || info.error, now: t });
    const r = await send(text);
    if (!r?.ok) log(`hourly report not sent (${r?.reason || 'unknown'})`);
    return { sent: Boolean(r?.ok), issues: issues.length, text };
  }
  const arm = () => { handle = setTimer(async () => { try { await runOnce(); } catch (err) { log(`hourly report failed: ${err?.message || err}`); } if (!stopped) arm(); }, nextDelay()); handle?.unref?.(); };
  return { runOnce, start() { if (!stopped) return; stopped = false; arm(); }, stop() { stopped = true; if (handle != null) clearTimer(handle); handle = null; }, nextDelay };
}

module.exports = { buildReport, createHourlyReporter, marketLine };
