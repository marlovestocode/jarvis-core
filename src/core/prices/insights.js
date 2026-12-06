'use strict';
// What is worth knowing about a priced list, in a few short lines for the phone and for Jarvis: the trip's cost and how sure it is, which
// store saves money and by how much on the same items, prices that moved, how the owner's prices sit against the area average, what makes
// up most of the cost, and which usual items are due. Only facts from the estimate (book.estimate) and the usual items: nothing guessed.
const usd = n => `$${Number(n).toFixed(2)}`;
const names = a => (a.length <= 2 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

// est: book.estimate(...); usuals: book.usuals(...) for this list (already without the items on it)
function insights(est, { usuals = [] } = {}) {
  const out = [];
  const rows = est.items || [];
  if (!rows.length) return out;

  // 1. the trip: total, and how much of it is real
  const parts = [];
  if (est.estimated) parts.push(`${est.estimated} from the area average`);
  if (est.unknown) parts.push(`${est.unknown} with no price yet`);
  if (est.priced || est.estimated) out.push({ kind: 'total', tone: 'info', text: `About ${usd(est.total)} for ${est.priced + est.estimated} of ${rows.length} items${parts.length ? ` (${parts.join(', ')})` : ''}.` });

  // 2. the cheapest store against the next one, on the items both have a price for
  const stores = (est.stores || []).filter(s => s.priced > 0).map(s => s.store);
  if (stores.length >= 2) {
    let best = null;
    for (let i = 0; i < stores.length; i++) for (let j = i + 1; j < stores.length; j++) {
      const a = stores[i], b = stores[j];
      const both = rows.filter(r => r.at[a] != null && r.at[b] != null);
      if (both.length < 2) continue;
      const ta = both.reduce((s, r) => s + r.at[a], 0), tb = both.reduce((s, r) => s + r.at[b], 0);
      const diff = Math.abs(ta - tb);
      if (!best || diff > best.diff) best = { cheap: ta <= tb ? a : b, dear: ta <= tb ? b : a, diff, n: both.length };
    }
    if (best && best.diff >= 0.5) out.push({ kind: 'save', tone: 'good', text: `${best.cheap} is ${usd(best.diff)} cheaper than ${best.dear} on the ${best.n} items both have.` });
  }
  // buying each item where it is cheapest, against one trip to the cheapest store
  const cheapest = (est.stores || []).find(s => s.store === est.cheapest);
  if (cheapest && stores.length >= 2) {
    const covered = rows.filter(r => r.at[cheapest.store] != null);
    const split = covered.reduce((s, r) => s + r.best.price, 0);
    const gain = cheapest.total - split;
    if (gain >= 1) out.push({ kind: 'split', tone: 'info', text: `Buying each item where it is cheapest saves ${usd(gain)} more than one trip to ${cheapest.store}.` });
  }

  // 3. prices that moved since last time at the same store
  const moved = rows.filter(r => r.change && Math.abs(r.change.pct) >= 5).sort((a, b) => Math.abs(b.change.delta) - Math.abs(a.change.delta)).slice(0, 2);
  for (const r of moved) {
    const up = r.change.delta > 0;
    out.push({ kind: up ? 'up' : 'down', tone: up ? 'warn' : 'good', text: `${r.text} ${up ? 'up' : 'down'} ${usd(Math.abs(r.change.delta))} (${up ? '+' : ''}${r.change.pct}%) at ${r.best.store} since ${new Date(r.change.since + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}.` });
  }

  // 4. the owner's prices against the area average (same unit only matters loosely: shown as a share, on items both have)
  const vs = rows.filter(r => r.best && r.avg && r.avg.price > 0);
  if (vs.length >= 2) {
    const mine = vs.reduce((s, r) => s + r.best.price, 0), area = vs.reduce((s, r) => s + r.avg.price, 0);
    const pct = Math.round(((mine - area) / area) * 100);
    if (Math.abs(pct) >= 3) out.push({ kind: 'avg', tone: pct < 0 ? 'good' : 'warn', text: `You pay ${Math.abs(pct)}% ${pct < 0 ? 'below' : 'above'} the area average on ${vs.length} items.` });
  }

  // 5. what makes up most of the cost
  const priced = rows.map(r => ({ text: r.text, p: r.best ? r.best.price : r.regional ? r.regional.price : 0 })).filter(r => r.p > 0).sort((a, b) => b.p - a.p);
  const sum = priced.reduce((s, r) => s + r.p, 0);
  if (priced.length >= 4 && sum > 0) {
    const top = priced.slice(0, 2), share = Math.round((top.reduce((s, r) => s + r.p, 0) / sum) * 100);
    if (share >= 35) out.push({ kind: 'top', tone: 'info', text: `${names(top.map(r => r.text))} are ${share}% of the cost.` });
  }

  // 6. usual items due that are not on the list
  const due = usuals.filter(u => u.due).map(u => u.name);
  if (due.length) out.push({ kind: 'due', tone: 'info', text: `${due.length} usual item${due.length === 1 ? ' is' : 's are'} due: ${names(due.slice(0, 4))}${due.length > 4 ? ' and more' : ''}.` });

  // 7. old prices
  const old = rows.filter(r => r.best?.old).length;
  if (old) out.push({ kind: 'old', tone: 'muted', text: `${old} price${old === 1 ? ' is' : 's are'} over 60 days old. A new receipt updates them.` });
  if (est.unknown && !est.priced) out.push({ kind: 'start', tone: 'muted', text: 'Scan a receipt to see your own store prices here.' });
  return out;
}

module.exports = { insights };
