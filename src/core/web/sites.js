// Per-site lists for the web tools (search plan option B, owner OK 2026-12-08). Edit here; matched on the site name and its subdomains.
//   SKIP    never opened: pages behind a login wall or with no readable text for a plain fetch (their snippets can still be used)
//   PREFER  a small ranking boost: reference and primary sources
const SKIP = Object.freeze(['facebook.com', 'instagram.com', 'tiktok.com', 'x.com', 'twitter.com', 'linkedin.com', 'pinterest.com', 'threads.net', 'snapchat.com']);
const PREFER = Object.freeze(['wikipedia.org', 'britannica.com', 'nasa.gov', 'nih.gov', 'cdc.gov', 'who.int', 'un.org', 'europa.eu', 'nature.com', 'science.org', 'reuters.com', 'apnews.com', 'bbc.co.uk', 'bbc.com', 'npr.org', 'developer.mozilla.org', 'nodejs.org', 'python.org']);

const matches = (host, list) => { const h = String(host || '').toLowerCase().replace(/^www\./, ''); return list.some(d => h === d || h.endsWith('.' + d)); };
// .gov, .edu, .mil and their country forms count as primary sources too
const isPreferred = host => matches(host, PREFER) || /\.(?:gov|edu|mil)(?:\.[a-z]{2})?$|\.ac\.[a-z]{2}$/i.test(String(host || ''));
const isSkipped = host => matches(host, SKIP);

module.exports = { SKIP, PREFER, isPreferred, isSkipped };
