'use strict';
// WebAuthn checks for the phone app (plan docs/superpowers/plans/2026-12-05-phone-app.md, locks 3 and 4), with node:crypto only.
// The phone's passkey is both the device key and the app lock: it is made with userVerification 'required', so every use needs the
// phone's fingerprint or PIN, and the PC refuses any answer whose UV flag is not set. Attestation is 'none' on purpose: who may pair is
// decided by the one-time pair code and the Tailscale login, not by the phone maker's certificate.
// Only ES256 (COSE -7, P-256) is accepted. The browser gives the public key as SPKI DER (AuthenticatorAttestationResponse.getPublicKey()),
// so no CBOR parsing is needed: the authenticator data is read for its fixed header (rpIdHash, flags, signCount) only.
const crypto = require('node:crypto');

const ES256 = -7;
const FLAG_UP = 0x01, FLAG_UV = 0x04;

const b64u = buf => Buffer.from(buf).toString('base64url');
const unb64u = s => {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length > 8192) throw new Error('bad base64url');
  return Buffer.from(s, 'base64url');
};
const sha256 = buf => crypto.createHash('sha256').update(buf).digest();

// authenticator data header: 32 bytes rpIdHash, 1 byte flags, 4 bytes signCount (big-endian)
function parseAuthData(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 37) throw new Error('authenticator data too short');
  return { rpIdHash: buf.subarray(0, 32), flags: buf[32], signCount: buf.readUInt32BE(33) };
}

function parseClientData(buf) {
  if (!Buffer.isBuffer(buf) || buf.length > 4096) throw new Error('client data too large');
  let c;
  try { c = JSON.parse(buf.toString('utf8')); } catch { throw new Error('client data is not JSON'); }
  if (!c || typeof c !== 'object') throw new Error('client data is not an object');
  return c;
}

// the shared checks of a create and a get: type, the one challenge we issued, the exact origin, the rp id, user present and verified
function checkCommon({ clientData, authData, type, challenge, origin, rpId }) {
  const c = parseClientData(clientData);
  if (c.type !== type) throw new Error(`client data type is not ${type}`);
  if (typeof c.challenge !== 'string' || c.challenge !== challenge) throw new Error('challenge does not match');
  if (c.origin !== origin) throw new Error('origin does not match');
  if (c.crossOrigin === true) throw new Error('cross-origin call refused');
  const a = parseAuthData(authData);
  if (!crypto.timingSafeEqual(a.rpIdHash, sha256(Buffer.from(rpId, 'utf8')))) throw new Error('rp id does not match');
  if (!(a.flags & FLAG_UP)) throw new Error('user not present');
  if (!(a.flags & FLAG_UV)) throw new Error('user not verified (fingerprint or PIN needed)');
  return a;
}

// Registration. Input fields are base64url strings from the phone. Returns what to store: { credId, spki, signCount }.
function verifyRegistration({ credId, clientData, authData, publicKey, alg }, { challenge, origin, rpId }) {
  if (alg !== ES256) throw new Error('only ES256 passkeys are accepted');
  const id = unb64u(credId);
  if (id.length < 16 || id.length > 1023) throw new Error('bad credential id');
  const a = checkCommon({ clientData: unb64u(clientData), authData: unb64u(authData), type: 'webauthn.create', challenge, origin, rpId });
  const spki = unb64u(publicKey);
  let key;
  try { key = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' }); } catch { throw new Error('public key is not SPKI'); }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('public key is not P-256');
  return { credId: b64u(id), spki: b64u(spki), signCount: a.signCount };
}

// Assertion (every unlock). stored = { spki, signCount }. Returns the new signCount; throws on any failure.
function verifyAssertion({ clientData, authData, signature }, stored, { challenge, origin, rpId }) {
  const cd = unb64u(clientData), ad = unb64u(authData), sig = unb64u(signature);
  const a = checkCommon({ clientData: cd, authData: ad, type: 'webauthn.get', challenge, origin, rpId });
  const key = crypto.createPublicKey({ key: unb64u(stored.spki), format: 'der', type: 'spki' });
  const ok = crypto.verify('sha256', Buffer.concat([ad, sha256(cd)]), { key, dsaEncoding: 'der' }, sig);
  if (!ok) throw new Error('signature does not verify');
  // a counter that goes backwards means a cloned key; passkeys that always say 0 are allowed (synced passkeys do)
  if (a.signCount !== 0 || stored.signCount !== 0) {
    if (a.signCount <= stored.signCount) throw new Error('signature counter went backwards');
  }
  return a.signCount;
}

module.exports = { verifyRegistration, verifyAssertion, parseAuthData, b64u, unb64u, sha256, ES256, FLAG_UP, FLAG_UV };
