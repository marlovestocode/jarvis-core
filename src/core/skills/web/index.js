const { createWebTools } = require('../../tools/web');
const { createResearch } = require('../../web/research');
const { own } = require('../util');

const ALIASES = {
  web_search: ['search_web', 'internet_search', 'google', 'search_internet', 'browse_web', 'duckduckgo'],
  web_research: ['research_web', 'research_online', 'deep_search', 'web_lookup'],
  web_open: ['open_page', 'read_webpage', 'fetch_url', 'open_url', 'read_url', 'visit_page'],
};

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'search the web for node 22 release notes',
  'look this up online',
  'search for the best budget laptops',
  'what does the internet say about this',
  'find articles about solar panels',
  'google the opening hours of Target',
  'web search for python tutorials',
  'research electric cars online',
  'explain how black holes evaporate',
  'tell me about the latest AI research',
  'look into the news about the new tax bill',
  'what\'s the deal with quantum computing lately',
  'dig into what happened with the election',
  'research the theory of relativity for me',
];

function createGroup({ web, getConfig, webEmbed = null } = {}) {
  // webEmbed: the memory system's local embedder (nomic on CPU), used to rank results and passages; missing or slow → keyword ranking
  const research = web ? createResearch({ web, embed: webEmbed }) : null;
  const tools = web ? createWebTools({ web, research }) : [];
  const status = () => (web?.enabled() ? { ok: true, detail: 'web search on' } : { ok: false, detail: 'web search is off in settings' });
  return {
    status,
    id: 'web', phrasings: PHRASINGS,
    label: 'Search the web and read the pages it finds',
    triggers: [
      { re: /\b(?:search|google|look|browse|find)\b.{0,40}\b(?:web|online|internet)\b|\b(?:web|internet|online) search\b|\bsearch (?:for|up)\b|\bgoogle\b|\bduckduckgo\b|\blook (?:it |that |this )?up\b/i, w: 3 },
      { words: ['latest', 'recent', 'breaking', 'trending', 'release date', 'reviews', 'price of', 'how much does', 'who won', 'is it true'], w: 1 },
    ],
    tools: tools.map(t => own(t, ALIASES[t.name] || [], { untrusted: true })),
  };
}

module.exports = { createGroup };
