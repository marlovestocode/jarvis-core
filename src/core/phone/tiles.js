'use strict';
// Data for the phone app's home tiles (plan docs/superpowers/plans/2026-12-05-phone-app.md, round 2). A fixed table: a tile kind names
// one read-only tool and its arguments; nothing from the phone picks a tool. Each run goes through the tool registry as a 'remote' turn,
// so the same REMOTE_TOOLS default-deny applies as for a phone chat message. Results are cached a minute so a dashboard that refreshes
// does not hammer anything. The text is trimmed; the phone shows it as text only.
const KINDS = Object.freeze({
  weather: { tool: 'get_weather', args: {}, ttlMs: 10 * 60000 },
  alerts: { tool: 'weather_alerts', args: {}, ttlMs: 5 * 60000 },
  news: { tool: 'news_headlines', args: { count: 3 }, ttlMs: 15 * 60000 },
  lists: { tool: 'list_show', args: {}, ttlMs: 60000 },
  pc: { tool: 'get_system_stats', args: {}, ttlMs: 30000 },
  jarvis: { tool: 'jarvis_status', args: {}, ttlMs: 60000 },
});
const TEXT_MAX = 1200;
const TIMEOUT_MS = 10000;

function createTiles({ tools, now = Date.now, log = () => {} }) {
  if (!tools || typeof tools.run !== 'function') throw new TypeError('tiles need the tool registry');
  const cache = new Map();   // person:kind → { at, value }  (a resident's tiles are her own: plan 2026-12-05-phone-resident.md)
  const inflight = new Map();

  // the owner's phone runs as a 'remote' turn; a resident's as a 'household' turn bound to her own stores (registry.js)
  const turnCtx = person => ({ turn: person === 'owner' ? { speaker: 'remote', source: 'phone', tainted: true } : { speaker: 'household', person, source: 'phone', tainted: true } });

  async function load(kind, person) {
    const k = KINDS[kind];
    let timer;
    try {
      const r = await Promise.race([
        Promise.resolve().then(() => tools.run(k.tool, { ...k.args }, turnCtx(person))),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timed out')), TIMEOUT_MS); }),
      ]);
      const text = String(r?.text ?? '').trim().slice(0, TEXT_MAX);
      return { kind, ok: !!r?.ok, text: r?.ok ? text : 'Not available right now.', at: now() };
    } catch (err) {
      log(`phone: tile ${kind} failed: ${String(err?.message || err).slice(0, 120)}`);
      return { kind, ok: false, text: 'Not available right now.', at: now() };
    } finally { clearTimeout(timer); }
  }

  // get(kind, device?): a device without the resident role is the owner's
  async function get(kind, device = null) {
    if (!Object.hasOwn(KINDS, kind)) return null;
    const person = device?.role === 'resident' && device.person ? device.person : 'owner';
    const key = `${person}:${kind}`;
    const c = cache.get(key);
    if (c && now() - c.at < KINDS[kind].ttlMs) return c.value;
    if (inflight.has(key)) return inflight.get(key);
    const p = load(kind, person).then(v => { if (v.ok) cache.set(key, { at: now(), value: v }); inflight.delete(key); return v; });
    inflight.set(key, p);
    return p;
  }

  return { get, kinds: () => Object.keys(KINDS) };
}

module.exports = { createTiles, KINDS };
