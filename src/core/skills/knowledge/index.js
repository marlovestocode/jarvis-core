const { createKnowledgeTools } = require('../../tools/knowledge');
const { FACT, GLOBE } = require('../../brain/router');
const { own } = require('../util');

const ALIASES = {
  get_weather: ['weather'],
  news_headlines: ['get_news'],
  lookup_knowledge: ['wikipedia', 'search'],
};

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'what\'s the weather tomorrow',
  'is it going to be cold tonight',
  'latest news',
  'what was the score of the Mavericks game',
  'who invented the telephone',
  'how tall is Mount Everest',
  'what\'s the forecast this weekend',
  'tell me about the Roman empire',
];

function createGroup({ fetcher, kiwix, getConfig, bus, wallpaperClients, homeWatch } = {}) {
  const tools = fetcher ? createKnowledgeTools({ fetcher, kiwix, getConfig, bus, wallpaperClients, homeWatch }) : [];
  // online lookups can be switched off; the offline library still answers facts when it is installed
  const status = () => (getConfig?.()?.online?.enabled !== false ? { ok: true, detail: 'online lookups on' } : kiwix?.available?.() === true ? { ok: true, detail: 'online lookups off, offline library only' } : { ok: false, detail: 'online lookups are off and there is no offline library' });
  return { status, id: 'knowledge', phrasings: PHRASINGS, label: 'Facts, Wikipedia, weather, news and sports scores', triggers: [
    { re: /\b(?:(?:storm|severe|tornado|flood|heat|winter|weather) (?:warnings?|alerts?|watch(?:es)?|advisor(?:y|ies))|(?:is|are) (?:a |any )?(?:storms?|severe weather|tornado(?:es)?) (?:coming|heading|on the way|approaching)|how (?:hot|cold|warm) is it|is it (?:hot|cold|warm|freezing) (?:out|outside))\b/i, w: 3 },
    { words: ['weather', 'forecast', 'rain', 'snow', 'news', 'headlines', 'score', 'scores', 'standings'], w: 3 },
    { re: GLOBE, w: 3 },   // moving the desktop globe: globe_focus is in this group
    { re: FACT, w: 1 },   // a bare question word is not enough on its own: no match falls back to knowledge anyway
  ], tools: tools.map(t => own(t, ALIASES[t.name] || [], { untrusted: t.name !== 'globe_focus' })) };
}

module.exports = { createGroup };
