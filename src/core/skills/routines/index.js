// Saved routines: only the polite close a running routine uses (routine_close, token-gated). No triggers: no turn
// loads it for the model, and the routines themselves run through the fast path (core/routines/skill.js).
const { createPcTools } = require('../../tools/pc');
const { createRoutineClose } = require('../../routines/close-tool');
const { own } = require('../util');

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'run game mode',
  'undo game mode',
  'start movie mode',
  'run focus routine',
  'turn on work mode',
  'end game mode',
  'run my night routine',
  'undo the last routine',
];

function createGroup({ pc, media, routines } = {}) {
  if (!pc || !routines?.tokens) return null;
  const helpers = createPcTools({ ...pc, media }).helpers;
  const close = createRoutineClose({ ...helpers, host: pc.host, tokens: routines.tokens });
  return { id: 'routines', phrasings: PHRASINGS, label: 'saved routines', triggers: [], tools: [own(close, [], {})] };
}

module.exports = { createGroup };
