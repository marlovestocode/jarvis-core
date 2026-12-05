'use strict';
// Signatures from the native Android app (plan docs/superpowers/plans/2026-12-05-phone-native.md). A browser passkey cannot be used by a
// native app on a private tailnet name: Android only lets an app use passkeys for a site whose asset links Google itself can fetch.
// So the app makes two P-256 keys in the phone's Android Keystore (hardware-backed, never exported):
//   main key    usable only after the fingerprint or PIN, for pairing and every unlock (a session token, as with the passkey)
//   widget key  usable without the fingerprint, for home and lock-screen widgets; it never opens a session and the PC lets it read only
//               a fixed list of non-personal data (widgetData in server.js)
// As with the passkey (attestation 'none'), who may pair is decided by the one-time pair code and the Tailscale login; that the main key
// needs the fingerprint is the phone's promise, the same trust as the passkey's UV flag. Every signature covers a one-use challenge the
// PC issued, the PC's own name and what the signature is for, so a signature for one purpose or one PC is useless for another.
const crypto = require('node:crypto');
const { unb64u, b64u, sha256 } = require('./webauthn');

// SPKI DER (base64url) of a P-256 public key → the same string, normalized; throws on anything else
function checkKey(s) {
  const der = unb64u(String(s || ''));
  if (der.length < 60 || der.length > 200) throw new Error('bad public key');
  let key;
  try { key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }); } catch { throw new Error('public key is not SPKI'); }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('public key is not P-256');
  return b64u(der);
}

// what is signed: purpose, this PC's name, the challenge and (for pairing) the other key's hash, one per line
const message = (purpose, rpId, challenge, extra = '') => Buffer.from(`jarvis-${purpose}-v1\n${rpId}\n${challenge}${extra ? `\n${extra}` : ''}`, 'utf8');

// an ECDSA P-256 SHA-256 signature (DER, base64url) of message(...) by spki; false on any failure
function verify(spki, purpose, rpId, challenge, signature, extra = '') {
  try {
    const key = crypto.createPublicKey({ key: unb64u(spki), format: 'der', type: 'spki' });
    const sig = unb64u(String(signature || ''));
    if (sig.length < 8 || sig.length > 80) return false;
    return crypto.verify('sha256', message(purpose, rpId, challenge, extra), { key, dsaEncoding: 'der' }, sig);
  } catch { return false; }
}

const keyHash = spki => b64u(sha256(unb64u(spki)));

module.exports = { checkKey, message, verify, keyHash };
