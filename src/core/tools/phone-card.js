'use strict';
// phone_card: Jarvis puts a few short lines on the phone's Home weather card (owner-approved 2026-12-05). The lines live in memory
// (phone/glance.js) and reach the phone with its next weather read. It writes only to that card, never to the PC or the internet.
// needsClean: text from a page, file or message must not end up on the owner's card on a tainted turn. Not on the remote list (it writes).
const { sayTime } = require('../timers/parse');

function createPhoneCardTools({ glance, now = Date.now }) {
  return [{
    name: 'phone_card', risk: 'safe', effect: 'write', needsClean: true, reversible: true,
    examples: ['put leave by 5 on my phone card', 'show the rain timing on my phone', 'clear my phone card'],
    hint: 'phone_card: up to 4 short lines (about 40 characters each) shown first on the weather card of the owner\'s phone app; clear: true removes them.',
    description: "Put up to 4 short lines on the weather card of the owner's phone app, shown first for a while (default 2 hours), or clear them.",
    params: { type: 'object', properties: {
      lines: { description: 'the lines to show, most important first, each a short phrase like "Leave by 5 to beat the rain"', type: 'array', items: { type: 'string' } },
      minutes: { description: 'how long to show them, default 120, at most 1440', type: 'number' },
      clear: { description: 'true to remove the lines', type: 'boolean' },
    }, additionalProperties: false },
    async run({ lines, minutes, clear } = {}) {
      if (clear === true) return glance.clear() ? 'Cleared the lines on your phone card.' : 'Your phone card had no lines of mine.';
      const r = glance.set(lines, minutes);
      return `Your phone card shows ${r.lines.map(l => `"${l}"`).join(', ')} until ${sayTime(r.until, now())}.`;
    },
  }];
}

module.exports = { createPhoneCardTools };
