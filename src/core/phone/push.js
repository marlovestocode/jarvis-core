'use strict';
// Push alerts for the phone app (plan docs/superpowers/plans/2026-12-05-phone-app.md, Phase 3). Android Chrome delivers web push only
// through Google (FCM), so the ping carries NO text at all: an empty Web Push message (RFC 8030) signed with this PC's VAPID key (RFC 8292).
// The phone shows "Jarvis has something for you"; the words stay on the PC until the unlocked app fetches them over Tailscale (/api/inbox).
// Google sees: that a ping went to this phone, when, and this PC's VAPID public key. No text, no names, no location.
//   createPush({ file, fetch, allowed, now, log })
//     allowed(url)   → { ok, reason } the network policy (source 'phone', switch online.phone, OFF by default)
//     publicKey()    → the VAPID public key, base64url (65-byte uncompressed P-256 point), made once and kept in `file`
//     subscribe(deviceId, endpoint) → { ok, why }   only https://fcm.googleapis.com/... is accepted (the push service Chrome uses)
//     unsubscribe(deviceId), forget(keepIds)        a removed device's address goes with it
//     ping()         → Promise<{ sent, failed }>    at most one ping a minute; a 404/410 answer drops that address
// The VAPID private key is a secret: it stays in `file` (written owner-only where the OS allows) and is never logged or sent.
const crypto = require('node:crypto');
const fs = require('node:fs');

const PUSH_HOSTS = Object.freeze(['fcm.googleapis.com']);
const SUBJECT = 'mailto:jarvis-phone@example.invalid';   // RFC 8292 asks for a contact; a fixed placeholder, so nothing personal goes out
const MIN_GAP_MS = 60000;
const TTL_S = 4 * 3600;   // an alert older than this is not worth waking the phone for

const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function endpointOk(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return false;
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !PUSH_HOSTS.includes(u.hostname)) return false;
  // the host as written, not normalised into an allowed one
  if (endpoint.slice(8).split(/[/?#]/)[0] !== u.hostname) return false;
  return /^\/(fcm\/send|wp)\/[A-Za-z0-9_:%.-]{20,}$/.test(u.pathname) && !u.search && !u.hash;
}

// a VAPID token: ES256 JWT for the push service's origin, valid 12 h (the RFC allows at most 24 h)
function vapidHeader({ endpoint, privateKey, publicKey, now }) {
  const aud = new URL(endpoint).origin;
  const head = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64url(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: SUBJECT }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64url(sig)}, k=${publicKey}`;
}

function createPush({
  file, fetch: doFetch = (...a) => globalThis.fetch(...a), allowed = () => ({ ok: false, reason: 'no policy' }), now = Date.now, log = () => {},
  sleep = ms => new Promise(res => { const t = setTimeout(res, ms); t.unref?.(); }),
}) {
  let state = null;   // { vapid: { publicKey, privateJwk }, subs: { [deviceId]: { endpoint, at } } }
  let lastPing = 0, pending = null;

  function load() {
    if (state) return state;
    try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { state = null; }
    if (!state?.vapid?.publicKey || !state?.vapid?.privateJwk) {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65);
      state = { vapid: { publicKey: b64url(raw), privateJwk: privateKey.export({ format: 'jwk' }) }, subs: state?.subs || {} };
      save();
    }
    if (!state.subs || typeof state.subs !== 'object') state.subs = {};
    return state;
  }
  function save() {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  function subscribe(deviceId, endpoint) {
    if (!endpointOk(endpoint)) return { ok: false, why: 'that push address is not accepted (only Chrome\'s fcm.googleapis.com)' };
    load().subs[String(deviceId)] = { endpoint, at: now() };
    save();
    return { ok: true };
  }
  function unsubscribe(deviceId) {
    const s = load();
    if (!s.subs[deviceId]) return false;
    delete s.subs[deviceId];
    save();
    return true;
  }
  // keep only the addresses of devices still paired
  function forget(keepIds) {
    const s = load(), keep = new Set(keepIds.map(String));
    let n = 0;
    for (const id of Object.keys(s.subs)) if (!keep.has(id)) { delete s.subs[id]; n++; }
    if (n) save();
    return n;
  }

  async function sendAll(only = null) {
    const s = load();
    const privateKey = crypto.createPrivateKey({ key: s.vapid.privateJwk, format: 'jwk' });
    let sent = 0, failed = 0, dropped = false;
    for (const [id, sub] of Object.entries(s.subs)) {
      if (only && !only.has(id)) continue;
      const ok = allowed(sub.endpoint);
      if (!ok.ok) { log(`phone push: not sent (${ok.reason})`); failed++; continue; }
      try {
        const r = await doFetch(sub.endpoint, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
          headers: { TTL: String(TTL_S), Urgency: 'high', 'Content-Length': '0', Authorization: vapidHeader({ endpoint: sub.endpoint, privateKey, publicKey: s.vapid.publicKey, now: now() }) },
        });
        if (r.status === 404 || r.status === 410) { delete s.subs[id]; dropped = true; log('phone push: an expired push address was dropped'); failed++; }
        else if (r.ok) sent++;
        else { failed++; log(`phone push: HTTP ${r.status}`); }
      } catch (err) { failed++; log(`phone push: failed (${String(err?.message || err).slice(0, 80)})`); }
    }
    if (dropped) save();
    return { sent, failed };
  }

  // coalesced: several alerts inside a minute wake the phone once. ping(ids) wakes only those devices (one person's phones);
  // ping() wakes every subscribed phone. The targets of pings that wait together are joined.
  let want = null;   // null = nobody yet, 'all', or a Set of device ids
  function ping(ids = null) {
    if (!Object.keys(load().subs).length) return Promise.resolve({ sent: 0, failed: 0 });
    if (ids === null) want = 'all';
    else if (want !== 'all') { want = want || new Set(); for (const i of ids) want.add(String(i)); }
    if (pending) return pending;
    const wait = Math.max(0, lastPing + MIN_GAP_MS - now());
    pending = sleep(wait)
      .then(() => { lastPing = now(); const only = want === 'all' ? null : want; want = null; return only && !only.size ? { sent: 0, failed: 0 } : sendAll(only); })
      .finally(() => { pending = null; });
    return pending;
  }

  return {
    publicKey: () => load().vapid.publicKey,
    subscribe, unsubscribe, forget, ping,
    enabled: () => allowed('https://fcm.googleapis.com/').ok === true,
    count: () => Object.keys(load().subs).length,
  };
}

// What Jarvis has for the phone: kept in memory only (a restart empties it), the newest 30, a day at most. Each item is handed to each paired
// device once: take(deviceId) returns what that device has not had and marks it, so a second phone still gets what the first one read.
// take() with no device id (tests only; the server always passes one) hands everything over and clears. The caps are what bounds the list.
function createInbox({ now = Date.now, max = 30, maxAgeMs = 24 * 3600 * 1000 } = {}) {
  let items = [];   // { text, kind, at, seen: Set of device ids }
  const waiters = new Set();   // the native app's open waits (wait()), woken by the next add
  const live = () => { items = items.filter(i => now() - i.at < maxAgeMs); return items; };
  return {
    add(text, kind = 'info') {
      const t = String(text || '').trim().slice(0, 500);
      if (!t) return false;
      items.push({ text: t, kind: String(kind).slice(0, 20), at: now(), seen: new Set() });
      items = live().slice(-max);
      for (const w of waiters) w();
      return true;
    },
    // resolves when something is added or after ms, whichever is first
    wait(ms) {
      return new Promise(resolve => {
        const done = () => { clearTimeout(timer); waiters.delete(done); resolve(); };
        const timer = setTimeout(done, ms);
        waiters.add(done);
      });
    },
    take(deviceId = null) {
      const fresh = live().filter(i => deviceId == null || !i.seen.has(String(deviceId)));
      if (deviceId == null) items = []; else for (const i of fresh) i.seen.add(String(deviceId));
      return fresh.map(({ text, kind, at }) => ({ text, kind, at }));
    },
    // how many items this device has not had (all of them without an id); kind: only items of that kind
    size: (deviceId = null, kind = null) => live().filter(i => (deviceId == null || !i.seen.has(String(deviceId))) && (kind == null || i.kind === kind)).length,
  };
}

module.exports = { createPush, createInbox, endpointOk, vapidHeader, PUSH_HOSTS, SUBJECT };
