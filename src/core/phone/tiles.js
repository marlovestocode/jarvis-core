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
  const cache = new Map();   // kind → { at, value }
  const inflight = new Map();

  const turnCtx = () => ({ turn: { speaker: 'remote', source: 'phone', tainted: true } });

  async function load(kind) {
    const k = KINDS[kind];
    let timer;
    try {
      const r = await Promise.race([
        Promise.resolve().then(() => tools.run(k.tool, { ...k.args }, turnCtx())),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timed out')), TIMEOUT_MS); }),
      ]);
      const text = String(r?.text ?? '').trim().slice(0, TEXT_MAX);
      return { kind, ok: !!r?.ok, text: r?.ok ? text : 'Not available right now.', at: now() };
    } catch (err) {
      log(`phone: tile ${kind} failed: ${String(err?.message || err).slice(0, 120)}`);
      return { kind, ok: false, text: 'Not available right now.', at: now() };
    } finally { clearTimeout(timer); }
  }

  async function get(kind) {
    if (!Object.hasOwn(KINDS, kind)) return null;
    const c = cache.get(kind);
    if (c && now() - c.at < KINDS[kind].ttlMs) return c.value;
    if (inflight.has(kind)) return inflight.get(kind);
    const p = load(kind).then(v => { if (v.ok) cache.set(kind, { at: now(), value: v }); inflight.delete(kind); return v; });
    inflight.set(kind, p);
    return p;
  }

  return { get, kinds: () => Object.keys(KINDS) };
}

module.exports = { createTiles, KINDS };
