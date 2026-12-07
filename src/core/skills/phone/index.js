// The owner's phone app: lines Jarvis puts on its Home weather card (phone/glance.js). Only there when the phone is set up in main.js.
const { createPhoneCardTools } = require('../../tools/phone-card');
const { own } = require('../util');

function createGroup({ phoneGlance } = {}) {
  if (!phoneGlance) return null;
  return { id: 'phone', label: "The phone app's weather card: put short lines on it or clear them", triggers: [
    { re: /\b(?:phone|weather|home) card\b|\b(?:put|show|pin|write) .{1,60} on (?:my |the )?phone\b/i, w: 3 },
    { words: ['card'], w: 1 },
  ], tools: createPhoneCardTools({ glance: phoneGlance }).map(t => own(t)) };
}

module.exports = { createGroup };
