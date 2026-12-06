// Grocery prices for the model, on top of the named lists: put the usual items on a list, price a whole list at the usual stores,
// look up what an item costs, and remember a price the user says. All of it reads and writes the local price book
// (src/core/prices); only the optional regional average comes from outside, and only from its cache.
const obj = (properties, required) => ({ type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false });
const usd = n => `$${Number(n).toFixed(2)}`;
const say = a => a.map(x => `"${x}"`).join(', ');
const listName = v => String(v || '').trim() || 'grocery';

function createPriceTools({ prices }) {
  const addUsual = {
    name: 'list_add_usual', risk: 'safe', effect: 'write',
    examples: ['add my usual to the grocery list', 'add the usual stuff to my shopping list', 'put my regulars on the list'],
    hint: 'list_add_usual: "add my usual" puts the items the user buys most (the ones due again first) on a list. Say what it added.',
    description: 'Add the user\'s usual items to a named list (default "grocery"): the ones due to be bought again, or with all=true every regular item.',
    params: obj({ list: { description: 'list name, default "grocery"', type: 'string' }, all: { description: 'true to add every usual item, not only the ones due', type: 'boolean' } }),
    async run({ list, all } = {}) {
      const r = prices.addUsual(listName(list), { all: all === true });
      if (r.none) return 'I don\'t know your usual items yet. Check items off the list on your phone or scan a receipt, and I\'ll learn them.';
      const parts = [];
      if (r.added.length) parts.push(`Added ${r.added.length} usual item${r.added.length === 1 ? '' : 's'} to your ${r.name} list: ${say(r.added)}.`);
      if (r.dupes.length) parts.push(`${say(r.dupes)} ${r.dupes.length === 1 ? 'was' : 'were'} already on it.`);
      if (!r.added.length && !r.dupes.length) parts.push(`Your usual items are already on the ${r.name} list.`);
      return parts.join(' ');
    },
  };

  const listPrice = {
    name: 'list_price', risk: 'safe', effect: 'read',
    examples: ['how much will my grocery list cost', 'where is my shopping list cheapest', 'price my grocery list'],
    hint: 'list_price: what a whole list costs at the user\'s usual stores and which store is cheapest, from their own receipts. Say which prices are estimates.',
    description: 'Estimate what a named list costs (default "grocery") at each of the user\'s usual stores, from the prices on their own receipts.',
    params: obj({ list: { description: 'list name, default "grocery"', type: 'string' } }),
    async run({ list } = {}) {
      const p = prices.priceList(listName(list));
      if (!p) throw new Error(`There is no list called "${listName(list)}"`);
      if (!p.items.length) return `The ${p.name} list is empty.`;
      const out = [];
      if (p.priced || p.estimated) out.push(`Your ${p.name} list comes to about ${usd(p.total)} for ${p.priced + p.estimated} of ${p.items.length} items${p.estimated ? ` (${p.estimated} from the regional average)` : ''}.`);
      else out.push(`I have no prices yet for anything on the ${p.name} list. Scanning a receipt teaches me your prices.`);
      const st = p.stores.filter(s => s.priced);
      if (st.length) out.push(st.map(s => `${s.store} ${usd(s.total)} for ${s.priced} item${s.priced === 1 ? '' : 's'}`).join('; ') + '.');
      if (p.cheapest && st.length > 1) out.push(`${p.cheapest} is cheapest for what I know.`);
      if (p.unknown) out.push(`No price yet for ${say(p.items.filter(i => !i.best && !i.regional).map(i => i.text).slice(0, 6))}.`);
      for (const i of (p.insights || []).filter(x => ['save', 'split', 'up', 'down', 'avg'].includes(x.kind))) out.push(i.text);
      return out.join(' ');
    },
  };

  const priceCheck = {
    name: 'price_check', risk: 'safe', effect: 'read',
    examples: ['how much are eggs at walmart', 'what did I pay for milk', 'where are bananas cheapest'],
    hint: 'price_check: what an item cost the user at each store (their own receipts), or the regional average when they have none. Never invent a price.',
    description: 'Look up what one item cost the user at each store, newest price per store, cheapest first; falls back to the regional average.',
    params: obj({ item: { description: 'the item, e.g. "eggs"', type: 'string' } }, ['item']),
    async run({ item } = {}) {
      const it = String(item || '').trim();
      if (!it) throw new Error('Which item?');
      const known = prices.book.pricesOf(it);
      if (known.length) {
        const day = t => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        return `${it}: ` + known.map(k => `${usd(k.price)} at ${k.store} (${day(k.at)}${k.old ? ', old' : ''})`).join('; ') + '.';
      }
      const r = prices.regionalPrice(it);
      if (r) return `I have no price of yours for ${it}. The South regional average for ${r.what} is ${usd(r.price)} per ${r.unit} (${r.month}).`;
      return `I have no price for ${it} yet. Scan a receipt that has it, or tell me what it cost.`;
    },
  };

  const priceRecord = {
    name: 'price_record', risk: 'safe', effect: 'write',
    examples: ['eggs were 3.29 at heb', 'milk is 3.48 at walmart', 'remember bread costs 2.50 at united'],
    hint: 'price_record: remember a price the user says ("eggs were 3.29 at H-E-B"). Only a price the user gave, never one you guessed.',
    description: 'Remember what an item costs at a store, as the user said it.',
    params: obj({ item: { description: 'the item', type: 'string' }, store: { description: 'the store', type: 'string' }, price: { description: 'price in dollars', type: 'number' } }, ['item', 'store', 'price']),
    async run({ item, store, price } = {}) {
      const r = prices.book.addPrice({ item, store, price });
      const back = prices.book.pricesOf(r.item).find(p => p.store === r.store);
      if (!back || back.price !== r.price) throw new Error('The price did not end up in the price book');
      return `Noted: ${r.item} ${usd(r.price)} at ${r.store}.`;
    },
  };

  return [addUsual, listPrice, priceCheck, priceRecord];
}

module.exports = { createPriceTools };
