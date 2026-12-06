'use strict';
// Grocery prices joined to the named lists: the price book (book.js), the regional fallback (regional.js) and the list store, as one
// service for the list tools and the phone app. Separate from StockMan (owner decision 2026-12-05): no finance source, no StockMan data.
const path = require('node:path');
const { createPriceBook, itemKey } = require('./book');
const { createRegional } = require('./regional');
const { insights } = require('./insights');

function createPrices({ dataDir, lists, fetcher = null, getConfig = () => ({}), log = () => {}, now }) {
  const book = createPriceBook({ file: path.join(dataDir, 'prices.json'), log, now });
  const regional = createRegional({ fetcher, file: path.join(dataDir, 'cache', 'bls-prices.json'), itemKey, log, now });
  // the fallback is used only while its switch is on (online.prices, off by default); the fetcher's policy checks the same switch
  const online = () => { const o = getConfig()?.online || {}; return o.enabled !== false && o.prices === true; };
  const regionalPrice = text => (online() ? regional.price(text, { allowed: online }) : null);

  // A list with a price on every item it can: { name, items, stores, cheapest, total, priced, estimated, unknown, insights }.
  // insights: the few facts worth showing about it (insights.js).
  function priceList(name) {
    const l = lists.get(name);
    if (!l) return null;
    const est = book.estimate(l.items, { regional: regionalPrice });
    return { name: l.name, ...est, insights: insights(est, { usuals: book.usuals(l.name, { exclude: l.items }) }) };
  }

  // Put the usual items on a list: the ones due again, or (all / nothing due) the most bought. Returns what lists.add says.
  function addUsual(name = 'grocery', { all = false, limit = 12 } = {}) {
    const on = lists.get(name)?.items || [];
    const u = book.usuals(name, { exclude: on, limit: 40 });
    const pick = (all ? u : u.filter(x => x.due)).slice(0, limit);
    const chosen = pick.length ? pick : u.slice(0, Math.min(limit, 8));
    if (!chosen.length) return { name, added: [], dupes: [], total: on.length, none: true };
    return { ...lists.add(name, chosen.map(x => x.name)), due: pick.length > 0 && !all };
  }

  // A list item checked off on the phone: it leaves the list and counts as bought.
  function checkOff(name, item) {
    const r = lists.remove(name, item);
    if (r.removed?.length) { try { book.addBought(name, r.removed[0]); } catch (err) { log('prices: bought not recorded:', err.message); } }
    return r;
  }

  return { book, regional, online, regionalPrice, priceList, addUsual, checkOff };
}

module.exports = { createPrices };
