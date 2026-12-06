const test = require('node:test');
const assert = require('node:assert/strict');
const { newsSections, SECTIONS, getHeadlines } = require('../src/core/knowledge/news');

test('news sections use only the hosts of the configured feeds (no new site), Top is the feeds themselves', () => {
  const secs = newsSections(['https://feeds.npr.org/1001/rss.xml']);
  assert.deepEqual(secs.find(s => s.name === 'Top').feeds, ['https://feeds.npr.org/1001/rss.xml']);
  for (const s of secs) for (const u of s.feeds) assert.equal(new URL(u).hostname, 'feeds.npr.org', u);
  assert.ok(secs.some(s => s.name === 'World') && !secs.some(s => s.feeds.length === 0));
  assert.deepEqual(newsSections([]), []);
  // a configured CBS home page reads its RSS in Top
  assert.deepEqual(newsSections(['https://www.cbsnews.com/']).find(s => s.name === 'Top').feeds, ['https://www.cbsnews.com/latest/rss/main']);
  for (const [, list] of SECTIONS) for (const u of list) assert.ok(u.startsWith('https://'), u);
});

test('getHeadlines: cap lets the phone ask for more than the tool\'s 20', async () => {
  const rss = n => `<rss><channel><title>T</title>${Array.from({ length: n }, (_, i) => `<item><title>Story ${i}</title><link>https://x/${i}</link></item>`).join('')}</channel></rss>`;
  const fetcher = { getText: async () => ({ data: rss(50), ageMs: 0 }) };
  assert.equal((await getHeadlines(fetcher, { feeds: ['https://feeds.npr.org/a'], count: 40 })).items.length, 20);
  assert.equal((await getHeadlines(fetcher, { feeds: ['https://feeds.npr.org/a'], count: 40, cap: 40 })).items.length, 40);
});
