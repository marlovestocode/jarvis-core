'use strict';
// Pairing, unlocking and sessions for the phone app (plan docs/superpowers/plans/2026-12-05-phone-app.md, locks 3 and 4).
//   1. The owner presses "New pair code" on the PC (Settings → PHONE). An 8-character code, good for 5 minutes and one use.
//   2. The phone sends the code; the PC answers a WebAuthn create challenge. The phone makes a passkey (fingerprint or PIN).
//   3. The PC checks it (webauthn.js) and saves the public key. The first pairing also fixes the owner's Tailscale login.
//   4. Every app open: the PC sends a get challenge, the phone signs it after the fingerprint/PIN, the PC answers a session token.
//      The token lives in the phone's memory only (never stored), lasts 15 idle minutes, 12 hours at most. Closing the app locks it.
// The native Android app pairs and unlocks the same way with its own Keystore keys instead of a passkey (native.js); its devices are
// { kind: 'native', spki, widgetSpki } and have no credId, so the passkey steps never match them.
// Unpairing a device deletes its key and ends its sessions at once.
const crypto = require('node:crypto');
const { isIP } = require('node:net');
const { verifyRegistration, verifyAssertion, b64u } = require('./webauthn');
const native = require('./native');

const CODE_TTL_MS = 5 * 60000;
const CHALLENGE_TTL_MS = 2 * 60000;
const SESSION_IDLE_MS = 15 * 60000;
const SESSION_MAX_MS = 12 * 3600000;
const MAX_CHALLENGES = 50;
const MAX_DEVICES = 4;
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';   // no 0/O, 1/I/L, U
const HOST_RE = /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

// the relying party from the Host header tailscale serve forwards (the PC's ts.net name). null for anything that is not a plain DNS name.
function rpOf(host) {
  const h = String(host || '').toLowerCase().replace(/:443$/, '');
  return HOST_RE.test(h) && !isIP(h) && !/(^|\.)localhost$/.test(h) ? { id: h, origin: `https://${h}` } : null;
}

function createPairing({ store, now = Date.now, random = n => crypto.randomBytes(n) } = {}) {
  let code = null;                // { value, until }
  const challenges = new Map();   // challenge → { kind, key, until }
  const sessions = new Map();     // token → { deviceId, key, start, last }

  function newCode() {
    const bytes = random(8);
    let value = '';
    for (let i = 0; i < 8; i++) value += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    code = { value, until: now() + CODE_TTL_MS };
    return { code: value, expiresAt: code.until };
  }

  function issue(kind, key) {
    const t = now();
    for (const [c, v] of challenges) if (v.until <= t) challenges.delete(c);
    while (challenges.size >= MAX_CHALLENGES) challenges.delete(challenges.keys().next().value);
    const c = b64u(random(32));
    challenges.set(c, { kind, key, until: t + CHALLENGE_TTL_MS });
    return c;
  }

  // one use: the challenge is gone whether or not the answer is good
  function take(challenge, kind, key) {
    const v = challenges.get(challenge);
    challenges.delete(challenge);
    return !!v && v.kind === kind && v.key === key && v.until > now();
  }

  const normCode = s => String(s || '').toUpperCase().replace(/[\s-]/g, '');

  // the pair code, used up when right. null when it is good, else the reason (a wrong code is a strike: the caller counts it)
  function useCode(given) {
    if (!code || code.until <= now()) { code = null; return 'no live pair code'; }
    const a = Buffer.from(normCode(given)), b = Buffer.from(code.value);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return 'wrong pair code';
    code = null;
    if (store.get().devices.length >= MAX_DEVICES) return 'too many paired devices; unpair one on the PC first';
    return null;
  }

  // step 2. { ok, options } or { ok: false, why }.
  function startPair(id, given, rp) {
    if (!rp) return { ok: false, why: 'bad host' };
    const why = useCode(given);
    if (why) return { ok: false, why };
    const s = store.get();
    const challenge = issue('pair', id.key);
    return {
      ok: true,
      options: {
        challenge,
        rp: { id: rp.id, name: 'Jarvis' },
        user: { id: b64u(random(16)), name: id.login || 'owner', displayName: 'Jarvis owner' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
        attestation: 'none',
        timeout: CHALLENGE_TTL_MS,
        excludeCredentials: s.devices.filter(d => d.rpId === rp.id && d.credId).map(d => ({ type: 'public-key', id: d.credId })),
      },
    };
  }

  // step 3
  function finishPair(id, body, rp, name) {
    if (!rp) return { ok: false, why: 'bad host' };
    if (!take(String(body?.challenge || ''), 'pair', id.key)) return { ok: false, why: 'pairing expired, start again' };
    let cred;
    try { cred = verifyRegistration(body, { challenge: body.challenge, origin: rp.origin, rpId: rp.id }); } catch (err) { return { ok: false, why: err.message }; }
    const s = store.get();
    if (s.ownerLogin && s.ownerLogin !== id.login) return { ok: false, why: 'not the owner\'s Tailscale account' };
    if (s.devices.some(d => d.credId === cred.credId)) return { ok: false, why: 'this passkey is already paired' };
    const device = {
      id: b64u(random(9)), name: String(name || 'Phone').replace(/[^\w .'-]/g, '').slice(0, 40) || 'Phone',
      credId: cred.credId, spki: cred.spki, signCount: cred.signCount, rpId: rp.id, login: id.login, pairedAt: now(), lastSeen: now(),
    };
    store.update(st => { st.ownerLogin = st.ownerLogin || id.login; st.devices.push(device); });
    return { ok: true, device: publicDevice(device) };
  }

  // step 4a
  function startUnlock(id, rp) {
    if (!rp) return { ok: false, why: 'bad host' };
    const devices = store.get().devices.filter(d => d.rpId === rp.id && d.credId);
    if (!devices.length) return { ok: false, why: 'no paired device' };
    return { ok: true, options: { challenge: issue('unlock', id.key), rpId: rp.id, userVerification: 'required', timeout: CHALLENGE_TTL_MS, allowCredentials: devices.map(d => ({ type: 'public-key', id: d.credId })) } };
  }

  // step 4b
  function finishUnlock(id, body, rp) {
    if (!rp) return { ok: false, why: 'bad host' };
    if (!take(String(body?.challenge || ''), 'unlock', id.key)) return { ok: false, why: 'unlock expired, try again' };
    const device = store.get().devices.find(d => d.credId && d.credId === body?.credId && d.rpId === rp.id);
    if (!device) return { ok: false, why: 'unknown passkey' };
    let signCount;
    try { signCount = verifyAssertion(body, device, { challenge: body.challenge, origin: rp.origin, rpId: rp.id }); } catch (err) { return { ok: false, why: err.message }; }
    const t = now();
    store.update(st => { const d = st.devices.find(x => x.id === device.id); if (d) { d.signCount = signCount; d.lastSeen = t; } });
    return openSession(device, id, t);
  }
  function openSession(device, id, t) {
    const token = b64u(random(32));
    sessions.set(token, { deviceId: device.id, key: id.key, start: t, last: t });
    return { ok: true, token, device: publicDevice(device), idleMs: SESSION_IDLE_MS };
  }

  // ---- the native app (native.js) ----
  // pairing: the code, then a challenge both keys sign. { ok, challenge } or { ok: false, why }
  function startPairNative(id, given, rp) {
    if (!rp) return { ok: false, why: 'bad host' };
    const why = useCode(given);
    if (why) return { ok: false, why };
    return { ok: true, challenge: issue('pair-native', id.key), rpId: rp.id };
  }
  // body { challenge, key, widgetKey, signature, widgetSignature }: the main key signs 'pair' with the widget key's hash, the widget key
  // signs 'pair-widget' with the main key's hash, so neither key can be swapped for another one
  function finishPairNative(id, body, rp, name) {
    if (!rp) return { ok: false, why: 'bad host' };
    const challenge = String(body?.challenge || '');
    if (!take(challenge, 'pair-native', id.key)) return { ok: false, why: 'pairing expired, start again' };
    let spki, widgetSpki;
    try { spki = native.checkKey(body.key); widgetSpki = native.checkKey(body.widgetKey); } catch (err) { return { ok: false, why: err.message }; }
    if (spki === widgetSpki) return { ok: false, why: 'the two keys must differ' };
    if (!native.verify(spki, 'pair', rp.id, challenge, body.signature, native.keyHash(widgetSpki))) return { ok: false, why: 'signature does not verify' };
    if (!native.verify(widgetSpki, 'pair-widget', rp.id, challenge, body.widgetSignature, native.keyHash(spki))) return { ok: false, why: 'widget signature does not verify' };
    const s = store.get();
    if (s.ownerLogin && s.ownerLogin !== id.login) return { ok: false, why: 'not the owner\'s Tailscale account' };
    if (s.devices.some(d => d.spki === spki || d.widgetSpki === spki || d.spki === widgetSpki || d.widgetSpki === widgetSpki)) return { ok: false, why: 'this key is already paired' };
    const device = {
      id: b64u(random(9)), kind: 'native', name: String(name || 'Phone').replace(/[^\w .'-]/g, '').slice(0, 40) || 'Phone',
      spki, widgetSpki, rpId: rp.id, login: id.login, pairedAt: now(), lastSeen: now(),
    };
    store.update(st => { st.ownerLogin = st.ownerLogin || id.login; st.devices.push(device); });
    return { ok: true, device: publicDevice(device) };
  }
  const nativeDevice = (deviceId, rp) => store.get().devices.find(d => d.kind === 'native' && d.id === deviceId && d.rpId === rp.id) || null;
  // unlock and widget reads: a one-use challenge, then a signature of it
  function startNative(id, rp, purpose) {
    if (!rp) return { ok: false, why: 'bad host' };
    if (!store.get().devices.some(d => d.kind === 'native' && d.rpId === rp.id)) return { ok: false, why: 'no paired device' };
    return { ok: true, challenge: issue(`${purpose}-native`, id.key) };
  }
  // body { deviceId, challenge, signature } signed by the main key (after the fingerprint) → a session, as with the passkey
  function finishUnlockNative(id, body, rp) {
    if (!rp) return { ok: false, why: 'bad host' };
    const challenge = String(body?.challenge || '');
    if (!take(challenge, 'unlock-native', id.key)) return { ok: false, why: 'unlock expired, try again' };
    const device = nativeDevice(String(body?.deviceId || ''), rp);
    if (!device) return { ok: false, why: 'unknown device' };
    if (!native.verify(device.spki, 'unlock', rp.id, challenge, body.signature)) return { ok: false, why: 'signature does not verify' };
    const t = now();
    store.update(st => { const d = st.devices.find(x => x.id === device.id); if (d) d.lastSeen = t; });
    return openSession(device, id, t);
  }
  // body { deviceId, challenge, signature } signed by the widget key → the device (no session), or { ok: false }
  function checkWidget(id, body, rp) {
    if (!rp) return { ok: false, why: 'bad host' };
    const challenge = String(body?.challenge || '');
    if (!take(challenge, 'widget-native', id.key)) return { ok: false, why: 'widget challenge expired' };
    const device = nativeDevice(String(body?.deviceId || ''), rp);
    if (!device) return { ok: false, why: 'unknown device' };
    if (!native.verify(device.widgetSpki, 'widget', rp.id, challenge, body.signature)) return { ok: false, why: 'widget signature does not verify' };
    return { ok: true, device: publicDevice(device) };
  }

  // a risky step from the phone (a routine that closes apps, clearing a list): the main key signs 'confirm' over the action's own text,
  // so the phone asks for the fingerprint again for that one action and the signature is useless for any other action or device
  function checkConfirm(id, body, rp, deviceId, action) {
    if (!rp) return { ok: false, why: 'bad host' };
    const challenge = String(body?.challenge || '');
    if (!take(challenge, 'confirm-native', id.key)) return { ok: false, why: 'confirmation expired, try again' };
    const device = nativeDevice(String(deviceId || ''), rp);
    if (!device) return { ok: false, why: 'unknown device' };
    if (!native.verify(device.spki, 'confirm', rp.id, challenge, body.signature, action)) return { ok: false, why: 'signature does not verify' };
    return { ok: true };
  }

  // the device a token belongs to, or null. A token only works from the tailnet address that unlocked it.
  function session(token, id) {
    if (typeof token !== 'string' || token.length < 20) return null;
    const s = sessions.get(token);
    if (!s) return null;
    const t = now();
    const device = store.get().devices.find(d => d.id === s.deviceId);
    if (!device || s.key !== id.key || t - s.last > SESSION_IDLE_MS || t - s.start > SESSION_MAX_MS) { sessions.delete(token); return null; }
    s.last = t;
    return publicDevice(device);
  }

  const endSession = token => sessions.delete(token);
  // panic lock and unpair-all: every open phone session ends now
  const endAll = () => { const n = sessions.size; sessions.clear(); return n; };

  function unpairAll() {
    let n = 0;
    store.update(st => { n = st.devices.length; st.devices = []; st.ownerLogin = null; });
    sessions.clear();
    return n;
  }

  function unpair(deviceId) {
    let had = false;
    store.update(st => {
      had = st.devices.some(d => d.id === deviceId);
      st.devices = st.devices.filter(d => d.id !== deviceId);
      if (!st.devices.length) st.ownerLogin = null;   // with no phone left, the next pairing may be from another account (it still needs a code)
    });
    for (const [tok, s] of sessions) if (s.deviceId === deviceId) sessions.delete(tok);
    return had;
  }

  const publicDevice = d => ({ id: d.id, name: d.name, kind: d.kind === 'native' ? 'native' : 'web', pairedAt: d.pairedAt, lastSeen: d.lastSeen, login: d.login });
  const list = () => store.get().devices.map(publicDevice);
  const codeState = () => (code && code.until > now() ? { code: code.value, expiresAt: code.until } : null);

  return { newCode, codeState, startPair, finishPair, startUnlock, finishUnlock, startPairNative, finishPairNative, startNative, finishUnlockNative, checkWidget, checkConfirm, session, endSession, endAll, unpair, unpairAll, list, activeSessions: () => sessions.size };
}

module.exports = { createPairing, rpOf, CODE_TTL_MS, CHALLENGE_TTL_MS, SESSION_IDLE_MS, SESSION_MAX_MS, MAX_DEVICES };
