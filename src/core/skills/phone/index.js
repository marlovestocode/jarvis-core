// The owner's phone app: lines Jarvis puts on its Home weather card (phone/glance.js). Only there when the phone is set up in main.js.
const { createPhoneCardTools } = require('../../tools/phone-card');
const { own } = require('../util');

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'put leave by 5 on my phone card',
  'clear my phone card',
  'put a note on my phone',
  'show buy milk on my phone widget',
  'write on my phone screen',
  'update my phone card',
  'remove the text from my phone',
  'send a line to the phone card',
];

function createGroup({ phoneGlance } = {}) {
  if (!phoneGlance) return null;
  return { id: 'phone', phrasings: PHRASINGS, label: "The phone app's weather card: put short lines on it or clear them", triggers: [
    { re: /\b(?:phone|weather|home) card\b|\b(?:put|show|pin|write) .{1,60} on (?:my |the )?phone\b/i, w: 3 },
    { words: ['card'], w: 1 },
  ], tools: createPhoneCardTools({ glance: phoneGlance }).map(t => own(t)) };
}

module.exports = { createGroup };
