// The user's named lists: grocery, todo and so on. Stored locally (src/core/lists/store.js); clearing one asks first.
// With the price book (src/core/prices): "add my usual", what a list costs, and item prices from the user's own receipts.
const { createListTools } = require('../../tools/lists');
const { createPriceTools } = require('../../tools/prices');
const { own } = require('../util');

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'add milk to my grocery list',
  'what\'s on my todo list',
  'remove bread from the list',
  'show my shopping list',
  'put batteries on the list',
  'make a new packing list',
  'cross off laundry',
  'read me my to do list',
];

function createGroup({ lists, prices, pc } = {}) {
  if (!lists) return null;
  return { id: 'lists', phrasings: PHRASINGS, label: 'Named lists: grocery, todo, shopping', triggers: [
    { re: /\b(?:grocery|shopping|todo|to-do|to do|packing) list\b|\b(?:add|put) .{1,60} (?:to|on|onto) (?:my |the )?[\w' -]{1,30} list\b|\b(?:what(?:'s| is)|show|read)(?: me)? (?:on |in )?(?:my |the )[\w' -]{1,30} list\b|\bmy lists\b/i, w: 3 },
    { re: /\b(?:add|put|get)\b.{0,20}\b(?:my|the) usuals?\b|\bmy (?:usual|regular) (?:stuff|items|groceries)\b|\bmy regulars\b/i, w: 3 },
    { re: /\bwhat did i pay for\b|\bhow much (?:are|is|were|was|do|does) [\w' ]{2,30} (?:at|from) [\w&' -]{2,30}|\bwhere (?:is|are) [\w' ]{2,30} cheap(?:er|est)\b|\bcheapest store\b|\b(?:price|cost) (?:of|for) (?:my|the) [\w' -]{1,30} list\b|\breceipts?\b/i, w: 3 },
    { re: /\b\w[\w' ]{1,30} (?:was|were|is|are|cost|costs) \$?\d+(?:\.\d{2})? (?:at|from) [\w&' -]{2,30}$/i, w: 3 },
    { words: ['list', 'lists', 'price', 'prices', 'groceries'], w: 1 },
  ], tools: [...createListTools({ lists, confirm: pc?.confirm || null }), ...(prices ? createPriceTools({ prices }) : [])].map(t => own(t)) };
}

module.exports = { createGroup };
