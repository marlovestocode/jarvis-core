const { createMemoryTools } = require('../../tools/memory');
const { own } = require('../util');

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'remember my wifi password is in the drawer',
  'my favorite color is blue',
  'forget my birthday',
  'what\'s my dog\'s name',
  'do you remember what I told you about my car',
  'note that I\'m allergic to peanuts',
  'what did we talk about yesterday',
  'what have I told you about my mom',
];

function createGroup({ memory, chats, cortex, getConfig } = {}) {
  const tools = memory ? createMemoryTools({ memory, chats, cortex, getConfig }) : [];
  return { id: 'memory', phrasings: PHRASINGS, label: 'Remember and forget facts about the user; recall past chats', triggers: [
    { words: ['remember', 'forget', 'my name is', 'call me'], w: 3 },
    { words: ['did we talk', 'we discussed', 'what do you know about', 'remember about'], w: 3 },
    { re: /\b(?:transcripts?|chat (?:history|logs?)|(?:past|previous|earlier|old) (?:chats?|conversations?))\b/i, w: 3 },
    { re: /\b(?:note|keep in mind|don'?t forget) that\b|\bwhat (?:have|did) i (?:told|tell|said|say) you\b|\bwhat do you (?:know|remember) about\b/i, w: 3 },
    { re: /\b(?:list|show|read)(?: me)?(?: all| everything)?(?: of)? (?:my|your|the) (?:memories|saved (?:facts|memories|memory)|memory)\b|\bwhat (?:do you|have you) (?:remember|saved|stored)(?: about me)?\b|\beverything you (?:have|'ve) saved\b/i, w: 3 },
    // "can you remove X from your memory", "clean your memory" (not "memory usage", which is the PC's RAM)
    { re: /\b(?:forget|remove|delete|erase|wipe|clean|clear|drop)\b[^.?!]{0,60}\bmemor(?:y|ies)\b/i, w: 3 },
  ], tools: tools.map(t => own(t)) };
}

module.exports = { createGroup };
