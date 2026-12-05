'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { verifyRegistration, verifyAssertion } = require('../src/core/phone/webauthn');
const { createSoftPasskey } = require('./helpers/soft-passkey');

const RP = { challenge: 'c'.repeat(43), origin: 'https://pc.example.ts.net', rpId: 'pc.example.ts.net' };

test('a good registration gives the key to store', () => {
  const pk = createSoftPasskey();
  const cred = verifyRegistration(pk.create(RP), RP);
  assert.strictEqual(cred.credId, pk.credId);
  assert.strictEqual(cred.signCount, 0);
  assert.ok(cred.spki.length > 50);
});

test('registration refuses: wrong challenge, origin, rp id, type, algorithm, no fingerprint/PIN, not present', () => {
  const pk = createSoftPasskey();
  assert.throws(() => verifyRegistration(pk.create({ ...RP, challenge: 'x'.repeat(43) }), RP), /challenge/);
  assert.throws(() => verifyRegistration(pk.create({ ...RP, origin: 'https://evil.example' }), RP), /origin/);
  assert.throws(() => verifyRegistration(pk.create({ ...RP, rpId: 'evil.example' }), RP), /rp id/);
  assert.throws(() => verifyRegistration(pk.create({ ...RP, type: 'webauthn.get' }), RP), /type/);
  assert.throws(() => verifyRegistration(pk.create({ ...RP, alg: -257 }), RP), /ES256/);
  assert.throws(() => verifyRegistration(pk.create({ ...RP, f: 0x01 }), RP), /not verified/);
  assert.throws(() => verifyRegistration(pk.create({ ...RP, f: 0x04 }), RP), /not present/);
});

test('registration refuses a key that is not P-256', () => {
  const pk = createSoftPasskey();
  const reg = pk.create(RP);
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  reg.publicKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  assert.throws(() => verifyRegistration(reg, RP), /P-256/);
});

test('an assertion verifies, and a forged or altered one does not', () => {
  const pk = createSoftPasskey();
  const stored = verifyRegistration(pk.create(RP), RP);
  assert.strictEqual(verifyAssertion(pk.get(RP), stored, RP), 0);
  const other = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  assert.throws(() => verifyAssertion(pk.get({ ...RP, key: other }), stored, RP), /signature/);
  const a = pk.get(RP);
  a.clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: RP.challenge, origin: RP.origin, extra: 1 })).toString('base64url');
  assert.throws(() => verifyAssertion(a, stored, RP), /signature/);
  assert.throws(() => verifyAssertion(pk.get({ ...RP, f: 0x01 }), stored, RP), /not verified/);
});

test('a counter that goes backwards is refused (cloned key)', () => {
  const pk = createSoftPasskey({ counter: 5, step: 1 });
  const stored = verifyRegistration(pk.create(RP), RP);
  const n = verifyAssertion(pk.get(RP), stored, RP);
  assert.strictEqual(n, 6);
  assert.throws(() => verifyAssertion(pk.get(RP), { ...stored, signCount: 100 }, RP), /counter/);
});

test('bad base64 is refused, not crashed on', () => {
  assert.throws(() => verifyRegistration({ credId: '!!', clientData: '', authData: '', publicKey: '', alg: -7 }, RP), /base64url/);
});
