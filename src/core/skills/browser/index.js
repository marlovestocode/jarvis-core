// Browser tabs, pages, downloads, history and bookmarks through the JARVIS Chrome extension. The group exists when
// the extension link does; the tools themselves refuse while config.browser.enabled is off (the default) or the
// extension is not connected (see tools/browser.js).
const { createBrowserTools } = require('../../tools/browser');
const { own } = require('../util');

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'what tabs do I have open',
  'read this page',
  'search my history for pizza',
  'close the youtube tab',
  'open my bookmarks',
  'what\'s this article about',
  'find the tab with my email',
  'show recent downloads',
];

function createGroup({ browserLink, getConfig = () => ({}), pc } = {}) {
  if (!browserLink) return null;
  return {
    id: 'browser', phrasings: PHRASINGS,
    label: 'Browser tabs, page text, downloads, history, bookmarks (Chrome extension)',
    triggers: [
      { re: /\b(?:search|check|look (?:through|in)) my (?:browser |browsing )?history\b/i, w: 3 },
      { words: ['tab', 'tabs'], w: 5 },
      { words: ['browser', 'chrome tab', 'bookmark', 'bookmarks', 'browsing history'], w: 3 },
      { re: /\b(?:browser|chrome|recent|latest) downloads\b|\bdownload(?:ed)? history\b|\bwhat did i download\b/i, w: 3 },   // "downloads" alone is the folder
      { re: /\b(?:this|the|that) page\b|\bopen\b.*\b(?:website|site|web ?page)\b/i, w: 3 },
    ],
    status: () => (!getConfig()?.browser?.enabled ? { ok: false, detail: 'off in settings' } : browserLink.connected ? { ok: true, detail: 'extension connected' } : { ok: false, detail: 'Chrome extension not connected' }),
    tools: createBrowserTools({ link: browserLink, getConfig, confirm: pc?.confirm || null }).map(t => own(t)),
  };
}

module.exports = { createGroup };
