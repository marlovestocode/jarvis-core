'use strict';
// The price book: what the owner bought, where, and for how much. Kept in one local JSON file (<data>/prices.json), written only here,
// atomically (temp file + rename). Grocery prices only: this has nothing to do with StockMan (owner decision 2026-12-05).
// Three ways in, all the owner's own doing: a confirmed receipt (exact prices at one store), a list item checked off on the phone
// (bought, no price), and a price the owner says ("eggs were 3.29 at H-E-B"). Nothing here goes online.
// Out: the last price of an item at each store, the owner's usual stores, the usual items of a list (and which are due again),
// name suggestions while typing, and an estimate of a whole list at each usual store.
const fs = require('node:fs');
const path = require('node:path');

const DAY = 86400000;
const MAX_ITEMS = 2000, MAX_BUYS = 120, MAX_VISITS = 200, MAX_RECEIPTS = 400, MAX_LINES = 80, MAX_NAME = 80;
const OLD_DAYS = 60;          // a price older than this is shown as old
const USUAL_DAYS = 180;       // the window for "what do I usually buy"
const STORE_DAYS = 120;       // the window for "where do I usually shop"

const clean = (s, n = MAX_NAME) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().replace(/\s+/g, ' ').slice(0, n);
// One key per item: lower case, no quantities or sizes, no punctuation, a simple singular. "2 x Bananas (lb)" and "banana" meet.
const UNIT = '(?:lbs?|oz|ct|pk|pack|gal|gallon|qt|pt|l|ml|kg|g|doz|dozen|ea|each|count)';
function itemKey(s) {
  let t = clean(s).toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(new RegExp(`\\b\\d+(?:\\.\\d+)?\\s*${UNIT}\\b`, 'g'), ' ')
    .replace(/^\s*\d+\s*x?\s+(?=[a-z])/, ' ')
    .replace(/[^a-z0-9%&' ]+/g, ' ').replace(/'/g, '')
    .replace(/\s+/g, ' ').trim();
  t = t.split(' ').map(w => (w.length > 3 && /[^s]s$/.test(w) && !/(?:ss|us|is)$/.test(w) ? w.replace(/(?:ies)$/, 'y').replace(/(?:ches|shes|xes|oes)$/, m => m.slice(0, -2)).replace(/s$/, '') : w)).join(' ');
  return t.slice(0, MAX_NAME);
}
const storeKey = s => clean(s).toLowerCase().replace(/[^a-z0-9&]+/g, ' ').replace(/\b(?:store|supermarket|supercenter|inc|llc|#?\d{2,})\b/g, ' ').replace(/\s+/g, ' ').trim();
const money = v => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) && n > 0 && n < 10000 ? Math.round(n * 100) / 100 : null; };
const dayOf = t => new Date(t).toISOString().slice(0, 10);

function createPriceBook({ file, log = () => {}, now = () => Date.now() }) {
  let data = null;
  function load() {
    if (data) return data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') log('prices unreadable, starting empty:', err.message); data = null; }
    if (!data || typeof data !== 'object') data = {};
    data.items ||= {}; data.stores ||= {}; data.aliases ||= {}; data.receipts ||= []; data.storePins ||= {};
    return data;
  }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  }

  function itemFor(name) {
    const d = load(), k = itemKey(name);
    if (!k) return null;
    if (!d.items[k]) {
      if (Object.keys(d.items).length >= MAX_ITEMS) throw new Error(`The price book holds ${MAX_ITEMS} items at most`);
      d.items[k] = { name: clean(name), buys: [] };
    }
    return d.items[k];
  }
  function storeFor(name) {
    const d = load(), k = storeKey(name);
    if (!k) return null;
    d.stores[k] ||= { name: clean(name, 40), visits: [] };
    return { key: k, s: d.stores[k] };
  }
  const push = (arr, v, max) => { arr.push(v); if (arr.length > max) arr.splice(0, arr.length - max); };

  // The best known match for some text: the same key, else the known item whose words all appear in it (the longest wins),
  // so "2% milk" finds "milk" and "organic bananas" finds "banana".
  function match(text) {
    const d = load(), k = itemKey(text);
    if (!k) return null;
    if (d.items[k]) return k;
    const words = new Set(k.split(' '));
    let best = null;
    for (const key of Object.keys(d.items)) {
      const kw = key.split(' ');
      if (kw.every(w => words.has(w)) && (!best || key.length > best.length)) best = key;
    }
    return best;
  }

  // ---------- in ----------
  // A receipt the owner confirmed on the phone. lines: [{ text (as printed), name (what it is), price, qty }].
  function addReceipt({ store, date, lines, list = 'grocery' } = {}) {
    const st = storeFor(store);
    if (!st) throw new Error('Which store is the receipt from?');
    const at = Number.isFinite(Date.parse(date)) && Date.parse(date) <= now() + DAY ? Date.parse(date) : now();
    const kept = [];
    for (const l of (Array.isArray(lines) ? lines : []).slice(0, MAX_LINES)) {
      const name = clean(l?.name || l?.text), price = money(l?.price);
      if (!name || price === null) continue;
      const qty = Math.min(99, Math.max(1, Math.round(Number(l?.qty) || 1)));
      kept.push({ name, price, qty, text: clean(l?.text || '', 60) });
    }
    if (!kept.length) throw new Error('The receipt has no lines with a price');
    const d = load();
    const id = `r${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    for (const l of kept) {
      const it = itemFor(l.name);
      if (!it) continue;
      push(it.buys, { at, store: st.key, price: Math.round((l.price / l.qty) * 100) / 100, qty: l.qty, src: 'receipt', rid: id, list: clean(list, 40).toLowerCase() }, MAX_BUYS);
      // the printed line ("GV WHL MLK GAL") is remembered for this store, so the next receipt guesses it right
      if (l.text && itemKey(l.text) !== itemKey(l.name)) d.aliases[`${st.key}|${l.text.toLowerCase()}`] = itemKey(l.name);
    }
    push(st.s.visits, at, MAX_VISITS);
    push(d.receipts, { id, at, store: st.key, lines: kept.length, total: Math.round(kept.reduce((a, l) => a + l.price, 0) * 100) / 100 }, MAX_RECEIPTS);
    save();
    return { id, store: st.s.name, date: dayOf(at), lines: kept.length, total: d.receipts[d.receipts.length - 1].total };
  }

  // Take back a receipt saved by mistake: its prices and its visit go.
  function removeReceipt(id) {
    const d = load(), r = d.receipts.find(x => x.id === id);
    if (!r) return { found: false };
    for (const it of Object.values(d.items)) it.buys = it.buys.filter(b => b.rid !== id);
    for (const [k, it] of Object.entries(d.items)) if (!it.buys.length) delete d.items[k];
    const s = d.stores[r.store];
    if (s) { const i = s.visits.lastIndexOf(r.at); if (i >= 0) s.visits.splice(i, 1); }
    d.receipts = d.receipts.filter(x => x.id !== id);
    save();
    return { found: true, store: s?.name || r.store, date: dayOf(r.at) };
  }

  // An item checked off a list on the phone: bought, price unknown. It counts toward "my usual".
  function addBought(list, text) {
    const it = itemFor(text);
    if (!it) return false;
    push(it.buys, { at: now(), src: 'check', list: clean(list, 40).toLowerCase() }, MAX_BUYS);
    save();
    return true;
  }

  // A price the owner said or typed.
  function addPrice({ item, store, price } = {}) {
    const p = money(price);
    if (p === null) throw new Error('What did it cost?');
    const st = storeFor(store);
    if (!st) throw new Error('At which store?');
    const it = itemFor(item);
    if (!it) throw new Error('Which item?');
    push(it.buys, { at: now(), store: st.key, price: p, src: 'said' }, MAX_BUYS);
    save();
    return { item: it.name, store: st.s.name, price: p };
  }

  // pin: always count it as a usual store; hide: never; null: back to automatic
  function pinStore(name, how) {
    const st = storeFor(name);
    if (!st) throw new Error('Which store?');
    if (how === 'pin' || how === 'hide') load().storePins[st.key] = how; else delete load().storePins[st.key];
    save();
    return { store: st.s.name, pin: how || null };
  }

  // ---------- out ----------
  const storeName = k => load().stores[k]?.name || k;

  // The printed line's item at this store, if it was confirmed before.
  function guess(store, text) {
    const d = load(), k = d.aliases[`${storeKey(store)}|${clean(text, 60).toLowerCase()}`];
    return k && d.items[k] ? d.items[k].name : null;
  }

  // The newest price at each store for some text: [{ store, price, at, old }], cheapest first.
  function pricesOf(text) {
    const k = match(text);
    if (!k) return [];
    const last = new Map();
    for (const b of load().items[k].buys) if (b.price != null && b.store && (!last.has(b.store) || b.at >= last.get(b.store).at)) last.set(b.store, b);
    return [...last.values()].map(b => ({ store: storeName(b.store), price: b.price, at: b.at, old: now() - b.at > OLD_DAYS * DAY })).sort((a, b) => a.price - b.price);
  }

  // How the newest price at a store moved from the one before it there: { delta, pct, since } or null.
  function changeAt(text, store) {
    const k = match(text);
    if (!k) return null;
    const sk = Object.keys(load().stores).find(x => storeName(x) === store) || storeKey(store);
    const at = load().items[k].buys.filter(b => b.price != null && b.store === sk).sort((a, b) => a.at - b.at);
    // the last two prices on different days (two lines of one receipt are one price)
    const last = at[at.length - 1];
    const prev = [...at].reverse().find(b => dayOf(b.at) !== dayOf(last?.at));
    if (!last || !prev || prev.price === last.price) return null;
    const delta = Math.round((last.price - prev.price) * 100) / 100;
    return { delta, pct: Math.round((delta / prev.price) * 100), since: dayOf(prev.at) };
  }

  function history(text) {
    const k = match(text);
    if (!k) return null;
    const it = load().items[k];
    return { name: it.name, buys: it.buys.filter(b => b.price != null).slice(-30).reverse().map(b => ({ store: storeName(b.store), price: b.price, date: dayOf(b.at) })) };
  }

  // Usual stores: visits in the last STORE_DAYS, pinned ones always, hidden ones never; most visits first.
  function usualStores(limit = 4) {
    const d = load(), since = now() - STORE_DAYS * DAY;
    return Object.entries(d.stores)
      .filter(([k]) => d.storePins[k] !== 'hide')
      .map(([k, s]) => ({ key: k, name: s.name, visits: s.visits.filter(t => t >= since).length, pinned: d.storePins[k] === 'pin' }))
      .filter(s => s.pinned || s.visits > 0)
      .sort((a, b) => (b.pinned - a.pinned) || (b.visits - a.visits))
      .slice(0, limit);
  }

  // What the owner buys most for a list, and which of it is due again (it has been about as long as they usually wait between buys).
  // A buy on a receipt counts for every list; a check-off counts for its own list.
  function usuals(list = 'grocery', { exclude = [], limit = 16 } = {}) {
    const d = load(), since = now() - USUAL_DAYS * DAY, ln = clean(list, 40).toLowerCase();
    const skip = new Set(exclude.map(x => match(x) || itemKey(x)));
    const out = [];
    for (const [k, it] of Object.entries(d.items)) {
      if (skip.has(k)) continue;
      // one buy per day at most, so a receipt and a check-off of the same trip count once
      const days = [...new Set(it.buys.filter(b => b.at >= since && (b.src === 'receipt' || b.src === 'said' || b.list === ln)).map(b => dayOf(b.at)))].sort();
      if (!days.length) continue;
      const times = days.map(x => Date.parse(x));
      const last = times[times.length - 1];
      const gap = times.length > 1 ? (last - times[0]) / (times.length - 1) : null;
      const due = gap !== null && now() - last >= gap * 0.85;
      const best = pricesOf(it.name)[0] || null;
      out.push({ name: it.name, count: days.length, lastAt: last, everyDays: gap === null ? null : Math.round(gap / DAY), due, price: best ? best.price : null, store: best ? best.store : null });
    }
    return out.sort((a, b) => (b.due - a.due) || (b.count - a.count) || (b.lastAt - a.lastAt)).slice(0, limit);
  }

  // Names to finish what is being typed: known items that start with it (then contain it), most bought first.
  function suggest(prefix, limit = 6) {
    const p = itemKey(prefix);
    if (!p) return [];
    const all = Object.entries(load().items).map(([k, it]) => ({ k, name: it.name, n: it.buys.length }));
    const starts = all.filter(x => x.k.startsWith(p)), has = all.filter(x => !x.k.startsWith(p) && x.k.includes(p));
    return [...starts.sort((a, b) => b.n - a.n), ...has.sort((a, b) => b.n - a.n)].slice(0, limit).map(x => x.name);
  }

  // A whole list priced: each item's cheapest known price (or the regional average from `regional(text)`, or nothing), and the total
  // at each usual store. A store's total counts only items with a price there; `missing` says how many it lacks.
  // Each row: best (cheapest known), at (price per store), regional (the fallback, only when nothing is known), avg (the regional
  // average even when a price is known, to compare against) and change (how the best store's price moved since the price before).
  function estimate(items, { regional = () => null } = {}) {
    const stores = usualStores(4);
    const rows = items.map(text => {
      const known = pricesOf(text);
      const avg = regional(text);
      const best = known[0] || null;
      return { text, best, at: Object.fromEntries(known.map(p => [p.store, p.price])), regional: known.length ? null : avg, avg, change: best ? changeAt(text, best.store) : null };
    });
    const totals = stores.map(s => {
      let total = 0, priced = 0;
      for (const r of rows) { const p = r.at[s.name]; if (p != null) { total += p; priced++; } }
      return { store: s.name, total: Math.round(total * 100) / 100, priced, missing: rows.length - priced };
    });
    // cheapest: among the stores that price the most items, the lowest total
    const most = Math.max(0, ...totals.map(t => t.priced));
    const cheapest = most ? totals.filter(t => t.priced === most).sort((a, b) => a.total - b.total)[0].store : null;
    let total = 0, priced = 0, estimated = 0;
    for (const r of rows) {
      if (r.best) { total += r.best.price; priced++; } else if (r.regional) { total += r.regional.price; estimated++; }
    }
    return { items: rows, stores: totals, cheapest, total: Math.round(total * 100) / 100, priced, estimated, unknown: rows.length - priced - estimated };
  }

  const receipts = (n = 10) => load().receipts.slice(-n).reverse().map(r => ({ id: r.id, store: storeName(r.store), date: dayOf(r.at), lines: r.lines, total: r.total }));

  return { addReceipt, removeReceipt, addBought, addPrice, pinStore, guess, pricesOf, history, usualStores, usuals, suggest, estimate, receipts, match };
}

module.exports = { createPriceBook, itemKey, storeKey, money, OLD_DAYS };
