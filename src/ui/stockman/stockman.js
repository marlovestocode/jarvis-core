// StockMan page: asks /ai/stockman/state every few seconds and draws it in six sections (overview, portfolio, market, performance, costs, system).
// All text goes in as plain text nodes and every number is formatted here; a missing part shows a dash or its own note, never a guess.
// Charts are hand-drawn SVG (the page's content security policy allows no outside script); bar lengths are set through the CSSOM.
// Read-only: nothing on this page can place an order.
(function () {
  'use strict';
  const POLL_MS = 5000;
  const $ = id => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, props, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) { if (v == null) continue; if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); }
    for (const kid of kids) if (kid != null && kid !== false) e.append(kid);
    return e;
  };
  const svg = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) if (v != null) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };
  const clear = n => { while (n.firstChild) n.removeChild(n.firstChild); return n; };
  const ok = x => (x && typeof x === 'object' && !x.error ? x : null);

  // ---------- formatting ----------
  const num = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const DASH = '—';
  const pct = (x, d = 1, signed = false) => (num(x) === null ? DASH : `${signed && x > 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);   // x is a fraction
  const pctP = (x, d = 2, signed = true) => (num(x) === null ? DASH : `${signed && x > 0 ? '+' : ''}${x.toFixed(d)}%`);            // x is already in percent
  const fix = (x, d = 1) => (num(x) === null ? DASH : x.toFixed(d));
  const usdF = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const usdF2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const usd = (x, cents = false) => (num(x) === null ? DASH : (cents ? usdF2 : usdF).format(x));
  const bps = (x, d = 1) => (num(x) === null ? DASH : `${x.toFixed(d)} bps`);
  const clock = ms => (num(ms) === null ? DASH : new Date(ms).toLocaleTimeString([], { hour12: false }));
  const ago = ms => { if (num(ms) === null) return DASH; const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172800 ? `${(s / 3600).toFixed(1)} h` : `${Math.round(s / 86400)} d`; };
  const tone = x => (num(x) === null ? 'mut' : x > 0 ? 'pos' : x < 0 ? 'neg' : '');
  const cap = s => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : DASH);
  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

  // ---------- tooltip ----------
  const tip = $('tip');
  function place(e) {
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + w > window.innerWidth - 8) x = e.clientX - w - 14;
    if (y + h > window.innerHeight - 8) y = e.clientY - h - 14;
    tip.style.left = `${Math.max(4, x)}px`; tip.style.top = `${Math.max(4, y)}px`;
  }
  function showTip(e, title, lines) {
    clear(tip);
    if (title) tip.append(el('div', { class: 't', text: title }));
    for (const [k, v, sw] of lines) tip.append(el('div', { class: 'ln' }, el('span', {}, sw ? el('i', { class: `sw ${sw}` }) : null, k), el('span', { text: v })));
    tip.hidden = false; place(e);
  }
  const hideTip = () => { tip.hidden = true; };
  function hover(node, fn) {
    node.addEventListener('mousemove', e => { const r = fn(e); if (r) showTip(e, r[0], r[1]); else hideTip(); });
    node.addEventListener('mouseleave', hideTip);
  }

  // ---------- small building blocks ----------
  function kpi({ l, v, vTone = '', d = null, dTone = '', s = '', spark: sp = null, cls = '' }) {
    return el('div', { class: `hud-panel kpi ${cls}` },
      el('div', { class: 'l', text: l }), el('div', { class: `v ${vTone}`, text: v }),
      sp ? el('div', { class: 'sp' }, sp) : d != null ? el('div', { class: `d ${dTone}`, text: d }) : null,
      el('div', { class: 's', text: s }));
  }
  // zero: true draws a zero line and keeps 0 in range (returns); false scales to the values alone (a level such as equity), first value as the baseline
  function spark(ys, { w = 120, h = 24, zero = true } = {}) {
    const s = svg('svg', { class: 'spark', viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    const v = ys.filter(y => num(y) !== null);
    if (v.length < 2) return s;
    const base = zero ? 0 : v[0], lo = Math.min(...v, base), hi = Math.max(...v, base), span = hi - lo || 1;
    const Y = y => 2 + (1 - (y - lo) / span) * (h - 4);
    s.append(svg('line', { class: 'zero', x1: 0, y1: Y(base), x2: w, y2: Y(base), 'vector-effect': 'non-scaling-stroke' }));
    s.append(svg('polyline', { class: 'line', 'vector-effect': 'non-scaling-stroke', points: v.map((y, i) => `${((i / (v.length - 1)) * w).toFixed(1)},${Y(y).toFixed(1)}`).join(' ') }));
    return s;
  }
  // a bar track: plain (0..max) or diverging around a centre line; width set through the CSSOM
  function track(v, max, { diverging = false, fillTone = null, mark = null } = {}) {
    const t = el('div', { class: `track${diverging ? ' div' : ''}` });
    if (num(v) !== null && max > 0) {
      const f = el('span', { class: `fill ${fillTone || (diverging && v < 0 ? 'neg' : '')}` });
      if (diverging) { const w = Math.min(50, (Math.abs(v) / max) * 50); f.style.width = `${w}%`; f.style.left = v < 0 ? `${50 - w}%` : '50%'; } else f.style.width = `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
      t.append(f);
    }
    if (num(mark) !== null && max > 0) { const m = el('span', { class: 'mark' }); m.style.left = `${Math.max(0, Math.min(100, (mark / max) * 100))}%`; t.append(m); }
    return t;
  }
  function barList(host, rows, { diverging = false, fmt = x => pct(x), max = null, empty = 'nothing yet', fillTone = null } = {}) {
    clear(host);
    if (!rows.length) { host.append(el('div', { class: 'empty-note', text: empty })); return; }
    const m = max ?? Math.max(...rows.map(r => Math.abs(num(r.v) ?? 0)), 1e-12);
    for (const r of rows) {
      const row = el('div', { class: 'bar' }, el('div', { class: 'k', title: r.k }, r.k, r.sub ? el('small', { text: r.sub }) : null), track(r.v, m, { diverging, fillTone: r.fillTone || fillTone }), el('div', { class: `val ${diverging ? tone(r.v) : ''}`, text: fmt(r.v) }));
      if (r.tip) hover(row, () => r.tip);
      host.append(row);
    }
  }
  function barCell(v, max, { diverging = false, fmt = x => pct(x), fillTone = null } = {}) {
    return el('td', { class: 'bar-col' }, el('div', { class: 'bar' }, track(v, max, { diverging, fillTone }), el('div', { class: `val ${diverging ? tone(v) : ''}`, text: fmt(v) })));
  }
  function meter(k, v, valText, { max = 1, mark = null, note = '', fillTone = null } = {}) {
    return el('div', { class: 'meter' }, el('span', { class: 'k', text: k }), el('span', { class: 'val', text: valText }), track(v, max, { fillTone, mark }), note ? el('span', { class: 'note', text: note }) : null);
  }
  const stat = (l, v, s = '', vTone = '') => el('div', { class: 'stat' }, el('span', { class: 'l', text: l }), el('span', { class: `v ${vTone}`, text: v }), s ? el('span', { class: 's', text: s }) : null);
  function kv(host, pairs) {
    clear(host);
    for (const [k, v, cls] of pairs) if (v != null) host.append(el('dt', { text: k }), el('dd', { class: cls || '', text: v }));
    if (!host.firstChild) host.append(el('dt', { text: 'status' }), el('dd', { text: 'nothing reported yet' }));
  }
  function rows(tbody, list, cells, empty = 'nothing yet') {
    clear(tbody);
    if (!list.length) { tbody.append(el('tr', {}, el('td', { colspan: 12, class: 'no', text: empty }))); return; }
    for (const r of list) { const tr = el('tr'); for (const c of cells(r)) tr.append(c); tbody.append(tr); }
  }
  const td = (text, cls) => el('td', { class: cls || '', text });
  const legend = (host, items) => { clear(host); for (const [label, sw] of items) host.append(el('span', {}, el('i', { class: `sw ${sw}` }), label)); };

  // ---------- charts ----------
  function niceTicks(lo, hi, n = 4) {
    const span = hi - lo || Math.abs(hi) || 1, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= n) || mag * 10;
    const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toFixed(10)));
    return out;
  }
  // line chart on one y-axis: series = [{ name, cls, sw, ys }], xs labelled by xLabel; a crosshair tooltip shows every series at the hovered point
  function lineChart(host, { series, xs, xLabel, yFmt, ref = null, refLabel = '', zero = false, empty = 'no data yet', endLabels = true }) {
    clear(host);
    const W = Math.max(280, host.clientWidth || 600), H = host.classList.contains('tall') ? 260 : 200;
    const L = 52, R = endLabels ? 104 : 14, T = 12, B = 24;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': series.map(x => x.name).join(' and ') });
    const all = series.flatMap(x => x.ys).filter(y => num(y) !== null);
    if (!xs.length || !all.length) { s.append(svg('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'empty' }, empty)); host.append(s); return; }
    let lo = Math.min(...all, ref ?? Infinity, zero ? 0 : Infinity), hi = Math.max(...all, ref ?? -Infinity, zero ? 0 : -Infinity);
    const padY = (hi - lo || Math.abs(hi) || 1) * 0.1; lo -= padY; hi += padY;
    const tk = niceTicks(lo, hi, 4); lo = Math.min(lo, tk[0]); hi = Math.max(hi, tk.at(-1));
    const n = xs.length, X = i => (n === 1 ? L + (W - L - R) / 2 : L + (i / (n - 1)) * (W - L - R)), Y = y => T + (1 - (y - lo) / (hi - lo)) * (H - T - B);
    for (const t of tk) { s.append(svg('line', { class: 'grid', x1: L, y1: Y(t), x2: W - R, y2: Y(t) }), svg('text', { x: L - 6, y: Y(t) + 3, 'text-anchor': 'end' }, yFmt(t))); }
    if (zero && lo < 0 && hi > 0) s.append(svg('line', { class: 'zero', x1: L, y1: Y(0), x2: W - R, y2: Y(0) }));
    s.append(svg('line', { class: 'axis', x1: L, y1: H - B, x2: W - R, y2: H - B }));
    if (ref !== null) { s.append(svg('line', { class: 'ref', x1: L, y1: Y(ref), x2: W - R, y2: Y(ref) }), svg('text', { x: W - R - 4, y: Y(ref) - 5, 'text-anchor': 'end' }, refLabel)); }
    const xIdx = n <= 2 ? [...Array(n).keys()] : [0, Math.floor((n - 1) / 2), n - 1];
    for (const i of xIdx) s.append(svg('text', { x: X(i), y: H - 7, 'text-anchor': n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle' }, xLabel(xs[i])));
    const ends = [];
    for (const ser of series) {
      let seg = [];
      const flush = () => { if (seg.length > 1) s.append(svg('polyline', { class: ser.cls, points: seg.join(' ') })); seg = []; };
      ser.ys.forEach((y, i) => { if (num(y) === null) flush(); else seg.push(`${X(i).toFixed(1)},${Y(y).toFixed(1)}`); });
      flush();
      const last = ser.ys.map((y, i) => [i, y]).filter(p => num(p[1]) !== null).at(-1);
      if (last) { s.append(svg('circle', { class: `pt${ser.cls === 's-ref' ? ' ref' : ''}`, cx: X(last[0]), cy: Y(last[1]), r: 4 })); ends.push({ y: Y(last[1]), x: X(last[0]), text: `${ser.name} ${yFmt(last[1])}` }); }
    }
    if (endLabels) {   // direct labels at the line ends, nudged apart so they never overlap
      ends.sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
      for (const e of ends) s.append(svg('text', { class: 'endlbl', x: e.x + 8, y: e.y + 4 }, e.text));
    }
    // crosshair layer
    const xh = svg('line', { class: 'xh', x1: 0, y1: T, x2: 0, y2: H - B, visibility: 'hidden' });
    const dots = series.map(ser => svg('circle', { class: `pt${ser.cls === 's-ref' ? ' ref' : ''}`, r: 4, visibility: 'hidden' }));
    const hit = svg('rect', { class: 'hit', x: L, y: T, width: W - L - R, height: H - T - B });
    s.append(xh, ...dots, hit);
    hover(hit, e => {
      const box = s.getBoundingClientRect(), px = ((e.clientX - box.left) / box.width) * W;
      const i = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1))));
      xh.setAttribute('x1', X(i)); xh.setAttribute('x2', X(i)); xh.setAttribute('visibility', 'visible');
      series.forEach((ser, k) => { const y = ser.ys[i]; if (num(y) === null) dots[k].setAttribute('visibility', 'hidden'); else { dots[k].setAttribute('cx', X(i)); dots[k].setAttribute('cy', Y(y)); dots[k].setAttribute('visibility', 'visible'); } });
      return [xLabel(xs[i]), series.map(ser => [ser.name, yFmt(ser.ys[i]), ser.sw]).concat(ser0Extra(i))];
    });
    hit.addEventListener('mouseleave', () => { xh.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); });
    function ser0Extra(i) { return typeof series.extra === 'function' ? series.extra(i) : []; }
    host.append(s);
  }
  // forest plot: one row per item, its mean as a dot and its 95% interval as a line, against a zero line; verdict text on the right
  function forest(host, items, { fmt = x => pct(x, 2, true), empty = 'nothing yet', verdictW = 132 } = {}) {
    clear(host);
    const W = Math.max(300, host.clientWidth || 600), RH = 26, TOP = 22;
    if (!items.length) { host.append(el('div', { class: 'empty-note', text: empty })); return; }
    const H = TOP + items.length * RH + 6, LW = Math.min(250, Math.max(120, W * 0.32)), PL = LW + 8, PR = W - verdictW - 8;
    const vals = items.flatMap(r => [r.mean, r.lo, r.hi]).filter(v => num(v) !== null);
    let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals); const pad = (hi - lo || 0.001) * 0.08; lo -= pad; hi += pad;
    const X = v => PL + ((v - lo) / (hi - lo)) * (PR - PL);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'mean and 95% interval per row' });
    s.append(svg('rect', { class: 'band', x: PL, y: TOP - 4, width: PR - PL, height: H - TOP }));
    if (vals.length) for (const t of niceTicks(lo, hi, 4)) { s.append(svg('line', { class: 'grid', x1: X(t), y1: TOP - 4, x2: X(t), y2: H - 2 }), svg('text', { x: X(t), y: 11, 'text-anchor': 'middle' }, fmt(t))); }
    else s.append(svg('text', { x: X(0), y: 11, 'text-anchor': 'middle' }, 'zero = same as SPY'));
    s.append(svg('line', { class: 'zero', x1: X(0), y1: TOP - 6, x2: X(0), y2: H - 2 }));
    const maxCh = Math.floor(LW / 6.6);
    items.forEach((r, i) => {
      const y = TOP + i * RH + RH / 2, g = svg('g', { class: 'r' });
      g.append(svg('rect', { class: 'rowbg', x: 0, y: y - RH / 2, width: W, height: RH }));
      g.append(svg('text', { class: 'lbl', x: 0, y: y + 4 }, r.label.length > maxCh ? `${r.label.slice(0, maxCh - 1)}…` : r.label));
      const t = r.tone || tone(r.mean);
      if (num(r.lo) !== null && num(r.hi) !== null) g.append(svg('line', { class: `ci ${r.pass ? 'pass' : t === 'neg' ? 'neg' : ''}`, x1: X(r.lo), y1: y, x2: X(r.hi), y2: y }));
      if (num(r.mean) !== null) g.append(svg('circle', { class: `mean ${t === 'neg' ? 'neg' : ''}`, cx: X(r.mean), cy: y, r: 4.5 }));
      else g.append(svg('text', { x: X(0) + 8, y: y + 4 }, r.noneText || 'no windows yet'));
      g.append(svg('text', { class: `verdict ${r.verdictTone || 'mut'}`, x: W - 4, y: y + 4, 'text-anchor': 'end' }, r.verdict || ''));
      hover(g, () => [r.label, r.tip || [['mean', fmt(r.mean)], ['95% interval', num(r.lo) === null ? DASH : `${fmt(r.lo)} to ${fmt(r.hi)}`]]]);
      s.append(g);
    });
    host.append(s);
  }

  // ---------- sections ----------
  function drawHeader(s) {
    const eng = ok(s.engine) || {};
    const breaker = eng.breaker?.state || DASH;
    const live = eng.started === true;
    $('engine').textContent = live ? `ENGINE LIVE · ${String(eng.provider || '').toUpperCase()}` : 'ENGINE STARTING';
    $('engine').className = `hud-chip${live && breaker === 'closed' ? '' : ' warn'}`;
    $('live').className = `hud-dot ${live ? 'hud-pulse' : 'warn'}`;
    $('market').textContent = s.marketOpen === true ? 'MARKET OPEN' : 'MARKET CLOSED';
    $('market').className = `hud-chip${s.marketOpen === true ? '' : ' warn'}`;
    const rg = ok(s.market)?.regime;
    $('regime-chip').textContent = rg?.label ? `REGIME · ${String(rg.label).toUpperCase()}` : 'REGIME —';
    $('regime-chip').className = `hud-chip${rg && (rg.trend === 'downtrend' || rg.volState === 'stressed') ? ' warn' : ''}`;
    $('clock').textContent = `NY ${s.nyDay} · ${clock(s.asOf)}`;
  }

  function drawAlerts(s) {
    const host = clear($('alerts')), add = (level, title, text, href) => {
      const a = el(href ? 'a' : 'div', { class: `alert ${level === 'crit' ? 'crit' : ''}`, href }, el('i', { class: 'ic', text: level === 'crit' ? 'STOP' : 'NOTE' }), el('div', {}, el('b', { text: title }), el('span', { text })));
      host.append(a);
    };
    const sb = ok(s.sandbox), eng = ok(s.engine) || {};
    if (sb?.killed) add('crit', 'Sandbox orders are stopped', `${sb.killed.reason || ''}${sb.killed.day ? ` (since ${sb.killed.day})` : ''}. Use "strategy enable" to resume.`, '#s-overview');
    if (sb?.strategyError) add('crit', 'Strategy file refused', `${sb.strategyError[0]}; the last good version keeps running.`, '#s-overview');
    if (sb?.dataHalt) add('warn', 'Planning halted: stale data', String(sb.dataHalt.reason || sb.dataHalt.note || JSON.stringify(sb.dataHalt)).slice(0, 180), '#s-overview');
    if (eng.breaker?.state && eng.breaker.state !== 'closed') add('crit', `Price provider breaker ${eng.breaker.state}`, `${eng.failures ?? 0} failed calls; reopens in ${ago(eng.breaker.reopensInMs)}.`, '#s-system');
    const w = ok(s.watch);
    if (w?.items?.length) add('warn', `${w.items.length} watch flag${w.items.length === 1 ? '' : 's'} on held names`, w.items.slice(0, 6).map(i => i.symbol).join(', ') + (w.items.length > 6 ? ' …' : ''), '#s-portfolio');
    const sc = ok(s.scoreboard);
    for (const c of sc?.checkpoints || []) if (c.killMet) add('crit', '12-month stop rule met', 'The primary rule\'s live mean after costs is at or below zero: no claim of an edge (note 06).', '#s-performance');
    const failed = Object.entries(s).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v) && typeof v.error === 'string').map(([k, v]) => `${k}: ${v.error}`);
    if (failed.length) add('warn', `${failed.length} part${failed.length === 1 ? '' : 's'} of the page could not be read`, failed.slice(0, 3).join(' · '), '#s-system');
  }

  function drawOverview(s) {
    const sb = ok(s.sandbox), risk = ok(s.risk), mk = ok(s.market), sc = ok(s.scoreboard), d = ok(s.data) || {}, eq = ok(s.equity);
    const ledger = Array.isArray(s.ledger) ? s.ledger : [];
    const openOf = src => ledger.filter(r => r.source === src && r.status === 'open').reduce((a, r) => a + r.n, 0);
    const router = ok(s.router);
    const k = clear($('kpis'));
    const dc = sb?.dayChange, pnl = sb?.pnl;
    k.append(kpi({ l: 'Paper account', v: usd(sb?.lastEquity?.equity), d: dc ? pctP(dc.equityPct) : null, dTone: tone(dc?.equityPct), spark: eq?.points?.length > 1 ? spark(eq.points.map(p => p.equity), { w: 96, h: 34, zero: false }) : null,
      s: dc ? `today ${pctP(dc.equityPct)} · SPY ${pctP(dc.spyPct)}${sb.lastEquity ? ` · ${sb.lastEquity.day}` : ''}` : sb?.lastEquity ? `as of ${sb.lastEquity.day}` : 'no equity stored yet' }));
    const ex = pnl && num(pnl.spyPct) !== null ? pnl.equityPct - pnl.spyPct : null;
    k.append(kpi({ l: 'Since start vs SPY', v: ex === null ? DASH : `${ex > 0 ? '+' : ''}${ex.toFixed(2)} pts`, vTone: tone(ex), s: pnl ? `account ${pctP(pnl.equityPct)} · SPY ${pctP(pnl.spyPct)} · since ${pnl.since}` : 'needs two stored days', cls: ex !== null && ex < 0 ? 'warn' : '' }));
    k.append(kpi({ l: 'Open positions', v: String(risk?.positions ?? sb?.openPositions?.length ?? DASH), s: `sandbox ${usd(risk?.totalValue)} · router ${router?.positions?.open ?? 0} open · internal opener ${openOf('paper-internal')}` }));
    k.append(kpi({ l: 'Sandbox risk', v: num(risk?.beta) === null ? DASH : `β ${fix(risk.beta, 2)}`, s: risk ? `volatility ${pct(risk.volatility, 0)} a year (SPY ${pct(risk.spyVolatility, 0)}) · 1-in-20 day ${usd(risk.stress?.valueAtVar95 != null ? -risk.stress.valueAtVar95 : null)}` : 'no positions measured' }));
    const measured = sc ? sc.tracks.filter(t => t.verdict !== 'too early').length : 0;
    const nextCp = sc?.checkpoints?.find(c => !c.reached);
    k.append(kpi({ l: 'Scoreboard', v: !sc ? DASH : measured ? `${sc.beating.length} / ${measured} beat SPY` : 'Too early', vTone: sc?.beating?.length ? 'pos' : '', s: sc ? `${sc.tracksCount} tracks · ${measured} measured${nextCp ? ` · next checkpoint ${nextCp.due} (${nextCp.months} mo)` : ''}` : '' }));
    const rg = mk?.regime;
    k.append(kpi({ l: 'Market regime', v: rg ? cap(rg.trend) : DASH, vTone: rg?.trend === 'downtrend' ? 'neg' : rg?.trend === 'uptrend' ? 'pos' : '', s: rg ? `${rg.volState || DASH} volatility (${pct(rg.vol, 0)}, above ${pct(rg.volPct, 0)} of days) · ${rg.breadth || DASH} breadth` : '', cls: rg?.volState === 'stressed' ? 'warn' : '' }));
    k.append(kpi({ l: 'Breadth', v: mk ? `${pct(mk.above200, 0)} > 200d` : DASH, s: mk ? `${mk.up} up · ${mk.down} down · ${mk.newHighs} new highs, ${mk.newLows} new lows · ${mk.day}` : '' }));
    const cov = d.coverage || {};
    k.append(kpi({ l: 'Data freshness', v: cov.of ? `${cov.fresh} / ${cov.of}` : DASH, vTone: cov.of && cov.fresh < cov.of ? 'neg' : '', s: `symbols fresh for ${d.targetSession || DASH} · ${ago(d.dataAgeMs)} past that close`, cls: cov.of && cov.fresh < cov.of ? 'warn' : '' }));

    // equity curve: account and SPY as change since the first stored day, one axis
    const pts = eq?.points || [];
    legend($('eq-legend'), pts.length ? [['Paper account', 'c-acc'], ['SPY', 'ref']] : []);
    $('eq-sub').textContent = pts.length ? `change since ${eq.from} (start ${usd(eq.startEquity)}), end-of-day, ${pts.length} stored days` : 'change since the first stored day';
    const series = [{ name: 'Account', cls: 's-acc', sw: 'c-acc', ys: pts.map(p => p.account) }, { name: 'SPY', cls: 's-ref', sw: 'ref', ys: pts.map(p => p.spy) }];
    series.extra = i => [['equity', usd(pts[i]?.equity)], ['gap to SPY', pts[i] ? `${((pts[i].account - pts[i].spy) * 100).toFixed(2)} pts` : DASH]];
    lineChart($('c-equity'), { series, xs: pts.map(p => p.day), xLabel: x => x, yFmt: y => pct(y, 1, true), zero: true, empty: s.equity?.error ? `equity record unreadable: ${s.equity.error}` : 'the daily equity record starts after the first close with the sandbox on' });

    // sandbox strategy card
    const banner = $('sbx-state');
    if (sb) {
      const [txt, cls] = sb.killed ? [`KILLED: ${sb.killed.reason}`, 'crit'] : !sb.enabled ? ['OFF: sandbox.enabled is false', 'warn'] : sb.dryRun ? ['DRY RUN: plans are stored, nothing is sent', 'warn'] : ['LIVE PAPER ORDERS on the Alpaca paper account', ''];
      banner.textContent = txt; banner.className = `state-banner ${cls}`;
    } else { banner.textContent = s.sandbox?.error ? `cannot read the sandbox: ${s.sandbox.error}` : 'the sandbox is not running'; banner.className = 'state-banner warn'; }
    const lp = sb?.lastPlan;
    kv($('sbx'), sb ? [
      ['Strategy', sb.strategyName || DASH],
      ['Build', `${sb.buildId || DASH}${sb.loadedAt ? ` · loaded ${new Date(sb.loadedAt).toLocaleString()}` : ''}`],
      ['Rebalance', sb.rebalance || DASH],
      ['Last plan', `${sb.lastPlanDay || DASH}${lp ? ` → entry ${lp.entryDay}${lp.executed ? `, sent ${clock(lp.executedAt)}` : ''}` : ''}`],
      ['Last rebalance', sb.lastRebalanceDay || DASH],
      ['Trend filter', lp?.regime ? `${lp.regime.reason} (size × ${lp.regime.factor ?? DASH})` : null, lp?.regime && !lp.regime.on ? 'warn' : ''],
      ['P&L', sb.pnl ? `account ${pctP(sb.pnl.equityPct)} vs SPY ${pctP(sb.pnl.spyPct)} since ${sb.pnl.since}` : null, sb.pnl ? tone(sb.pnl.equityPct - (sb.pnl.spyPct ?? 0)) : ''],
      ['Tuner', sb.lastTune ? `${sb.lastTune.status} on ${sb.lastTune.day}${sb.lastTune.note ? `: ${sb.lastTune.note}` : ''} (in-sample-adjacent, not evidence)` : null],
      ['Last error', sb.lastError ? String(sb.lastError.message || sb.lastError).slice(0, 160) : null, 'warn'],
      ['Label', sb.label],
    ] : []);
  }

  function drawPortfolio(s) {
    const risk = ok(s.risk), sb = ok(s.sandbox);
    const secOf = new Map(); for (const g of risk?.sectors || []) for (const n of g.names || []) secOf.set(n, g.name);
    const hs = risk?.holdings || [];
    $('hold-sub').textContent = risk ? `${risk.positions} names, ${risk.lots} lots · ${usd(risk.totalValue, true)} · marked at the ${risk.day} close${risk.leftOut?.length ? ` · ${risk.leftOut.length} without enough history for beta` : ''}` : s.risk?.error ? `cannot measure: ${s.risk.error}` : '';
    const wMax = Math.max(...hs.map(h => h.weight || 0), 1e-9), pMax = Math.max(...hs.map(h => Math.abs(h.pnl || 0)), 1e-9);
    if (hs.length) rows($('t-hold').tBodies[0], hs, h => [td(h.symbol, 'sym'), td(secOf.get(h.symbol) || DASH, 'mut'), td(pct(h.weight, 1), 'n'), barCell(h.weight, wMax, { fmt: () => '' }), td(usd(h.value, true), 'n'), barCell(h.pnl, pMax, { diverging: true, fmt: x => pct(x, 1, true) }), td(fix(h.beta, 2), 'n'), td(h.entryDay || DASH)]);
    else rows($('t-hold').tBodies[0], sb?.openPositions || [], p => [td(p.symbol, 'sym'), td(DASH), td(DASH, 'n'), td(''), td(DASH, 'n'), td(''), td(DASH, 'n'), td(p.entryDay || DASH)], 'no open sandbox position');

    barList($('b-sectors'), (risk?.sectors || []).map(g => ({ k: g.name, sub: `${g.names.length}`, v: g.weight, tip: [g.name, [['weight', pct(g.weight, 1)], ['names', g.names.join(', ')]]] })), { fmt: x => pct(x, 0), empty: 'no sector list yet' });
    const c = risk?.concentration || {}, conc = clear($('m-conc'));
    if (risk) {
      conc.append(meter('Largest name', c.top1, pct(c.top1, 1)), meter('Largest three', c.top3, pct(c.top3, 1)),
        meter('Effective names', num(c.effectiveNames) !== null && risk.positions ? c.effectiveNames / risk.positions : null, `${fix(c.effectiveNames, 1)} of ${risk.positions}`, { note: 'how many equal positions the weights behave like' }));
      if (c.indexes) conc.append(meter('In S&P 500', c.indexes.sp500, pct(c.indexes.sp500, 0)), meter('In Nasdaq-100', c.indexes.ndx100, pct(c.indexes.ndx100, 0)));
    }
    const st = clear($('risk-stats')), x = risk?.stress;
    if (risk) st.append(
      stat('Beta', fix(risk.beta, 2), 'to SPY, 252 days'),
      stat('Volatility', pct(risk.volatility, 1), `a year · SPY ${pct(risk.spyVolatility, 1)}`),
      stat('Diversification', fix(risk.diversificationRatio, 2), 'ratio, higher is more spread'),
      stat('Avg correlation', fix(risk.avgCorrelation, 2), '60-day, all pairs'),
      stat('Worst day', x?.worstDay ? pct(x.worstDay.ret, 1, true) : DASH, x?.worstDay ? `${x.worstDay.day} · SPY ${pct(x.worstDay.spy, 1, true)}` : '', 'neg'),
      stat('Worst 5 sessions', x?.worst5 ? pct(x.worst5.ret, 1, true) : DASH, x?.worst5 ? `to ${x.worst5.to} · SPY ${pct(x.worst5.spy, 1, true)}` : '', 'neg'),
      stat('1-in-20 day', x ? pct(x.var95, 1, true) : DASH, x ? `about ${usd(-x.valueAtVar95)} on today's value` : '', 'neg'),
      stat('Replay window', x ? `${x.days} d` : DASH, x ? `${x.from} to ${x.to}` : 'needs 60 shared days'));
    else st.append(el('div', { class: 'empty-note', text: s.risk?.error ? `cannot measure: ${s.risk.error}` : 'no open sandbox position' }));
    barList($('b-pairs'), (risk?.topPairs || []).map(p => ({ k: `${p.a} / ${p.b}`, v: p.corr })), { max: 1, fmt: v => fix(v, 2), empty: 'needs two or more names' });
    const t = risk?.tilt;
    kv($('tilt'), t ? [['Momentum', `${pct(t.momentum, 0, true)} vs ${pct(t.indexMedianMomentum, 0, true)} (12-1 month)`], ['Volatility', `${pct(t.volatility, 0)} vs ${pct(t.indexMedianVolatility, 0)} (60-day, a year)`]] : []);

    // watch list
    const w = ok(s.watch), wl = clear($('watch'));
    $('watch-sub').textContent = w ? `${w.items.length} flag${w.items.length === 1 ? '' : 's'} on ${w.held} held names · as of ${w.day || DASH} · reports through ${w.until || DASH}` : 'held names: reports soon, big days, deep drawdowns';
    for (const i of w?.items || []) {
      const [what, val, cls] = i.kind === 'earnings' ? [`reports ${i.day} (${i.timing})`, 'earnings', 'warn'] : i.kind === 'big day' ? [`moved on the last day`, pct(i.move, 1, true), 'warn'] : [`below entry (since ${i.entryDay})`, pct(i.since, 1, true), 'crit'];
      wl.append(el('li', { class: cls }, el('span', { class: 'sym', text: i.symbol }), el('span', { class: 'what', text: `${what} · ${i.who}` }), el('span', { class: `val ${tone(i.move ?? i.since)}`, text: val })));
    }
    if (!wl.firstChild) wl.append(el('li', {}, el('span', { class: 'sym', text: DASH }), el('span', { class: 'what', text: w ? 'nothing to flag' : 'watch list not available' }), el('span')));

    // latest plan
    const lp = sb?.lastPlan;
    $('plan-sub').textContent = lp ? `${lp.day} → entry ${lp.entryDay} · ${lp.rebalance ? 'rebalance' : 'no rebalance'} · ${lp.dryRun ? 'dry run' : 'live paper'}${lp.executed ? ` · sent ${clock(lp.executedAt)}` : ''}` : 'no plan yet';
    const tg = lp ? lp.targets.slice(0, 30) : [], tMax = Math.max(...tg.map(r => r.weight || 0), 1e-9);
    rows($('t-sbx-targets').tBodies[0], tg, r => [td(r.symbol, 'sym'), td(fix(r.score, 2), 'n'), barCell(r.weight, tMax, { fmt: v => pct(v, 1) }), td(usd(r.notionalUsd), 'n')]);
    rows($('t-sbx-orders').tBodies[0], lp ? [...lp.orders.map(o => ({ leg: o.leg, symbol: o.symbol, size: o.notionalUsd ? usd(o.notionalUsd) : `qty ${o.qty}`, reason: o.reason })), ...lp.refused.map(o => ({ leg: o.leg, symbol: o.symbol, size: 'REFUSED', reason: o.reason }))].slice(0, 40) : [], r => [td(r.leg), td(r.symbol, 'sym'), td(r.size, r.size === 'REFUSED' ? 'neg' : ''), td(r.reason || '')]);
  }

  function drawMarket(s) {
    const m = ok(s.market), rg = m?.regime;
    $('mkt-sub').textContent = m ? `${m.counted} of ${m.members} S&P 500 and Nasdaq-100 members with a bar on ${m.day}` : s.market?.error ? `cannot read: ${s.market.error}` : 'no bars yet';
    $('regime-label').textContent = rg?.label ? cap(rg.label) : DASH;
    const mr = clear($('m-regime'));
    if (rg) mr.append(meter('SPY volatility rank', rg.volPct, `above ${pct(rg.volPct, 0)} of days`, { mark: 0.8, note: 'calm under 33%, stressed over 80% (tick); 20-day windows since 2019' }));
    kv($('regime'), rg ? [['Trend', `${cap(rg.trend)} (SPY vs its 200-day average)`, rg.trend === 'downtrend' ? 'warn' : ''], ['Realised vol', `${pct(rg.vol, 1)} a year (20-day)`], ['Implied vol', rg.impliedVol == null ? null : `${pct(rg.impliedVol, 1)} from SPY options on ${rg.impliedDay}`], ['Breadth', `${cap(rg.breadth)} (${pct(m.above200, 0)} over the 200-day)`], ['As of', rg.day]] : []);

    const st = clear($('breadth-stack')), tot = m ? (m.up + m.flat + m.down) || 1 : 1;
    if (m) for (const [k, n, label] of [['up', m.up, 'up'], ['flat', m.flat, 'flat'], ['down', m.down, 'down']]) { const sp = el('span', { class: k }); sp.style.flexGrow = String(n); sp.style.flexBasis = '0'; hover(sp, () => [label, [['stocks', `${n} of ${tot}`], ['share', pct(n / tot, 0)]]]); if (n) st.append(sp); }
    legend($('breadth-legend'), m ? [[`${m.up} up`, 'box c-acc'], [`${m.flat} flat`, 'box c-mut'], [`${m.down} down`, 'box c-neg']] : []);
    $('breadth-sub').textContent = m ? `${m.day}, a move of ±0.05% counts as flat` : '';
    const mb = clear($('m-breadth'));
    if (m) mb.append(meter('Above 50-day average', m.above50, pct(m.above50, 1)), meter('Above 200-day average', m.above200, pct(m.above200, 1), { mark: 0.6, note: 'broad over 60% (tick), narrow under 40%' }));
    const bs = clear($('breadth-stats'));
    if (m) bs.append(stat('New 52w highs', String(m.newHighs)), stat('New 52w lows', String(m.newLows), '', m.newLows > m.newHighs ? 'neg' : ''), stat('Average move', pct(m.avgRet, 2, true), 'equal weight', tone(m.avgRet)));

    const spy = m?.spy;
    $('spy-close').textContent = spy ? `${usd(spy.close, true)}  ${pct(spy.ret?.d1, 2, true)}` : DASH;
    $('spy-close').className = `big ${tone(spy?.ret?.d1)}`;
    $('spy-sub').textContent = m ? `close on ${m.day}` : '';
    const R = spy?.ret || {};
    barList($('b-spy'), spy ? [['1 day', R.d1], ['5 days', R.d5], ['1 month', R.m1], ['3 months', R.m3], ['6 months', R.m6], ['1 year', R.y1]].map(([k, v]) => ({ k, v })) : [], { diverging: true, fmt: v => pct(v, 1, true) });
    kv($('spy'), spy ? [['From 52w high', pct(spy.offHigh, 1, true), spy.offHigh < -0.1 ? 'warn' : ''], ['Vs 200-day avg', pct(spy.vsAvg200, 1, true), spy.vsAvg200 < 0 ? 'warn' : '']] : []);

    const secs = m?.sectors || [], mMax = Math.max(...secs.map(x => Math.abs(x.m1 || 0)), 1e-9);
    rows($('t-sectors').tBodies[0], secs, x => [td(x.name), td(String(x.n), 'n'), td(pct(x.d1, 1, true), `n ${tone(x.d1)}`), barCell(x.m1, mMax, { diverging: true, fmt: v => pct(v, 1, true) }), barCell(x.above200, 1, { fmt: v => pct(v, 0), fillTone: 'mut' })], 'no sector list yet');
    const mvMax = Math.max(...[...(m?.gainers || []), ...(m?.losers || [])].map(x => Math.abs(x.d1)), 1e-9);
    barList($('b-gain'), (m?.gainers || []).map(x => ({ k: x.symbol, v: x.d1 })), { diverging: true, max: mvMax, fmt: v => pct(v, 1, true) });
    barList($('b-lose'), (m?.losers || []).map(x => ({ k: x.symbol, v: x.d1 })), { diverging: true, max: mvMax, fmt: v => pct(v, 1, true) });
    const es = m?.earningsSoon, eh = clear($('earn'));
    $('earn-sub').textContent = es ? `${es.count} members through ${es.until}` : '';
    for (const sym of es?.symbols || []) eh.append(el('span', { class: 'tag', text: sym }));
    if (es && es.count > (es.symbols || []).length) eh.append(el('span', { class: 'tag', text: `+${es.count - es.symbols.length} more` }));
    if (!eh.firstChild) eh.append(el('span', { class: 'empty-note', text: 'none stored' }));

    const r = ok(s.research), picks = r?.latest?.picks || [], sm = r?.summary;
    $('res-sub').textContent = r?.latest ? `${picks.length} picks for ${r.latest.day} (SEC ${r.latest.period || DASH})${sm?.evaluated ? ` · forward test: ${sm.evaluated} reports, mean ${pct(sm.meanExcess, 2, true)} vs SPY, ${pct(sm.share, 0)} beat it` : ' · forward test: no 5-session result yet'} · research only, not evidence of an edge` : 'no research report yet';
    const scMax = Math.max(...picks.map(p => p.score || 0), 1e-9);
    rows($('t-research').tBodies[0], picks, p => [td(String(p.rank), 'n'), td(p.symbol, 'sym'), barCell(p.score, scMax, { fmt: v => fix(v, 2) }), td(pct(p.growth, 1, true), `n ${tone(p.growth)}`), td(pct(p.margin, 1), `n ${tone(p.margin)}`), td(pct(p.mom, 0, true), `n ${tone(p.mom)}`), td(pct(p.vol60, 1), 'n'), td(usd(p.price, true), 'n'), td(p.earnings ? 'soon' : '', p.earnings ? 'neg' : '')], 'no picks yet');
  }

  const VERDICT_TONE = { 'beats SPY': 'pos', 'lags SPY': 'neg', 'no difference shown': 'mut', 'too early': 'mut' };
  function drawPerformance(s) {
    const sc = ok(s.scoreboard);
    $('sc-head').textContent = sc ? sc.headline : s.scoreboard?.error ? `cannot read: ${s.scoreboard.error}` : DASH;
    $('sc-sub').textContent = sc ? `${sc.tracksCount} tracks · live since ${sc.liveStart || DASH} · a verdict needs ${sc.minWindows} independent 5-session windows · after ${sc.costBps} bps` : '';
    const cp = clear($('checkpoints')), today = s.nyDay;
    for (const c of sc?.checkpoints || []) {
      const total = sc.liveStart ? daysBetween(sc.liveStart, c.due) : null, done = sc.liveStart ? daysBetween(sc.liveStart, today) : null;
      const box = el('div', { class: `cp ${c.reached ? 'reached' : ''} ${c.killMet ? 'kill' : ''}` }, el('span', { class: 'l', text: `${c.months}-month checkpoint` }), el('span', { class: 'v', text: c.due }),
        el('span', { class: 's', text: c.reached ? `primary mean ${pct(c.primaryMean, 2, true)} over ${c.primaryWindows} windows${c.killMet ? ' · STOP RULE MET' : ''}` : `${Math.max(0, daysBetween(today, c.due))} days to go` }));
      const pr = track(total ? Math.min(1, Math.max(0, done / total)) : null, 1); pr.classList.add('prog'); box.append(pr);
      cp.append(box);
    }
    legend($('sc-legend'), sc ? [['mean excess over SPY per window, after costs', 'box c-acc'], ['95% interval', 'c-mut'], ['below zero', 'box c-neg']] : []);
    forest($('c-score'), (sc?.tracks || []).map(t => ({
      label: t.label, mean: t.mean, lo: t.lower95, hi: t.upper95, verdict: `${t.verdict} · ${t.windows ?? 0}/${sc.minWindows} windows`, verdictTone: VERDICT_TONE[t.verdict] || 'mut', pass: t.verdict === 'beats SPY',
      noneText: t.days ? `${t.days} days with a result, no full window yet` : 'no finished 5-session result yet',
      tip: [['kind', t.kind], ['independent windows', String(t.windows ?? 0)], ['days', String(t.days ?? 0)], ['period', t.from ? `${t.from} to ${t.to}` : DASH], ['mean per window', pct(t.mean, 2, true)], ['95% interval', num(t.lower95) === null ? DASH : `${pct(t.lower95, 2, true)} to ${pct(t.upper95, 2, true)}`], ['mean over all days', pct(t.meanAllDays, 2, true)], ['windows beating SPY', pct(t.winShare, 0)],
        ...(t.kind === 'account' ? [['account', pct(t.accountPct, 2, true)], ['SPY', pct(t.spyPct, 2, true)]] : []),
        ...Object.entries(t.byTrend || {}).map(([k, v]) => [`in ${k}`, `${pct(v.mean, 2, true)} (${v.windows}w)`]), ['verdict', t.verdict]],
    })), { verdictW: 190, empty: 'no tracks yet' });

    const fw = Array.isArray(s.forward) ? s.forward : [];
    rows($('t-forward').tBodies[0], fw, r => {
      const c = el('td'); c.append(spark((r.series || []).map(p => p[1])));
      return [td(r.label), td(String(r.days), 'n'), td(String(r.names), 'n'), td(pct(r.meanGross, 3, true), `n ${tone(r.meanGross)}`), td(pct(r.meanNet10, 3, true), `n ${tone(r.meanNet10)}`), td(r.winShare === null ? DASH : pct(r.winShare, 0), 'n'), c];
    });
    const bt = Array.isArray(s.backtests) ? s.backtests : [];
    forest($('c-bt'), bt.map(r => ({ label: `${r.variant}${r.period !== 'tuning' ? ` · ${r.period}` : ''}`, mean: r.net10, lo: r.lo, hi: r.hi, pass: r.pass, verdict: r.pass ? 'lower bound > 0' : 'not shown', verdictTone: r.pass ? 'pos' : 'mut',
      tip: [['period', r.period], ['windows', String(r.windows ?? DASH)], ['gross excess', pct(r.grossExcess, 3, true)], ['after 10 bps', pct(r.net10, 3, true)], ['95% interval', `${pct(r.lo, 3, true)} to ${pct(r.hi, 3, true)}`], ['run', r.at ? new Date(r.at).toLocaleString() : DASH]] })), { fmt: x => pct(x, 2, true), verdictW: 110, empty: 'no backtest has finished on this database' });

    const tr = ok(s.trades), host = clear($('trades'));
    legend($('tr-legend'), []);
    if (!tr?.all) { host.append(el('div', { class: 'empty-note', text: s.trades?.error ? `cannot read: ${s.trades.error}` : 'No live paper position has closed yet. Each closed trade will be split here into the market\'s part, its sector\'s part and its own.' })); return; }
    $('tr-sub').textContent = `${tr.n} closed live paper trades · market = beta × SPY, sector = its sector's equal-weight move minus SPY, own = the rest · assumed cost ${tr.assumedBps} bps`;
    const groups = [['All', tr.all], ...Object.entries(tr.byGroup || {})];
    const mx = Math.max(...groups.flatMap(([, g]) => [g.meanMarket, g.meanSector, g.meanOwn, g.meanExcess].map(v => Math.abs(v || 0))), 1e-9);
    const tbl = el('table', {}, el('thead', {}, el('tr', {}, ...['Group', 'Trades', 'Gross', 'Market', 'Sector', 'Own', 'Excess vs SPY', 'Beat SPY', 'Round trip'].map((h, i) => el('th', { class: i && i !== 2 ? (i >= 3 && i <= 6 ? 'bar-col' : 'n') : i === 2 ? 'n' : '', text: h })))));
    const tb = el('tbody'); tbl.append(tb);
    rows(tb, groups, ([name, g]) => [td(cap(name)), td(String(g.n), 'n'), td(pct(g.meanGross, 2, true), `n ${tone(g.meanGross)}`), ...[g.meanMarket, g.meanSector, g.meanOwn, g.meanExcess].map(v => barCell(v, mx, { diverging: true, fmt: x => pct(x, 2, true) })), td(pct(g.winShare, 0), 'n'), td(g.realizedRoundTripBps == null ? DASH : `${bps(g.realizedRoundTripBps)} (${g.roundTrips})`, `n ${g.realizedRoundTripBps > tr.assumedBps ? 'neg' : ''}`)]);
    host.append(el('div', { class: 'scroll' }, tbl));
  }

  function drawCosts(s) {
    const sp = ok(s.spreads), sm = sp?.summary || {}, op = ok(s.options);
    const k = clear($('cost-kpis'));
    k.append(
      kpi({ l: 'Median quoted spread', v: bps(sm.roundTripMedianBps), vTone: num(sm.roundTripMedianBps) !== null && sm.roundTripMedianBps > 10 ? 'neg' : '', s: `per symbol today · the backtests assume 10 bps`, cls: num(sm.roundTripMedianBps) !== null && sm.roundTripMedianBps > 10 ? 'warn' : '' }),
      kpi({ l: 'Middle 80% of symbols', v: num(sm.roundTripP10Bps) === null ? DASH : `${fix(sm.roundTripP10Bps)} to ${fix(sm.roundTripP90Bps)}`, s: 'bps, 10th to 90th percentile' }),
      kpi({ l: 'Quotes sampled', v: String(sm.samples ?? 0), s: `${sm.symbols ?? 0} symbols on ${sp?.day || DASH}` }),
      kpi({ l: 'Options round trip', v: num(op?.medianSpreadPct) === null ? DASH : pct(op.medianSpreadPct, 1), s: op ? `median near the money · ${op.samples} quotes, ${op.underlyings} underlyings${num(op.shareOver10Pct) !== null ? ` · ${pct(op.shareOver10Pct, 0)} over 10%` : ''}` : '' }));
    const b = sp?.buckets || [];
    lineChart($('c-spread'), { series: [{ name: 'Spread', cls: 's-acc', sw: 'c-acc', ys: b.map(x => x.avg) }], xs: b.map(x => x.t), xLabel: clock, yFmt: y => fix(y, 1), ref: sp?.assumedBps ?? 10, refLabel: `assumed ${sp?.assumedBps ?? 10} bps`, zero: true, endLabels: false, empty: 'no quotes yet today (the sampler runs while the US market is open)' });
    const bl = (id, list) => barList($(id), (list || []).map(r => ({ k: r.symbol, sub: `${r.n}×`, v: r.bps })), { fmt: v => bps(v, 1), empty: 'no quotes today', max: Math.max(...[...(sp?.widest || []), ...(sp?.tightest || [])].map(r => r.bps), 1e-9) });
    bl('b-wide', sp?.widest); bl('b-tight', sp?.tightest);
    rows($('t-quotes').tBodies[0], sp?.latest || [], r => [td(r.symbol, 'sym'), td(fix(r.bid, 2), 'n'), td(fix(r.ask, 2), 'n'), td(fix(r.bps, 2), `n ${r.bps > 10 ? 'neg' : ''}`), td(clock(r.at))], 'no quotes stored');
    barList($('b-dte'), op ? Object.entries(op.byDte || {}).map(([k2, v]) => ({ k: `${k2} days`, sub: `${v.samples}`, v: v.medianSpreadPct, tip: [`${k2} days to expiry`, [['quotes', String(v.samples)], ['median cost', pct(v.medianSpreadPct, 1)], ['median spread', usd(v.medianSpreadAbs, true)]]] })) : [], { fmt: v => pct(v, 1), empty: 'no option quotes' });
    barList($('b-under'), op ? (op.perUnderlying || []).slice(0, 12).map(v => ({ k: v.underlying, sub: `${v.samples}`, v: v.medianSpreadPct })) : [], { fmt: v => pct(v, 1), empty: 'no option quotes' });
  }

  let evLevel = 'all';
  function drawSystem(s) {
    const eng = ok(s.engine) || {}, breaker = eng.breaker?.state || DASH, live = eng.started === true;
    const ledger = Array.isArray(s.ledger) ? s.ledger : [];
    kv($('sys'), [
      ['Engine', live ? 'running' : 'starting', live ? '' : 'warn'],
      ['Provider', `${eng.provider || DASH} · breaker ${breaker}`, breaker === 'closed' ? '' : 'crit'],
      ['Provider calls', `${eng.calls ?? 0} calls, ${eng.failures ?? 0} failed · last ok ${eng.lastOkAt ? `${ago(s.asOf - eng.lastOkAt)} ago` : DASH}`],
      ['Last provider error', eng.lastError ? String(eng.lastError.message || eng.lastError).slice(0, 160) : null, 'warn'],
      ['Database', `version ${eng.dbVersion ?? DASH}`],
      ['Features', Array.isArray(eng.features) ? eng.features.join(', ') : DASH],
      ['Paper trading', s.switches?.paperTrading ? 'ON' : 'off', s.switches?.paperTrading ? 'warn' : ''],
      ['Alpaca orders', s.switches?.brokerOrders ? `ON, cap ${usd(s.switches.brokerMaxNotionalUsd)} an order` : 'off (paper account reads only)', s.switches?.brokerOrders ? 'warn' : ''],
      ['Broker router', ok(s.router) ? `${s.router.enabled ? 'on' : 'off'} · ${Object.entries(s.router.positions || {}).map(([k, v]) => `${v} ${k}`).join(', ') || 'no positions'} · capital ${usd(s.router.capitalUsd)}${s.router.last ? ` · last step ${s.router.last.status} ${ago(s.asOf - s.router.last.at)} ago` : ''}` : null, s.router?.last && s.router.last.status !== 'ok' ? 'warn' : ''],
      ['Ledger', ledger.length ? ledger.map(r => `${r.source} ${r.status} ${r.n.toLocaleString()}`).join(' · ') : null],
      ['Shadow log', ok(s.shadow) ? `reversal ${s.shadow.reversal?.days ?? 0} days, momentum ${s.shadow.momentum?.days ?? 0} days · outcomes ${(s.shadow.reversal?.outcomesOk || 0) + (s.shadow.momentum?.outcomesOk || 0)} filled` : null],
      ['Calibration', ok(s.calibration)?.summary || null],
    ]);
    const lines = clear($('lines')), sums = ok(s.summaries) || {};
    for (const [k, v] of Object.entries(sums)) if (v) lines.append(el('dt', { text: k }), el('dd', { text: v }));
    if (!lines.firstChild) lines.append(el('dt', { text: 'status' }), el('dd', { text: 'no stage has reported yet' }));
    const ev = clear($('events')), list = (Array.isArray(s.events) ? s.events : []).filter(e => evLevel === 'all' || e.level === evLevel || (evLevel === 'warn' && e.level === 'error'));
    for (const e of list) ev.append(el('li', { class: e.level }, el('b', { text: clock(e.at) }), `${e.source}: ${e.message}`));
    if (!ev.firstChild) ev.append(el('li', { text: evLevel === 'all' ? 'no events' : `no ${evLevel === 'warn' ? 'warnings' : 'errors'} in the last 25 events` }));
  }

  // each section draws on its own: one that throws shows its error in the status line and the rest still render
  let last = null;
  function draw(s) {
    last = s;
    const errs = [];
    for (const [name, fn] of [['header', drawHeader], ['alerts', drawAlerts], ['overview', drawOverview], ['portfolio', drawPortfolio], ['market', drawMarket], ['performance', drawPerformance], ['costs', drawCosts], ['system', drawSystem]]) {
      try { fn(s); } catch (err) { errs.push(`${name}: ${err.message}`); }
    }
    document.querySelectorAll('.hud-reveal:not(.in)').forEach(n => n.classList.add('in'));
    return errs;
  }

  let busy = false;
  async function poll() {
    if (busy) return; busy = true;
    try {
      const r = await fetch('/ai/stockman/state', { cache: 'no-store' });
      const body = await r.json();
      if (!r.ok || body.error) throw new Error(body.error || `HTTP ${r.status}`);
      const errs = draw(body);
      $('status').textContent = errs.length ? `Drawn with ${errs.length} section error(s): ${errs[0]}` : `updated ${clock(Date.now())} · every ${POLL_MS / 1000} s`;
    } catch (err) {
      $('engine').textContent = 'ENGINE OFFLINE'; $('engine').className = 'hud-chip crit'; $('live').className = 'hud-dot crit';
      $('status').textContent = `Cannot read the engine: ${String(err.message || err)}. Retrying.`;
      document.querySelectorAll('.hud-reveal:not(.in)').forEach(n => n.classList.add('in'));
    } finally { busy = false; }
  }

  // tabs inside a card (plan targets / orders) and the log filter
  document.querySelectorAll('.tabs').forEach(group => group.addEventListener('click', e => {
    const b = e.target.closest('.tab'); if (!b) return;
    group.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t === b));
    if (b.dataset.tab) { const card = group.closest('.card'); card.querySelectorAll('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== b.dataset.tab; }); }
    if (b.dataset.level) { evLevel = b.dataset.level; if (last) drawSystem(last); }
  }));
  // the section nav follows the scroll
  const links = [...document.querySelectorAll('.nav a')];
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) links.forEach(a => a.classList.toggle('on', a.dataset.sec === e.target.id)); }, { rootMargin: '-30% 0px -60% 0px' });
    document.querySelectorAll('.sec').forEach(sec => io.observe(sec));
  }
  // charts are drawn to the card's real width, so redraw them when it changes
  let rt = null;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (last) draw(last); }, 150); });

  poll();
  setInterval(poll, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}());
