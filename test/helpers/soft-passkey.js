'use strict';
// A software passkey for the phone tests: makes the same fields a phone's WebAuthn calls give the app (base64url strings).
const crypto = require('node:crypto');

const b64u = b => Buffer.from(b).toString('base64url');
const sha256 = b => crypto.createHash('sha256').update(b).digest();

function authData(rpId, flags, count) {
  const b = Buffer.alloc(37);
  sha256(Buffer.from(rpId)).copy(b, 0);
  b[32] = flags;
  b.writeUInt32BE(count, 33);
  return b;
}

function createSoftPasskey({ flags = 0x05, counter = 0, step = 0 } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const credId = crypto.randomBytes(32);
  let count = counter;
  return {
    credId: b64u(credId),
    create({ challenge, origin, rpId, type = 'webauthn.create', alg = -7, f = flags }) {
      return {
        challenge, credId: b64u(credId), alg,
        clientData: b64u(Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))),
        authData: b64u(authData(rpId, f, count)),
        publicKey: b64u(publicKey.export({ format: 'der', type: 'spki' })),
      };
    },
    get({ challenge, origin, rpId, type = 'webauthn.get', f = flags, key = privateKey }) {
      count += step;
      const cd = Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
      const ad = authData(rpId, f, count);
      const signature = crypto.sign('sha256', Buffer.concat([ad, sha256(cd)]), { key, dsaEncoding: 'der' });
      return { challenge, credId: b64u(credId), clientData: b64u(cd), authData: b64u(ad), signature: b64u(signature) };
    },
  };
}

module.exports = { createSoftPasskey };
