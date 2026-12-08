const { createLyricsTools } = require('../../tools/lyrics');
const { own } = require('../util');

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'lyrics for this song',
  'what song goes never gonna give you up',
  'show me the words',
  'what are the lyrics to Bohemian Rhapsody',
  'which song has this line',
  'find the song with these words',
  'sing me the lyrics',
  'what does the chorus say',
];

function createGroup({ lyrics } = {}) {
  const tools = lyrics ? createLyricsTools({ lyrics }) : [];
  return { id: 'lyrics', phrasings: PHRASINGS, label: 'Song lyrics, and finding a song from a line', triggers: [
    { re: /\b(?:find|get|show|what are) the (?:words|lyrics) (?:to|of|for)\b/i, w: 3 },
    { words: ['lyrics', 'lyric'], w: 3 },
    { re: /\b(?:what|which) (?:song|track) (?:goes|says|has)\b/i, w: 3 },
    { re: /\b(?:next|following) line\b/i, w: 2 },
  ], tools: tools.map(t => own(t, [], { untrusted: true })) };
}

module.exports = { createGroup };
