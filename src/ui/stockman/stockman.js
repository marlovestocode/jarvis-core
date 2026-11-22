// StockMan page: asks /ai/stockman/state every few seconds and draws it in six sections (overview, portfolio, market, performance, costs, system).
// All text goes in as plain text nodes and every number is formatted here; a missing part shows a dash or its own note, never a guess.
// Charts use Apache ECharts 5.6.0, vendored in src/ui/vendor and served by the bridge (/ai/vendor/echarts.js): the content security policy
// allows no outside script. Tooltips are built as DOM nodes (no HTML strings); bar lengths are set through the CSSOM.
// The "readout" lines are fixed rules over the same numbers (no model writes them); they describe, they never advise.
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
  const hhmm = ms => (num(ms) === null ? DASH : new Date(ms).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' }));
  const ago = ms => { if (num(ms) === null) return DASH; const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172800 ? `${(s / 3600).toFixed(1)} h` : `${Math.round(s / 86400)} d`; };
  const tone = x => (num(x) === null ? 'mut' : x > 0 ? 'pos' : x < 0 ? 'neg' : '');
  const cap = s => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : DASH);
  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const pts2 = x => (num(x) === null ? DASH : `${x > 0 ? '+' : ''}${x.toFixed(2)} pts`);   // x in percentage points

  // ---------- tooltip for the HTML parts (bars, breadth) ----------
  const tip = $('tip');
  function place(e) {
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + w > window.innerWidth - 8) x = e.clientX - w - 14;
    if (y + h > window.innerHeight - 8) y = e.clientY - h - 14;
    tip.style.left = `${Math.max(4, x)}px`; tip.style.top = `${Math.max(4, y)}px`;
  }
  function tipLines(box, title, lines) {
    if (title) box.append(el('div', { class: 't', text: title }));
    for (const [k, v, sw] of lines) box.append(el('div', { class: 'ln' }, el('span', {}, sw ? el('i', { class: `sw ${sw}` }) : null, k), el('span', { text: v })));
    return box;
  }
  function showTip(e, title, lines) { tipLines(clear(tip), title, lines); tip.hidden = false; place(e); }
  const hideTip = () => { tip.hidden = true; };
  function hover(node, fn) {
    node.addEventListener('mousemove', e => { const r = fn(e); if (r) showTip(e, r[0], r[1]); else hideTip(); });
    node.addEventListener('mouseleave', hideTip);
  }
  // the chart tooltips get a DOM node, never an HTML string
  const tipNode = (title, lines) => tipLines(el('div', { class: 'tipbox' }), title, lines);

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
  function barList(host, list, { diverging = false, fmt = x => pct(x), max = null, empty = 'nothing yet', fillTone = null } = {}) {
    clear(host);
    if (!list.length) { host.append(el('div', { class: 'empty-note', text: empty })); return; }
    const m = max ?? Math.max(...list.map(r => Math.abs(num(r.v) ?? 0)), 1e-12);
    for (const r of list) {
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
  function rows(tbody, list, cells, empty = 'nothing yet', onRow = null) {
    clear(tbody);
    if (!list.length) { tbody.append(el('tr', {}, el('td', { colspan: 12, class: 'no', text: empty }))); return; }
    for (const r of list) { const tr = el('tr'); for (const c of cells(r)) tr.append(c); if (onRow) onRow(tr, r); tbody.append(tr); }
  }
  const td = (text, cls) => el('td', { class: cls || '', text });
  const legend = (host, items) => { clear(host); for (const [label, sw] of items) host.append(el('span', {}, el('i', { class: `sw ${sw}` }), label)); };
  // a readout: short sentences, each from a fixed rule over the numbers above it; tone pos / neg / warn / '' (neutral)
  function readout(id, items) {
    const host = $(id); if (!host) return;
    clear(host);
    for (const it of items.filter(Boolean).slice(0, 5)) host.append(el('li', { class: it.tone || '' }, el('b', { text: it.head }), it.text ? el('span', { text: it.text }) : null));
  }

  // ---------- chart engine ----------
  const EC = window.echarts || null;
  const rootCss = getComputedStyle(document.documentElement);
  const cv = (n, d) => rootCss.getPropertyValue(n).trim() || d;
  const rgbOf = s => s.split(',').map(x => Number(x.trim()));
  const P = (() => {
    const a = cv('--h-a', '63, 215, 255'), g = cv('--h-g', '255, 181, 71'), c = cv('--h-c', '255, 77, 106'), b = cv('--h-base', '2, 9, 16'), sf = cv('--h-surf', '4, 28, 44');
    return { acc: cv('--h-accent', '#3fd7ff'), gold: cv('--h-gold', '#ffb547'), crit: cv('--h-crit', '#ff4d6a'), text: cv('--h-text', '#e2f9ff'), soft: cv('--h-soft', '#b9f3ff'), muted: cv('--h-muted', '#86bfd1'),
      aRgb: rgbOf(a), gRgb: rgbOf(g), surfRgb: rgbOf(sf),
      a: x => `rgba(${a}, ${x})`, g: x => `rgba(${g}, ${x})`, c: x => `rgba(${c}, ${x})`, base: x => `rgba(${b}, ${x})`, surf: x => `rgba(${sf}, ${x})`,
      mono: cv('--h-mono', 'Consolas, monospace'), sans: cv('--h-sans', 'Segoe UI, sans-serif') };
  })();
  // diverging fill: gold below zero, cyan above, both fading into the panel surface near zero (|v| / max sets the strength)
  const strength = (v, max) => 0.3 + 0.7 * Math.min(1, Math.abs(v) / (max || 1));
  function divColor(v, max) {
    if (num(v) === null) return P.a(0.12);
    const t = strength(v, max), to = v >= 0 ? P.aRgb : P.gRgb, from = [8, 30, 44];
    return `rgb(${from.map((f, i) => Math.round(f + (to[i] - f) * t)).join(', ')})`;
  }
  // text on a divColor fill: dark on the strong (bright) fills, light on the faint ones
  const divInk = (v, max) => (num(v) !== null && strength(v, max) > 0.62 ? P.base(1) : P.text);
  // a ramp of the accent for categories (sectors): strongest first
  const ramp = (i, n) => P.a(Math.max(0.22, 1 - (i / Math.max(1, n - 1)) * 0.78));
  const AX = () => ({ axisLine: { onZero: false, lineStyle: { color: P.a(0.25) } }, axisTick: { show: false }, axisLabel: { color: P.muted, fontFamily: P.mono, fontSize: 10 }, splitLine: { lineStyle: { color: P.a(0.07) } }, nameTextStyle: { color: P.muted, fontSize: 10 } });
  const baseOpt = () => ({
    backgroundColor: 'transparent', textStyle: { fontFamily: P.sans, color: P.text }, animationDuration: 700, animationDurationUpdate: 400, animationEasing: 'cubicOut',
    tooltip: { confine: true, backgroundColor: P.surf(0.97), borderColor: P.a(0.45), borderWidth: 1, padding: [8, 10], textStyle: { color: P.text, fontSize: 12 }, className: 'ec-tip', transitionDuration: 0.15 },
  });
  const legendOpt = extra => ({ top: 0, right: 0, icon: 'roundRect', itemWidth: 14, itemHeight: 3, itemGap: 16, textStyle: { color: P.muted, fontSize: 11 }, inactiveColor: P.a(0.2), ...extra });

  const charts = new Map();   // host id -> { chart, key }
  function drop(id) { const c = charts.get(id); if (c) { c.ro?.disconnect(); c.chart.dispose(); charts.delete(id); } }
  // draws a chart only when its data changed, so a poll never restarts an animation or closes an open tooltip
  function plot(id, key, build, { empty = null, height = null, on = null } = {}) {
    const host = $(id); if (!host) return;
    if (!EC || empty) {
      drop(id); clear(host); host.classList.add('is-empty'); host.style.height = '';
      host.append(el('div', { class: 'empty-note', text: EC ? empty : 'the chart library did not load' }));
      return;
    }
    host.classList.remove('is-empty');
    if (height) host.style.height = `${height}px`;
    let c = charts.get(id);
    if (!c) {
      clear(host);
      const chart = EC.init(host, null, { renderer: 'canvas' });
      c = { chart, key: null };
      if ('ResizeObserver' in window) { c.ro = new ResizeObserver(() => chart.resize()); c.ro.observe(host); }
      for (const [ev, fn] of Object.entries(on || {})) chart.on(ev, fn);
      charts.set(id, c);
    }
    const k = JSON.stringify(key);
    if (c.key === k) { if (height) c.chart.resize(); return; }
    c.key = k;
    c.chart.setOption(build(host.clientWidth || 600), { notMerge: true });
    if (height) c.chart.resize();
  }
  const markZero = (axis, label = '') => ({ silent: true, symbol: 'none', data: [{ [axis]: 0 }], lineStyle: { color: P.a(0.45), type: 'solid', width: 1 }, label: { show: !!label, formatter: label, color: P.muted, fontSize: 10, position: 'insideStartTop' } });

  // ---------- focus: one held name, picked from any chart or the table ----------
  let focusSym = null, last = null;
  function setFocus(sym) {
    if (!sym || sym === focusSym) return;
    focusSym = sym;
    if (last) { try { drawFocus(last); } catch { /* the next poll redraws */ } }
    document.querySelectorAll('#t-hold tbody tr').forEach(tr => tr.classList.toggle('on', tr.dataset.sym === sym));
    for (const id of ['c-hold-scatter', 'c-pairs']) {
      const c = charts.get(id); if (!c) continue;
      c.chart.dispatchAction({ type: 'downplay', seriesIndex: 0 });
      c.chart.dispatchAction({ type: 'highlight', seriesIndex: 0, name: sym });
    }
  }
  const pickSym = p => { const s = p?.data?.sym; if (s) setFocus(s); };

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

  // daily returns of the account and SPY from the stored curve (each point is change since the first day)
  function dailyOf(pts) {
    const out = [];
    for (let i = 1; i < pts.length; i++) out.push({ day: pts[i].day, acc: (1 + pts[i].account) / (1 + pts[i - 1].account) - 1, spy: (1 + pts[i].spy) / (1 + pts[i - 1].spy) - 1 });
    return out;
  }
  function maxDrawdown(pts) {
    let peak = -Infinity, dd = 0, at = null;
    for (const p of pts) { const v = 1 + p.account; if (v > peak) peak = v; const d = v / peak - 1; if (d < dd) { dd = d; at = p.day; } }
    return { dd, at };
  }

  function equityChart(s, eq) {
    const pts = eq?.points || [];
    $('eq-sub').textContent = pts.length ? `change since ${eq.from} (start ${usd(eq.startEquity)}), end of day, ${pts.length} stored days · drag or scroll to zoom when the record grows` : 'change since the first stored day';
    if (!pts.length) return plot('c-equity', null, null, { empty: s.equity?.error ? `equity record unreadable: ${s.equity.error}` : 'the daily equity record starts after the first close with the sandbox on' });
    const days = pts.map(p => p.day), acc = pts.map(p => p.account * 100), spy = pts.map(p => p.spy * 100), gap = pts.map(p => (p.account - p.spy) * 100);
    const gMax = Math.max(...gap.map(Math.abs), 1e-9), long = pts.length > 20;
    const fmtY = v => `${v > 0 ? '+' : ''}${v.toFixed(Math.abs(v) < 2 ? 1 : 0)}%`;
    plot('c-equity', pts, w => ({
      ...baseOpt(),
      legend: legendOpt({ data: ['Account', 'SPY', 'Gap to SPY'] }),
      axisPointer: { link: [{ xAxisIndex: 'all' }], lineStyle: { color: P.a(0.5), type: 'dashed' }, label: { backgroundColor: P.surf(1), color: P.text, fontFamily: P.mono, fontSize: 10, borderColor: P.a(0.4), borderWidth: 1 } },
      grid: [{ left: 56, right: w < 520 ? 84 : 112, top: 30, bottom: long ? '36%' : '31%' }, { left: 56, right: w < 520 ? 84 : 112, height: '17%', bottom: long ? 46 : 22 }],
      xAxis: [{ type: 'category', data: days, ...AX(), axisLabel: { show: false }, splitLine: { show: false } },
        { type: 'category', gridIndex: 1, data: days, ...AX(), splitLine: { show: false } }],
      yAxis: [{ type: 'value', scale: true, ...AX(), axisLabel: { ...AX().axisLabel, formatter: fmtY }, splitNumber: 4 },
        { type: 'value', gridIndex: 1, ...AX(), splitNumber: 2, name: 'gap, pts', nameLocation: 'middle', nameGap: 42, axisLabel: { ...AX().axisLabel, formatter: v => (v === 0 ? '0' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`) } }],
      dataZoom: long ? [{ type: 'inside', xAxisIndex: [0, 1] }, { type: 'slider', xAxisIndex: [0, 1], height: 14, bottom: 6, borderColor: P.a(0.2), fillerColor: P.a(0.12), handleStyle: { color: P.acc }, textStyle: { color: P.muted, fontSize: 9 }, dataBackground: { lineStyle: { color: P.a(0.4) }, areaStyle: { color: P.a(0.08) } } }] : [],
      tooltip: { ...baseOpt().tooltip, trigger: 'axis', formatter: ps => {
        const i = ps[0]?.dataIndex; const p = pts[i]; if (!p) return null;
        const prev = pts[i - 1], dEq = prev ? p.equity - prev.equity : null;
        return tipNode(p.day, [['Account', pctP(p.account * 100), 'c-acc'], ['SPY', pctP(p.spy * 100), 'ref'], ['Gap to SPY', pts2((p.account - p.spy) * 100), 'box c-soft'], ['Equity', usd(p.equity, true)],
          ['Day change', prev ? `${dEq >= 0 ? '+' : ''}${usd(dEq, true)} (${pct(p.equity / prev.equity - 1, 2, true)})` : 'first day']]);
      } },
      series: [
        { name: 'Account', type: 'line', data: acc, smooth: 0.25, symbol: 'circle', symbolSize: 7, showSymbol: pts.length < 40, z: 4,
          lineStyle: { width: 2.5, color: P.acc, shadowBlur: 10, shadowColor: P.a(0.6) }, itemStyle: { color: P.acc, borderColor: P.base(1), borderWidth: 2 },
          areaStyle: { color: new EC.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: P.a(0.26) }, { offset: 1, color: P.a(0) }]), origin: 'start' },
          endLabel: { show: true, formatter: p => `Account ${fmtY(p.value)}`, color: P.acc, fontFamily: P.mono, fontSize: 11, distance: 8 },
          emphasis: { focus: 'series' }, markLine: markZero('yAxis') },
        { name: 'SPY', type: 'line', data: spy, smooth: 0.25, symbol: 'circle', symbolSize: 6, showSymbol: pts.length < 40,
          lineStyle: { width: 2, color: P.muted, type: [6, 4] }, itemStyle: { color: P.muted, borderColor: P.base(1), borderWidth: 2 },
          endLabel: { show: true, formatter: p => `SPY ${fmtY(p.value)}`, color: P.muted, fontFamily: P.mono, fontSize: 11, distance: 8 }, emphasis: { focus: 'series' } },
        { name: 'Gap to SPY', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, barMaxWidth: 26, itemStyle: { color: P.soft },
          data: gap.map(v => ({ value: v, itemStyle: { color: divColor(v, gMax), borderRadius: v >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3] } })), markLine: markZero('yAxis') },
      ],
    }));
  }

  function overviewRead(s) {
    const eq = ok(s.equity), pts = eq?.points || [], risk = ok(s.risk), mk = ok(s.market), d = ok(s.data) || {}, out = [];
    if (pts.length > 1) {
      const lastP = pts.at(-1), gap = (lastP.account - lastP.spy) * 100, dly = dailyOf(pts), beat = dly.filter(x => x.acc > x.spy).length, dd = maxDrawdown(pts);
      out.push({ tone: gap >= 0 ? 'pos' : 'neg', head: `${gap >= 0 ? 'Ahead of' : 'Behind'} SPY by ${Math.abs(gap).toFixed(2)} pts`, text: `account ${pct(lastP.account, 2, true)}, SPY ${pct(lastP.spy, 2, true)} since ${eq.from}` });
      out.push({ tone: beat * 2 >= dly.length ? 'pos' : 'neg', head: `Beat SPY on ${beat} of ${dly.length} day${dly.length === 1 ? '' : 's'}`, text: dly.length < 20 ? 'too few days to mean anything yet' : '' });
      if (dd.dd < 0) out.push({ tone: dd.dd < -0.05 ? 'warn' : '', head: `Deepest fall from a peak ${pct(dd.dd, 2)}`, text: `on ${dd.at}` });
    }
    if (num(risk?.beta) !== null) out.push({ head: `Beta ${fix(risk.beta, 2)}`, text: `over 252 days, today's weights moved about ${fix(risk.beta, 2)}% for each 1% move in SPY` });
    if (mk?.regime?.volState === 'stressed') out.push({ tone: 'warn', head: 'Market stressed', text: `SPY's 20-day volatility is above ${pct(mk.regime.volPct, 0)} of days since 2019` });
    const cov = d.coverage || {};
    if (cov.of && cov.fresh < cov.of) out.push({ tone: 'warn', head: `${cov.of - cov.fresh} symbol${cov.of - cov.fresh === 1 ? '' : 's'} not fresh`, text: `for ${d.targetSession || DASH}` });
    readout('read-overview', out);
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

    equityChart(s, eq);
    overviewRead(s);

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

  const sectorMap = risk => { const m = new Map(); for (const g of risk?.sectors || []) for (const n of g.names || []) m.set(n, g.name); return m; };
  const flagText = i => (i.kind === 'earnings' ? `reports ${i.day}${i.timing ? ` (${i.timing})` : ''}` : i.kind === 'big day' ? `moved ${pct(i.move, 1, true)} on the last day` : `${pct(i.since, 1, true)} below entry since ${i.entryDay}`);

  function holdingsCharts(s, risk) {
    const hs = risk?.holdings || [], secOf = sectorMap(risk), none = s.risk?.error ? `cannot measure: ${s.risk.error}` : 'no open sandbox position';
    const pMax = Math.max(...hs.map(h => Math.abs(h.pnl || 0)), 1e-9), wMax = Math.max(...hs.map(h => h.weight || 0), 1e-9);
    const holdTip = h => tipNode(h.symbol, [['sector', secOf.get(h.symbol) || DASH], ['weight', pct(h.weight, 1)], ['value', usd(h.value, true)], ['since entry', pct(h.pnl, 2, true)], ['beta', fix(h.beta, 2)], ['entered', h.entryDay || DASH], ['lots', String(h.lots ?? DASH)]]);

    // treemap: area = weight, grouped by sector, colour = since-entry change
    const groups = new Map();
    for (const h of hs) { const g = secOf.get(h.symbol) || 'Unclassified'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(h); }
    const tree = [...groups].map(([g, list]) => ({ name: g, value: list.reduce((a, h) => a + (h.weight || 0), 0), children: list.map(h => ({ name: h.symbol, sym: h.symbol, value: h.weight || 0, pnl: h.pnl, itemStyle: { color: divColor(h.pnl, pMax) }, label: { rich: { s: { color: divInk(h.pnl, pMax) }, p: { color: divInk(h.pnl, pMax) } } } })) })).sort((a, b) => b.value - a.value);
    plot('c-hold-map', hs, () => ({
      ...baseOpt(),
      tooltip: { ...baseOpt().tooltip, formatter: p => { const h = hs.find(x => x.symbol === p.data?.sym); if (h) return holdTip(h); const g = groups.get(p.name); return g ? tipNode(p.name, [['weight', pct(p.value, 1)], ['names', g.map(x => x.symbol).join(', ')]]) : null; } },
      series: [{ type: 'treemap', data: tree, roam: false, nodeClick: false, breadcrumb: { show: false }, top: 4, left: 0, right: 0, bottom: 0, squareRatio: 1.2,
        upperLabel: { show: true, height: 20, color: P.muted, fontSize: 10, fontFamily: P.sans, formatter: p => `${String(p.name).toUpperCase()}  ${pct(p.value, 0)}` },
        label: { show: true, formatter: p => `{s|${p.name}}\n{p|${pct(p.data.pnl, 1, true)}}`, rich: { s: { fontFamily: P.mono, fontSize: 13, lineHeight: 18 }, p: { fontFamily: P.mono, fontSize: 10.5 } } },
        itemStyle: { borderColor: P.base(1) },
        levels: [{ itemStyle: { borderColor: P.base(1), borderWidth: 3, gapWidth: 3 }, upperLabel: { show: false } }, { itemStyle: { borderColor: P.a(0.18), borderWidth: 1, gapWidth: 2 }, upperLabel: { show: true } }, { itemStyle: { borderWidth: 0 } }],
        emphasis: { itemStyle: { borderColor: P.soft, borderWidth: 1 }, upperLabel: { show: true } } }],
    }), { empty: hs.length ? null : none, on: { click: pickSym } });

    // risk map: beta against the change since entry, bubble = weight
    plot('c-hold-scatter', hs, () => ({
      ...baseOpt(),
      grid: { left: 52, right: 24, top: 20, bottom: 36 },
      xAxis: { type: 'value', name: 'beta to SPY', nameLocation: 'middle', nameGap: 24, scale: true, ...AX(), axisLabel: { ...AX().axisLabel, formatter: v => v.toFixed(1) } },
      yAxis: { type: 'value', name: 'since entry', nameLocation: 'middle', nameGap: 38, ...AX(), axisLabel: { ...AX().axisLabel, formatter: v => `${v > 0 ? '+' : ''}${v.toFixed(0)}%` } },
      tooltip: { ...baseOpt().tooltip, formatter: p => { const h = hs.find(x => x.symbol === p.data?.sym); return h ? holdTip(h) : null; } },
      series: [{ type: 'scatter', data: hs.map(h => ({ name: h.symbol, sym: h.symbol, value: [num(h.beta) ?? 0, (h.pnl || 0) * 100, h.weight], itemStyle: { color: divColor(h.pnl, pMax), borderColor: P.a(0.6), borderWidth: 1, shadowBlur: 8, shadowColor: P.a(0.35) } })),
        symbolSize: v => 10 + Math.sqrt((v[2] || 0) / wMax) * 26,
        label: { show: true, formatter: p => p.name, position: 'right', color: P.soft, fontFamily: P.mono, fontSize: 10 }, labelLayout: { hideOverlap: true },
        emphasis: { scale: 1.25, itemStyle: { borderColor: P.text, borderWidth: 2 }, label: { color: P.text } },
        markLine: { silent: true, symbol: 'none', lineStyle: { color: P.a(0.4), type: [4, 3] }, label: { color: P.muted, fontSize: 10 }, data: [{ yAxis: 0, label: { formatter: 'entry price', position: 'insideEndTop' } }, { xAxis: 1, label: { formatter: 'β = 1', position: 'end' } }] } }],
    }), { empty: hs.length ? null : none, on: { click: pickSym } });
  }

  function drawFocus(s) {
    const host = clear($('focus')), risk = ok(s.risk), hs = risk?.holdings || [];
    if (!hs.length) { host.append(el('div', { class: 'empty-note', text: 'click a holding in the map, the risk map, the table or the correlation web to see it here' })); return; }
    if (!hs.some(h => h.symbol === focusSym)) focusSym = [...hs].sort((a, b) => (b.weight || 0) - (a.weight || 0))[0].symbol;
    const h = hs.find(x => x.symbol === focusSym), secOf = sectorMap(risk);
    const partners = (risk.topPairs || []).filter(p => p.a === h.symbol || p.b === h.symbol).map(p => [p.a === h.symbol ? p.b : p.a, p.corr]);
    const flags = (ok(s.watch)?.items || []).filter(i => i.symbol === h.symbol);
    const pick = (ok(s.research)?.latest?.picks || []).find(p => p.symbol === h.symbol);
    const tgt = (ok(s.sandbox)?.lastPlan?.targets || []).find(t => t.symbol === h.symbol);
    const rank = [...hs].sort((a, b) => (b.weight || 0) - (a.weight || 0)).findIndex(x => x.symbol === h.symbol) + 1;
    host.append(...[
      el('div', { class: 'f-head' }, el('span', { class: 'f-sym', text: h.symbol }), el('span', { class: `f-pnl ${tone(h.pnl)}`, text: pct(h.pnl, 2, true) }),
        el('span', { class: 'hud-sub', text: `${secOf.get(h.symbol) || 'sector unknown'} · #${rank} of ${hs.length} by weight · entered ${h.entryDay || DASH}` })),
      el('div', { class: 'stats' }, stat('Weight', pct(h.weight, 1)), stat('Value', usd(h.value, true)), stat('Beta', fix(h.beta, 2), num(h.beta) !== null ? (h.beta < 0.5 ? 'defensive' : h.beta > 1.3 ? 'amplifies SPY' : 'near the market') : ''),
        tgt ? stat('Plan target', pct(tgt.weight, 1), `score ${fix(tgt.score, 2)}`) : null, pick ? stat('Research', `#${pick.rank}`, 'in the latest picks') : null),
      partners.length ? el('div', { class: 'f-line' }, el('span', { class: 'l', text: 'Moves with' }), ...partners.map(([x, c]) => el('button', { class: 'tag', type: 'button', 'data-sym': x, text: `${x} ${fix(c, 2)}` }))) : null,
      flags.length ? el('div', { class: 'f-line' }, el('span', { class: 'l', text: 'Watch' }), ...flags.map(i => el('span', { class: `tag ${i.kind === 'drawdown' ? 'crit' : 'warn'}`, text: flagText(i) }))) : null].filter(Boolean));
  }

  function portfolioRead(s) {
    const risk = ok(s.risk), out = [];
    if (!risk) return readout('read-portfolio', []);
    const hs = risk.holdings || [], top = (risk.sectors || [])[0];
    if (top) out.push({ tone: top.weight > 0.3 ? 'warn' : '', head: `${top.name} is ${pct(top.weight, 0)} of the book`, text: `${top.names.length} name${top.names.length === 1 ? '' : 's'}: ${top.names.join(', ')}` });
    const tight = (risk.topPairs || []).filter(p => p.corr >= 0.8);
    if (tight.length) out.push({ tone: 'warn', head: `${tight.length} pair${tight.length === 1 ? '' : 's'} move almost as one`, text: tight.map(p => `${p.a}/${p.b} ${fix(p.corr, 2)}`).join(' · ') });
    const c = risk.concentration || {};
    if (num(c.effectiveNames) !== null) out.push({ head: `${risk.positions} names act like ${fix(c.effectiveNames, 1)}`, text: 'equal positions, from the weights alone' });
    const below = hs.filter(h => (h.pnl || 0) < 0), worst = [...hs].sort((a, b) => (a.pnl || 0) - (b.pnl || 0))[0];
    if (hs.length) out.push({ tone: below.length * 2 > hs.length ? 'neg' : 'pos', head: `${below.length} of ${hs.length} below entry`, text: worst && worst.pnl < 0 ? `weakest ${worst.symbol} ${pct(worst.pnl, 1, true)}` : '' });
    const t = risk.tilt;
    if (t && num(t.momentum) !== null && num(t.indexMedianMomentum) !== null) out.push({ head: `Momentum tilt ${pct(t.momentum, 0, true)}`, text: `the median index stock: ${pct(t.indexMedianMomentum, 0, true)} (12-1 month)` });
    readout('read-portfolio', out);
  }

  function drawPortfolio(s) {
    const risk = ok(s.risk), sb = ok(s.sandbox);
    const secOf = sectorMap(risk);
    const hs = risk?.holdings || [];
    $('hold-sub').textContent = risk ? `${risk.positions} names, ${risk.lots} lots · ${usd(risk.totalValue, true)} · marked at the ${risk.day} close${risk.leftOut?.length ? ` · ${risk.leftOut.length} without enough history for beta` : ''} · click a name to focus it` : s.risk?.error ? `cannot measure: ${s.risk.error}` : '';
    const wMax = Math.max(...hs.map(h => h.weight || 0), 1e-9), pMax = Math.max(...hs.map(h => Math.abs(h.pnl || 0)), 1e-9);
    const mark = (tr, h) => { tr.dataset.sym = h.symbol; tr.classList.add('pick'); if (h.symbol === focusSym) tr.classList.add('on'); };
    if (hs.length) rows($('t-hold').tBodies[0], hs, h => [td(h.symbol, 'sym'), td(secOf.get(h.symbol) || DASH, 'mut'), td(pct(h.weight, 1), 'n'), barCell(h.weight, wMax, { fmt: () => '' }), td(usd(h.value, true), 'n'), barCell(h.pnl, pMax, { diverging: true, fmt: x => pct(x, 1, true) }), td(fix(h.beta, 2), 'n'), td(h.entryDay || DASH)], '', mark);
    else rows($('t-hold').tBodies[0], sb?.openPositions || [], p => [td(p.symbol, 'sym'), td(DASH), td(DASH, 'n'), td(''), td(DASH, 'n'), td(''), td(DASH, 'n'), td(p.entryDay || DASH)], 'no open sandbox position');
    holdingsCharts(s, risk);
    drawFocus(s);

    // sector mix as a ring, largest first
    const secs = (risk?.sectors || []).filter(g => g.weight > 0);
    plot('c-sectors', secs.map(g => [g.name, g.weight]), () => ({
      ...baseOpt(),
      title: { text: secs[0] ? pct(secs[0].weight, 0) : '', subtext: secs[0] ? secs[0].name : '', left: 'center', top: '36%', textStyle: { color: P.soft, fontFamily: P.mono, fontSize: 20, fontWeight: 'normal' }, subtextStyle: { color: P.muted, fontSize: 10.5 } },
      tooltip: { ...baseOpt().tooltip, formatter: p => tipNode(p.name, [['weight', pct(p.value, 1)], ['names', (secs.find(g => g.name === p.name)?.names || []).join(', ')]]) },
      series: [{ type: 'pie', radius: ['56%', '80%'], center: ['50%', '50%'], avoidLabelOverlap: true, padAngle: 1.5, minAngle: 3,
        itemStyle: { borderColor: P.base(1), borderWidth: 2, borderRadius: 3 },
        label: { show: false }, emphasis: { scale: true, scaleSize: 6, label: { show: false } },
        data: secs.map((g, i) => ({ name: g.name, value: g.weight, itemStyle: { color: i === 0 && g.weight > 0.3 ? P.gold : ramp(i, secs.length) } })) }],
    }), { empty: secs.length ? null : 'no sector list yet' });
    const lg = clear($('sec-legend'));
    secs.forEach((g, i) => { const sw = el('i', { class: 'sw box' }); sw.style.background = i === 0 && g.weight > 0.3 ? P.gold : ramp(i, secs.length); lg.append(el('span', {}, sw, `${g.name} ${pct(g.weight, 0)}`)); });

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

    // correlation web: every held name, sized by weight, grouped by sector; a link for each of the most alike pairs, thicker when closer
    const pairs = risk?.topPairs || [], cats = [...new Set(hs.map(h => secOf.get(h.symbol) || 'Unclassified'))];
    plot('c-pairs', [hs.map(h => [h.symbol, h.weight]), pairs], () => ({
      ...baseOpt(),
      tooltip: { ...baseOpt().tooltip, formatter: p => (p.dataType === 'edge' ? tipNode(`${p.data.source} / ${p.data.target}`, [['60-day correlation', fix(p.data.value, 2)]]) : (() => { const h = hs.find(z => z.symbol === p.data?.sym); return h ? tipNode(h.symbol, [['sector', secOf.get(h.symbol) || DASH], ['weight', pct(h.weight, 1)], ['since entry', pct(h.pnl, 2, true)]]) : null; })()) },
      series: [{ type: 'graph', layout: 'force', roam: true, draggable: true, top: 6, bottom: 6, left: 6, right: 6,
        force: { repulsion: 90, gravity: 0.12, edgeLength: [26, 90], friction: 0.2 },
        categories: cats.map((name, i) => ({ name, itemStyle: { color: ramp(i, cats.length) } })),
        data: hs.map(h => ({ name: h.symbol, sym: h.symbol, category: cats.indexOf(secOf.get(h.symbol) || 'Unclassified'), symbolSize: 12 + Math.sqrt((h.weight || 0) / wMax) * 20, itemStyle: { borderColor: P.base(1), borderWidth: 2, shadowBlur: 10, shadowColor: P.a(0.4) } })),
        links: pairs.map(p => ({ source: p.a, target: p.b, value: p.corr, lineStyle: { width: 1 + Math.max(0, p.corr - 0.5) * 9, opacity: 0.35 + Math.max(0, p.corr - 0.5), color: p.corr >= 0.8 ? P.gold : P.acc, curveness: 0.12 } })),
        label: { show: true, position: 'right', color: P.soft, fontFamily: P.mono, fontSize: 10 },
        emphasis: { focus: 'adjacency', lineStyle: { width: 6 }, label: { color: P.text } } }],
    }), { empty: hs.length > 1 ? null : 'needs two or more names', on: { click: p => { if (p.dataType === 'node') pickSym(p); } } });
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
    portfolioRead(s);
  }

  function marketRead(m) {
    if (!m) return readout('read-market', []);
    const out = [], secs = [...(m.sectors || [])].filter(x => num(x.m1) !== null).sort((a, b) => b.m1 - a.m1);
    if (m.up + m.down) out.push({ tone: m.up >= m.down ? 'pos' : 'neg', head: m.up >= m.down ? `Advancers lead ${m.up} to ${m.down}` : `Decliners lead ${m.down} to ${m.up}`, text: `average member ${pct(m.avgRet, 2, true)} on ${m.day}` });
    if (num(m.above200) !== null) out.push({ tone: m.above200 < 0.4 ? 'warn' : m.above200 > 0.6 ? 'pos' : '', head: `${pct(m.above200, 0)} above their 200-day average`, text: m.above200 < 0.4 ? 'narrow: most members are in their own downtrend' : m.above200 > 0.6 ? 'broad participation' : 'mixed participation' });
    if (m.newLows > 2 * Math.max(1, m.newHighs)) out.push({ tone: 'warn', head: `New lows outnumber highs ${m.newLows} to ${m.newHighs}` });
    else if (m.newHighs > 2 * Math.max(1, m.newLows)) out.push({ tone: 'pos', head: `New highs outnumber lows ${m.newHighs} to ${m.newLows}` });
    if (secs.length > 1) out.push({ head: `Month: ${secs[0].name} ${pct(secs[0].m1, 1, true)}, ${secs.at(-1).name} ${pct(secs.at(-1).m1, 1, true)}`, text: 'best and worst sector, equal weight' });
    if (num(m.spy?.offHigh) !== null && m.spy.offHigh < -0.05) out.push({ tone: m.spy.offHigh < -0.1 ? 'warn' : '', head: `SPY ${pct(m.spy.offHigh, 1)} from its 52-week high` });
    readout('read-market', out);
  }

  function drawMarket(s) {
    const m = ok(s.market), rg = m?.regime;
    $('mkt-sub').textContent = m ? `${m.counted} of ${m.members} S&P 500 and Nasdaq-100 members with a bar on ${m.day}` : s.market?.error ? `cannot read: ${s.market.error}` : 'no bars yet';
    $('regime-label').textContent = rg?.label ? cap(rg.label) : DASH;
    plot('c-regime', rg ? [rg.volPct, rg.day] : null, () => ({
      ...baseOpt(),
      tooltip: { show: false },
      series: [{ type: 'gauge', startAngle: 205, endAngle: -25, min: 0, max: 100, radius: '96%', center: ['50%', '60%'], splitNumber: 5,
        axisLine: { lineStyle: { width: 10, color: [[0.33, P.a(0.65)], [0.8, P.a(0.2)], [1, P.g(0.9)]] } },
        progress: { show: false },
        pointer: { length: '64%', width: 4, itemStyle: { color: P.soft, shadowBlur: 8, shadowColor: P.a(0.6) } }, anchor: { show: true, size: 9, itemStyle: { color: P.soft, borderColor: P.base(1), borderWidth: 2 } },
        axisTick: { distance: -10, length: 4, lineStyle: { color: P.a(0.4), width: 1 } }, splitLine: { distance: -12, length: 12, lineStyle: { color: P.a(0.6), width: 1 } },
        axisLabel: { distance: 16, color: P.muted, fontSize: 9, fontFamily: P.mono },
        title: { offsetCenter: [0, '62%'], color: P.muted, fontSize: 10 },
        detail: { valueAnimation: true, offsetCenter: [0, '30%'], formatter: v => `${v.toFixed(0)}%`, color: rg && rg.volPct > 0.8 ? P.gold : P.text, fontFamily: P.mono, fontSize: 22 },
        data: [{ value: Math.round((rg?.volPct || 0) * 100), name: 'SPY VOLATILITY RANK · CALM < 33 · STRESSED > 80' }] }],
    }), { empty: rg ? null : 'no regime yet' });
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
    const ladder = [['1 day', R.d1], ['5 days', R.d5], ['1 month', R.m1], ['3 months', R.m3], ['6 months', R.m6], ['1 year', R.y1]].filter(([, v]) => num(v) !== null);
    const lMax = Math.max(...ladder.map(([, v]) => Math.abs(v)), 1e-9);
    plot('c-spy', ladder, () => ({
      ...baseOpt(),
      grid: { left: 62, right: 56, top: 4, bottom: 4 },
      xAxis: { type: 'value', show: false, min: -lMax * 100 * 1.05, max: lMax * 100 * 1.05 },
      yAxis: { type: 'category', inverse: true, data: ladder.map(([k]) => k), ...AX(), axisLine: { show: false }, axisLabel: { color: P.text, fontSize: 11, fontFamily: P.sans } },
      tooltip: { ...baseOpt().tooltip, trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: P.a(0.06) } }, formatter: ps => tipNode(`SPY · ${ps[0].name}`, [['return', pctP(ps[0].value)]]) },
      series: [{ type: 'bar', barWidth: 11, data: ladder.map(([, v]) => ({ value: v * 100, itemStyle: { color: divColor(v, lMax), borderRadius: v >= 0 ? [0, 3, 3, 0] : [3, 0, 0, 3] }, label: { position: 'right' } })),
        label: { show: true, formatter: p => pctP(p.value, 1), color: P.soft, fontFamily: P.mono, fontSize: 10.5 }, markLine: markZero('xAxis') }],
    }), { empty: ladder.length ? null : 'no SPY bars' });
    kv($('spy'), spy ? [['From 52w high', pct(spy.offHigh, 1, true), spy.offHigh < -0.1 ? 'warn' : ''], ['Vs 200-day avg', pct(spy.vsAvg200, 1, true), spy.vsAvg200 < 0 ? 'warn' : '']] : []);

    // sectors: a map (month return against the share above the 200-day average, bubble = members) and the table
    const secs = m?.sectors || [], mMax = Math.max(...secs.map(x => Math.abs(x.m1 || 0)), 1e-9), dMax = Math.max(...secs.map(x => Math.abs(x.d1 || 0)), 1e-9), nMax = Math.max(...secs.map(x => x.n || 0), 1);
    rows($('t-sectors').tBodies[0], secs, x => [td(x.name), td(String(x.n), 'n'), td(pct(x.d1, 1, true), `n ${tone(x.d1)}`), barCell(x.m1, mMax, { diverging: true, fmt: v => pct(v, 1, true) }), barCell(x.above200, 1, { fmt: v => pct(v, 0), fillTone: 'mut' })], 'no sector list yet');
    const quad = (text, pos) => ({ type: 'text', ...pos, silent: true, style: { text, fill: P.a(0.35), font: `10px ${P.sans}` } });
    plot('c-sector-map', secs.map(x => [x.name, x.m1, x.above200, x.d1, x.n]), () => ({
      ...baseOpt(),
      grid: { left: 52, right: 28, top: 22, bottom: 40 },
      graphic: [quad('BROAD AND RISING', { right: 34, top: 26 }), quad('BROAD, PULLING BACK', { left: 60, top: 26 }), quad('NARROW AND FALLING', { left: 60, bottom: 46 }), quad('NARROW, BOUNCING', { right: 34, bottom: 46 })],
      xAxis: { type: 'value', name: 'month return', nameLocation: 'middle', nameGap: 26, ...AX(), axisLabel: { ...AX().axisLabel, formatter: v => `${v > 0 ? '+' : ''}${v.toFixed(0)}%` } },
      yAxis: { type: 'value', name: 'above 200-day', nameLocation: 'middle', nameGap: 36, min: 0, max: 100, ...AX(), axisLabel: { ...AX().axisLabel, formatter: v => `${v}%` } },
      tooltip: { ...baseOpt().tooltip, formatter: p => { const x = secs[p.dataIndex]; return x ? tipNode(x.name, [['members', String(x.n)], ['day', pct(x.d1, 2, true)], ['month', pct(x.m1, 2, true)], ['above 200-day', pct(x.above200, 0)]]) : null; } },
      series: [{ type: 'scatter', data: secs.map(x => ({ name: x.name, value: [(x.m1 || 0) * 100, (x.above200 || 0) * 100, x.n], itemStyle: { color: divColor(x.d1, dMax), borderColor: P.a(0.6), borderWidth: 1, shadowBlur: 10, shadowColor: P.a(0.3) } })),
        symbolSize: v => 12 + Math.sqrt((v[2] || 0) / nMax) * 30,
        label: { show: true, position: 'right', formatter: p => p.name, color: P.soft, fontSize: 10.5 }, labelLayout: { hideOverlap: true, moveOverlap: 'shiftY' },
        emphasis: { scale: 1.2, itemStyle: { borderColor: P.text, borderWidth: 2 } },
        markLine: { silent: true, symbol: 'none', lineStyle: { color: P.a(0.35), type: [4, 3] }, label: { show: false }, data: [{ xAxis: 0 }, { yAxis: 50 }] } }],
    }), { empty: secs.length ? null : 'no sector list yet' });

    // movers on one diverging scale: the best on top, the worst at the bottom
    const mv = [...(m?.gainers || []).map(x => ({ ...x })).sort((a, b) => b.d1 - a.d1), ...(m?.losers || []).map(x => ({ ...x })).sort((a, b) => b.d1 - a.d1)];
    const mvMax = Math.max(...mv.map(x => Math.abs(x.d1)), 1e-9);
    plot('c-movers', mv, () => ({
      ...baseOpt(),
      grid: { left: 56, right: 56, top: 4, bottom: 4 },
      xAxis: { type: 'value', show: false, min: -mvMax * 105, max: mvMax * 105 },
      yAxis: { type: 'category', inverse: true, data: mv.map(x => x.symbol), ...AX(), axisLine: { show: false }, axisLabel: { color: P.text, fontFamily: P.mono, fontSize: 11 } },
      tooltip: { ...baseOpt().tooltip, trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: P.a(0.06) } }, formatter: ps => tipNode(ps[0].name, [['last session', pctP(ps[0].value)]]) },
      series: [{ type: 'bar', barWidth: 10, data: mv.map(x => ({ value: x.d1 * 100, itemStyle: { color: divColor(x.d1, mvMax), borderRadius: x.d1 >= 0 ? [0, 3, 3, 0] : [3, 0, 0, 3] }, label: { position: 'right' } })),
        label: { show: true, formatter: p => pctP(p.value, 1), color: P.soft, fontFamily: P.mono, fontSize: 10.5 }, markLine: markZero('xAxis') }],
    }), { empty: mv.length ? null : 'no movers yet', height: Math.max(140, mv.length * 22 + 10) });

    const es = m?.earningsSoon, eh = clear($('earn'));
    $('earn-sub').textContent = es ? `${es.count} members through ${es.until}` : '';
    for (const sym of es?.symbols || []) eh.append(el('span', { class: 'tag', text: sym }));
    if (es && es.count > (es.symbols || []).length) eh.append(el('span', { class: 'tag', text: `+${es.count - es.symbols.length} more` }));
    if (!eh.firstChild) eh.append(el('span', { class: 'empty-note', text: 'none stored' }));

    const r = ok(s.research), picks = r?.latest?.picks || [], sm = r?.summary;
    $('res-sub').textContent = r?.latest ? `${picks.length} picks for ${r.latest.day} (SEC ${r.latest.period || DASH})${sm?.evaluated ? ` · forward test: ${sm.evaluated} reports, mean ${pct(sm.meanExcess, 2, true)} vs SPY, ${pct(sm.share, 0)} beat it` : ' · forward test: no 5-session result yet'} · research only, not evidence of an edge` : 'no research report yet';
    const scMax = Math.max(...picks.map(p => p.score || 0), 1e-9);
    rows($('t-research').tBodies[0], picks, p => [td(String(p.rank), 'n'), td(p.symbol, 'sym'), barCell(p.score, scMax, { fmt: v => fix(v, 2) }), td(pct(p.growth, 1, true), `n ${tone(p.growth)}`), td(pct(p.margin, 1), `n ${tone(p.margin)}`), td(pct(p.mom, 0, true), `n ${tone(p.mom)}`), td(pct(p.vol60, 1), 'n'), td(usd(p.price, true), 'n'), td(p.earnings ? 'soon' : '', p.earnings ? 'neg' : '')], 'no picks yet');
    marketRead(m);
  }

  // forest plot: one row per item, its mean as a dot and its 95% interval as a bar with caps, against SPY at zero; the verdict on the right
  function forestChart(id, items, { fmt = x => pct(x, 2, true), empty = 'nothing yet', verdictW = 150 } = {}) {
    if (!items.length) return plot(id, null, null, { empty });
    const vals = items.flatMap(r => [r.mean, r.lo, r.hi]).filter(v => num(v) !== null).map(v => v * 100);
    let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals); const pad = (hi - lo || 0.2) * 0.1; lo -= pad; hi += pad;
    const colorOf = r => (r.pass ? P.acc : (r.tone || tone(r.mean)) === 'neg' ? P.gold : P.a(0.75));
    plot(id, items.map(r => [r.label, r.mean, r.lo, r.hi, r.verdict]), w => {
      const labelW = Math.min(240, Math.max(110, w * 0.3));
      return {
        ...baseOpt(),
        grid: { left: labelW, right: verdictW, top: 26, bottom: 6 },
        xAxis: { type: 'value', position: 'top', min: lo, max: hi, splitNumber: 4, ...AX(), axisLabel: { ...AX().axisLabel, formatter: v => fmt(v / 100) } },
        yAxis: [
          { type: 'category', inverse: true, data: items.map(r => r.label), ...AX(), splitLine: { show: true, lineStyle: { color: P.a(0.04) } }, axisLabel: { color: P.text, fontFamily: P.sans, fontSize: 11.5, width: labelW - 14, overflow: 'truncate' } },
          { type: 'category', inverse: true, position: 'right', data: items.map(r => r.verdict || ''), axisLine: { show: false }, axisTick: { show: false },
            axisLabel: { fontSize: 10, fontFamily: P.mono, formatter: (v, i) => `{${items[i]?.verdictTone || 'mut'}|${v}}`, rich: { pos: { color: P.acc }, neg: { color: P.gold }, mut: { color: P.muted } } } },
        ],
        tooltip: { ...baseOpt().tooltip, trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: P.a(0.06) } }, formatter: ps => { const r = items[ps[0]?.dataIndex]; return r ? tipNode(r.label, r.tip || [['mean', fmt(r.mean)], ['95% interval', num(r.lo) === null ? DASH : `${fmt(r.lo)} to ${fmt(r.hi)}`]]) : null; } },
        series: [
          // the row layer: a zero-length bar on every row, so hovering any row (even one with no result yet) shows its tooltip
          { type: 'bar', data: items.map(() => 0), barWidth: 1, silent: true, itemStyle: { color: 'transparent' }, markLine: markZero('xAxis', 'SPY') },
          { type: 'custom', data: items.map((r, i) => (num(r.lo) === null || num(r.hi) === null ? null : [r.lo * 100, r.hi * 100, i])).filter(Boolean), encode: { x: [0, 1], y: 2 }, z: 3,
            renderItem: (params, api) => {
              const i = api.value(2), a = api.coord([api.value(0), i]), b = api.coord([api.value(1), i]), r = items[i], c = colorOf(r), h = 5;
              return { type: 'group', children: [
                { type: 'line', shape: { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, style: { stroke: c, lineWidth: r.pass ? 3 : 2, lineCap: 'round', opacity: r.pass ? 1 : 0.8 } },
                { type: 'line', shape: { x1: a[0], y1: a[1] - h, x2: a[0], y2: a[1] + h }, style: { stroke: c, lineWidth: 1.5 } },
                { type: 'line', shape: { x1: b[0], y1: b[1] - h, x2: b[0], y2: b[1] + h }, style: { stroke: c, lineWidth: 1.5 } }] };
            } },
          { type: 'scatter', z: 5, symbolSize: 10, data: items.map((r, i) => (num(r.mean) === null ? null : { value: [r.mean * 100, i], itemStyle: { color: (r.tone || tone(r.mean)) === 'neg' ? P.gold : P.acc, borderColor: P.base(1), borderWidth: 2, shadowBlur: 8, shadowColor: P.a(0.5) } })).filter(Boolean) },
        ],
      };
    }, { height: 40 + items.length * 28 });
  }

  function forwardChart(fw) {
    const withData = fw.filter(r => (r.series || []).length);
    plot('c-forward', withData.map(r => [r.id, r.series]), () => {
      const days = [...new Set(withData.flatMap(r => r.series.map(p => p[0])))].sort();
      return {
        ...baseOpt(),
        legend: legendOpt({ type: 'scroll', pageTextStyle: { color: P.muted }, pageIconColor: P.acc }),
        grid: { left: 52, right: 16, top: 30, bottom: 26 },
        xAxis: { type: 'category', data: days, ...AX(), splitLine: { show: false } },
        yAxis: { type: 'value', scale: true, ...AX(), axisLabel: { ...AX().axisLabel, formatter: v => `${v > 0 ? '+' : ''}${v.toFixed(1)}%` } },
        dataZoom: days.length > 30 ? [{ type: 'inside' }] : [],
        tooltip: { ...baseOpt().tooltip, trigger: 'axis', formatter: ps => tipNode(ps[0]?.axisValue, ps.map(p => [p.seriesName, pctP(p.value, 2)])) },
        series: withData.map((r, i) => ({ name: r.label, type: 'line', smooth: 0.2, showSymbol: days.length < 25, symbolSize: 5, connectNulls: false,
          lineStyle: { width: i === 0 ? 2.5 : 1.5, color: i === 0 ? P.acc : ramp(i, withData.length + 1) }, itemStyle: { color: i === 0 ? P.acc : ramp(i, withData.length + 1) },
          emphasis: { focus: 'series' }, data: days.map(d => { const p = r.series.find(x => x[0] === d); return p && num(p[1]) !== null ? p[1] * 100 : null; }), markLine: i === 0 ? markZero('yAxis') : undefined })),
      };
    }, { empty: withData.length ? null : 'no forward result yet: each one needs 5 sessions after its signal day' });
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
    forestChart('c-score', (sc?.tracks || []).map(t => ({
      label: t.label, mean: t.mean, lo: t.lower95, hi: t.upper95, verdict: `${t.verdict} · ${t.windows ?? 0}/${sc.minWindows}`, verdictTone: VERDICT_TONE[t.verdict] || 'mut', pass: t.verdict === 'beats SPY',
      tip: [['kind', t.kind], ['independent windows', `${t.windows ?? 0} of ${sc.minWindows} needed`], ['days', String(t.days ?? 0)], ['period', t.from ? `${t.from} to ${t.to}` : DASH], ['mean per window', pct(t.mean, 2, true)], ['95% interval', num(t.lower95) === null ? DASH : `${pct(t.lower95, 2, true)} to ${pct(t.upper95, 2, true)}`], ['mean over all days', pct(t.meanAllDays, 2, true)], ['windows beating SPY', pct(t.winShare, 0)],
        ...(t.kind === 'account' ? [['account', pct(t.accountPct, 2, true)], ['SPY', pct(t.spyPct, 2, true)]] : []),
        ...Object.entries(t.byTrend || {}).map(([k, v]) => [`in ${k}`, `${pct(v.mean, 2, true)} (${v.windows}w)`]), ['verdict', t.verdict]],
    })), { verdictW: 150, empty: 'no tracks yet' });

    const fw = Array.isArray(s.forward) ? s.forward : [];
    forwardChart(fw);
    rows($('t-forward').tBodies[0], fw, r => {
      const c = el('td'); c.append(spark((r.series || []).map(p => p[1])));
      return [td(r.label), td(String(r.days), 'n'), td(String(r.names), 'n'), td(pct(r.meanGross, 3, true), `n ${tone(r.meanGross)}`), td(pct(r.meanNet10, 3, true), `n ${tone(r.meanNet10)}`), td(r.winShare === null ? DASH : pct(r.winShare, 0), 'n'), c];
    });
    const bt = Array.isArray(s.backtests) ? s.backtests : [];
    forestChart('c-bt', bt.map(r => ({ label: `${r.variant}${r.period !== 'tuning' ? ` · ${r.period}` : ''}`, mean: r.net10, lo: r.lo, hi: r.hi, pass: r.pass, verdict: r.pass ? 'lower bound > 0' : 'not shown', verdictTone: r.pass ? 'pos' : 'mut',
      tip: [['period', r.period], ['windows', String(r.windows ?? DASH)], ['gross excess', pct(r.grossExcess, 3, true)], ['after 10 bps', pct(r.net10, 3, true)], ['95% interval', `${pct(r.lo, 3, true)} to ${pct(r.hi, 3, true)}`], ['run', r.at ? new Date(r.at).toLocaleString() : DASH]] })), { fmt: x => pct(x, 2, true), verdictW: 112, empty: 'no backtest has finished on this database' });

    const out = [];
    if (sc) {
      const measured = sc.tracks.filter(t => t.verdict !== 'too early'), most = Math.max(0, ...sc.tracks.map(t => t.windows || 0));
      if (!measured.length) out.push({ head: `All ${sc.tracksCount} tracks too early`, text: `the furthest has ${most} of ${sc.minWindows} windows; ${sc.minWindows - most} more need at least ${(sc.minWindows - most) * 5} more sessions` });
      else out.push({ tone: sc.beating.length ? 'pos' : '', head: `${sc.beating.length} of ${measured.length} measured tracks beat SPY`, text: `with ${sc.tracksCount} tracks, one may look good by luck` });
    }
    if (bt.length) { const pass = bt.filter(r => r.pass).length, best = [...bt].filter(r => num(r.net10) !== null).sort((a, b) => b.net10 - a.net10)[0]; out.push({ tone: pass ? 'pos' : '', head: `${pass} of ${bt.length} backtests show a lower bound above zero`, text: best ? `best mean after costs: ${best.variant} ${pct(best.net10, 3, true)} per window` : '' }); }
    readout('read-performance', out);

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
    const b = (sp?.buckets || []).filter(x => num(x.avg) !== null), ref = sp?.assumedBps ?? 10;
    plot('c-spread', [b, ref], () => ({
      ...baseOpt(),
      grid: { left: 48, right: 18, top: 18, bottom: 28 },
      xAxis: { type: 'time', ...AX(), splitLine: { show: false }, axisLabel: { ...AX().axisLabel, formatter: v => hhmm(v) } },
      yAxis: { type: 'value', min: 0, ...AX(), axisLabel: { ...AX().axisLabel, formatter: v => `${v}` }, name: 'bps', nameTextStyle: { color: P.muted, fontSize: 10 } },
      dataZoom: [{ type: 'inside' }],
      tooltip: { ...baseOpt().tooltip, trigger: 'axis', formatter: ps => { const x = b[ps[0]?.dataIndex]; return x ? tipNode(hhmm(x.t), [['average spread', bps(x.avg, 2)], ['assumed', bps(ref, 0)], ...(x.n != null ? [['quotes', String(x.n)]] : [])]) : null; } },
      // (a piecewise visualMap on a time axis throws in ECharts 5.6, so the points above the assumed cost are coloured one by one and the band above it is shaded)
      series: [{ type: 'line', smooth: 0.3, showSymbol: b.length < 40, symbolSize: 6, lineStyle: { width: 2.2, color: P.acc, shadowBlur: 8, shadowColor: P.a(0.5) },
        data: b.map(x => ({ value: [x.t, x.avg], itemStyle: { color: x.avg > ref ? P.gold : P.acc, borderColor: P.base(1), borderWidth: 1.5 } })),
        areaStyle: { color: new EC.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: P.a(0.2) }, { offset: 1, color: P.a(0) }]) },
        markArea: { silent: true, itemStyle: { color: P.g(0.06) }, data: [[{ yAxis: ref }, { yAxis: 'max' }]] },
        markLine: { silent: true, symbol: 'none', data: [{ yAxis: ref }], lineStyle: { color: P.g(0.8), type: [5, 4] }, label: { formatter: `assumed ${ref} bps`, color: P.gold, fontSize: 10, position: 'insideEndTop' } } }],
    }), { empty: b.length ? null : 'no quotes yet today (the sampler runs while the US market is open)' });
    const bl = (id, list) => barList($(id), (list || []).map(r => ({ k: r.symbol, sub: `${r.n}×`, v: r.bps })), { fmt: v => bps(v, 1), empty: 'no quotes today', max: Math.max(...[...(sp?.widest || []), ...(sp?.tightest || [])].map(r => r.bps), 1e-9) });
    bl('b-wide', sp?.widest); bl('b-tight', sp?.tightest);
    rows($('t-quotes').tBodies[0], sp?.latest || [], r => [td(r.symbol, 'sym'), td(fix(r.bid, 2), 'n'), td(fix(r.ask, 2), 'n'), td(fix(r.bps, 2), `n ${r.bps > 10 ? 'neg' : ''}`), td(clock(r.at))], 'no quotes stored');

    const dte = op ? Object.entries(op.byDte || {}) : [];
    plot('c-dte', dte, () => ({
      ...baseOpt(),
      grid: { left: 44, right: 12, top: 18, bottom: 24 },
      xAxis: { type: 'category', data: dte.map(([k2]) => `${k2} d`), ...AX(), splitLine: { show: false } },
      yAxis: { type: 'value', min: 0, ...AX(), axisLabel: { ...AX().axisLabel, formatter: v => `${v}%` } },
      tooltip: { ...baseOpt().tooltip, trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: P.a(0.06) } }, formatter: ps => { const [k2, v] = dte[ps[0].dataIndex]; return tipNode(`${k2} days to expiry`, [['quotes', String(v.samples)], ['median cost', pct(v.medianSpreadPct, 1)], ['median spread', usd(v.medianSpreadAbs, true)]]); } },
      series: [{ type: 'bar', barMaxWidth: 34, data: dte.map(([, v]) => ({ value: (v.medianSpreadPct || 0) * 100, itemStyle: { color: v.medianSpreadPct > 0.1 ? P.gold : P.acc, borderRadius: [3, 3, 0, 0] } })),
        label: { show: true, position: 'top', formatter: p => `${p.value.toFixed(1)}%`, color: P.soft, fontFamily: P.mono, fontSize: 10 },
        markLine: { silent: true, symbol: 'none', data: [{ yAxis: 10 }], lineStyle: { color: P.g(0.6), type: [4, 3] }, label: { formatter: '10%', color: P.gold, fontSize: 9, position: 'insideEndTop' } } }],
    }), { empty: dte.length ? null : 'no option quotes' });
    barList($('b-under'), op ? (op.perUnderlying || []).slice(0, 12).map(v => ({ k: v.underlying, sub: `${v.samples}`, v: v.medianSpreadPct })) : [], { fmt: v => pct(v, 1), empty: 'no option quotes' });

    const out = [];
    if (num(sm.roundTripMedianBps) !== null) out.push({ tone: sm.roundTripMedianBps > ref ? 'warn' : 'pos', head: `Median spread ${bps(sm.roundTripMedianBps)} ${sm.roundTripMedianBps > ref ? 'above' : 'within'} the ${ref} bps the backtests assume`, text: `${sm.samples ?? 0} quotes on ${sp?.day || DASH}` });
    if (b.length > 3) { const peak = b.reduce((a, x) => (x.avg > a.avg ? x : a)); out.push({ head: `Widest at ${hhmm(peak.t)}: ${bps(peak.avg)}`, text: 'spreads are usually widest near the open' }); }
    if (op && num(op.shareOver10Pct) !== null) out.push({ tone: op.shareOver10Pct > 0.25 ? 'warn' : '', head: `${pct(op.shareOver10Pct, 0)} of option quotes cost over 10% round trip`, text: `median ${pct(op.medianSpreadPct, 1)}` });
    readout('read-costs', out);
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
      $('status').textContent = errs.length ? `Drawn with ${errs.length} section error(s): ${errs[0]}` : `updated ${clock(Date.now())} · every ${POLL_MS / 1000} s${EC ? '' : ' · charts unavailable'}`;
    } catch (err) {
      $('engine').textContent = 'ENGINE OFFLINE'; $('engine').className = 'hud-chip crit'; $('live').className = 'hud-dot crit';
      $('status').textContent = `Cannot read the engine: ${String(err.message || err)}. Retrying.`;
      document.querySelectorAll('.hud-reveal:not(.in)').forEach(n => n.classList.add('in'));
    } finally { busy = false; }
  }

  // tabs inside a card and the log filter; a chart that was hidden is resized when its pane shows
  document.querySelectorAll('.tabs').forEach(group => group.addEventListener('click', e => {
    const b = e.target.closest('.tab'); if (!b) return;
    group.querySelectorAll('.tab').forEach(t => { t.classList.toggle('on', t === b); t.setAttribute('aria-selected', String(t === b)); });
    if (b.dataset.tab) {
      const card = group.closest('.card');
      card.querySelectorAll('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== b.dataset.tab; });
      card.querySelectorAll('.ec').forEach(h => charts.get(h.id)?.chart.resize());
    }
    if (b.dataset.level) { evLevel = b.dataset.level; if (last) drawSystem(last); }
  }));
  // focus from the holdings table and from the "moves with" tags
  $('t-hold').addEventListener('click', e => { const tr = e.target.closest('tr[data-sym]'); if (tr) setFocus(tr.dataset.sym); });
  $('focus').addEventListener('click', e => { const b = e.target.closest('[data-sym]'); if (b) setFocus(b.dataset.sym); });
  // the section nav follows the scroll
  const links = [...document.querySelectorAll('.nav a')];
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) links.forEach(a => a.classList.toggle('on', a.dataset.sec === e.target.id)); }, { rootMargin: '-30% 0px -60% 0px' });
    document.querySelectorAll('.sec').forEach(sec => io.observe(sec));
  }

  poll();
  setInterval(poll, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}());
