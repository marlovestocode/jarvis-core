'use strict';
// The phone server's door (plan docs/superpowers/plans/2026-12-05-phone-app.md, "Unknown devices"). Every request passes here first.
// Who is asking comes from `tailscale serve`: it is the only thing that can reach the server (127.0.0.1), it adds Tailscale-User-Login
// for a device of a tailnet user, strips any copy the client sent, and sends nothing for Funnel (public) or tagged devices.
// So: no login header = not a person's device in the tailnet (Funnel, a tagged node, or a local program) = refused.
// Once a phone is paired, its login is the owner's; any other login is a stranger and is refused, unless admits(id, req) says it is a
// paired resident's own login, or a resident's pair code is live and the request is for pairing (index.js; plan 2026-12-05-phone-resident.md).
// Failures are strikes. 5 strikes in 10 minutes blocks the key for 24 hours; the 3rd block lasts until the owner unblocks it.
// Every refusal is logged and the owner is alerted (at most once per key per 30 minutes, and at every block).
// The stranger only ever gets REFUSAL, fixed text, the same for every reason. Nothing is ever sent towards their device.
const REFUSAL = 'This is a private assistant. This device is not allowed to connect. Please disconnect. Thank you.';
const STRIKES = 5, STRIKE_WINDOW_MS = 10 * 60000, BLOCK_MS = 24 * 3600000, FOREVER_AFTER = 3;
const RATE_PER_MIN = 120;
// The trip globe's map tiles (/api/map) come in bursts of 100+ while you zoom, so they have their own bucket; going over it is answered
// "slow down" (429), never a strike, since a tile asks for nothing secret. Every other door check still runs on them.
const MAP_RATE_PER_MIN = 900;
const ALERT_GAP_MS = 30 * 60000;
const LOG_MAX = 300;

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
// Tailscale addresses: 100.64.0.0/10 and fd7a:115c:a1e0::/48
const TAILNET_IP = /^(100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|fd7a:115c:a1e0:[0-9a-f:]*)$/i;
const LOGIN_RE = /^[^\s<>"']{1,200}$/;

const one = v => (Array.isArray(v) ? v[0] : v);

function createGate({ store, now = Date.now, log = () => {}, alert = () => {}, onAttempt = () => {}, admits = () => false } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.update !== 'function') throw new TypeError('gate needs a store');
  const strikes = new Map();   // key → [t, ...] in the window
  const buckets = new Map();   // key → { n, start }
  const lastAlert = new Map(); // key → t
  const attempts = [];         // newest last, in memory; the store keeps the file copy

  function identify(req) {
    const h = req.headers || {};
    const remote = String(req.socket?.remoteAddress || '');
    const xff = String(one(h['x-forwarded-for']) || '').split(',')[0].trim();
    const rawLogin = one(h['tailscale-user-login']);
    const login = typeof rawLogin === 'string' && LOGIN_RE.test(rawLogin) ? rawLogin : null;
    const ip = TAILNET_IP.test(xff) ? xff : null;
    const key = ip || (login ? `login:${login}` : `addr:${remote || 'unknown'}`);
    return { key, ip, login, local: LOOPBACK.has(remote), name: typeof one(h['tailscale-user-name']) === 'string' ? String(one(h['tailscale-user-name'])).slice(0, 80) : null };
  }

  function blockOf(key) {
    const b = store.get().blocked?.[key];
    if (!b) return null;
    if (b.until !== null && b.until <= now()) return null;
    return b;
  }

  function record(id, why, extra = {}) {
    const entry = { t: now(), key: id.key, login: id.login, why, ...extra };
    attempts.push(entry);
    if (attempts.length > LOG_MAX) attempts.shift();
    try { onAttempt(entry); } catch { /* the log file is best effort */ }
    return entry;
  }

  function maybeAlert(id, text, force = false) {
    if (!force && lastAlert.has(id.key) && now() - lastAlert.get(id.key) < ALERT_GAP_MS) return;
    lastAlert.set(id.key, now());
    try { alert(text); } catch (err) { log(`phone: alert failed: ${err.message}`); }
  }

  const who = id => (id.login ? `${id.login}${id.ip ? ` (${id.ip})` : ''}` : id.ip || 'an unknown device');

  // a failed attempt: counted, logged, maybe blocked, the owner told
  function strike(id, why) {
    const t = now();
    const list = (strikes.get(id.key) || []).filter(x => t - x < STRIKE_WINDOW_MS);
    list.push(t);
    strikes.set(id.key, list);
    record(id, why);
    log(`phone: refused ${who(id)}: ${why}`);
    if (list.length >= STRIKES) {
      strikes.delete(id.key);
      let count = 0, forever = false;
      store.update(s => {
        const prev = s.blocked?.[id.key];
        count = (prev?.count || 0) + 1;
        forever = count >= FOREVER_AFTER;
        s.blocked = { ...(s.blocked || {}), [id.key]: { until: forever ? null : t + BLOCK_MS, count, reason: why, login: id.login, at: t } };
      });
      record(id, forever ? 'blocked until you unblock it' : 'blocked for 24 hours');
      maybeAlert(id, `Jarvis phone access: blocked ${who(id)} ${forever ? 'until you unblock it' : 'for 24 hours'} after repeated failed attempts (${why}).`, true);
    } else {
      maybeAlert(id, `Jarvis phone access: an unknown or unpaired device tried to connect: ${who(id)} (${why}). It was refused.`);
    }
  }

  function rateOk(key, limit = RATE_PER_MIN) {
    const t = now();
    const b = buckets.get(key);
    if (!b || t - b.start >= 60000) { buckets.set(key, { n: 1, start: t }); return true; }
    b.n += 1;
    return b.n <= limit;
  }

  // The door check for every request. { ok: true, id } or { ok: false, id } (send REFUSAL, 403).
  // { tiles: true } for /api/map: its own per-minute bucket, and over it { ok: false, slow: true } with no strike.
  // paired(id): true when the request carries a live session of a paired phone. Such a phone going over the limit is answered
  // { slow: true } (429) too: its own bursts (resume refresh, widgets, a busy screen) once struck it 5 times in a second and blocked the
  // owner's phone for 24 hours (2026-12-06, perf audit #2). A caller without a live session still gets a strike, as before.
  function check(req, { tiles = false, paired = () => false } = {}) {
    const id = identify(req);
    if (!id.local) { strike(id, 'did not come through tailscale serve'); return { ok: false, id }; }
    if (blockOf(id.key)) { record(id, 'blocked'); return { ok: false, id }; }
    if (tiles) { if (!rateOk(`${id.key}#map`, MAP_RATE_PER_MIN)) return { ok: false, id, slow: true }; }
    else if (!rateOk(id.key)) {
      if (id.login && paired(id) === true) {
        if (buckets.get(id.key)?.n === RATE_PER_MIN + 1) record(id, 'over the rate limit (paired: slowed, not a strike)');   // one line per minute, not per request
        return { ok: false, id, slow: true };
      }
      strike(id, 'too many requests'); return { ok: false, id };
    }
    if (!id.login) { strike(id, 'no tailnet identity (Funnel, a tagged device, or not via tailscale serve)'); return { ok: false, id }; }
    const owner = store.get().ownerLogin;
    if (owner && id.login !== owner && admits(id, req) !== true) { strike(id, 'not the owner\'s Tailscale account'); return { ok: false, id }; }
    return { ok: true, id };
  }

  function unblock(key) {
    let had = false;
    store.update(s => { if (s.blocked && s.blocked[key]) { had = true; const { [key]: _gone, ...rest } = s.blocked; s.blocked = rest; } });
    strikes.delete(key);
    return had;
  }

  function blocked() {
    const b = store.get().blocked || {};
    return Object.entries(b).filter(([k]) => blockOf(k)).map(([key, v]) => ({ key, ...v }));
  }

  return { check, strike, record, identify, unblock, blocked, attempts: () => attempts.slice().reverse() };
}

module.exports = { createGate, REFUSAL, STRIKES, STRIKE_WINDOW_MS, BLOCK_MS, FOREVER_AFTER, RATE_PER_MIN, MAP_RATE_PER_MIN, TAILNET_IP };
