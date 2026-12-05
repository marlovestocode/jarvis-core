'use strict';
// The phone app's saved state (the only writer): <data>/phone-devices.json and the attempt log <data>/phone-attempts.log.
//   phone-devices.json  { ownerLogin, devices: [{ id, name, credId, spki, rpId, login, signCount, pairedAt, lastSeen } or, for the native app, { id, kind: 'native', name, spki, widgetSpki, rpId, login, pairedAt, lastSeen }], blocked: { key: {...} }, paused: { at, from } | null }
//                       Public keys only. Nothing here is a secret: a copy of it cannot unlock anything.
//   phone-attempts.log  one JSON line per refused attempt (time, key, Tailscale login, reason). Never request bodies. Rotated at 512 KB,
//                       one old file kept, lines older than 30 days dropped at rotation.
const fs = require('node:fs');
const path = require('node:path');

const LOG_MAX_BYTES = 512 * 1024;
const LOG_KEEP_MS = 30 * 24 * 3600000;
const EMPTY = () => ({ ownerLogin: null, devices: [], blocked: {}, paused: null });

function createPhoneStore({ dir, now = Date.now, log = () => {} }) {
  const file = path.join(dir, 'phone-devices.json');
  const logFile = path.join(dir, 'phone-attempts.log');
  let state = null;

  function load() {
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      state = { ...EMPTY(), ...s, devices: Array.isArray(s.devices) ? s.devices : [], blocked: s.blocked && typeof s.blocked === 'object' ? s.blocked : {} };
    } catch (err) {
      if (err.code !== 'ENOENT') log(`phone: ${path.basename(file)} unreadable, starting empty (${err.message})`);
      state = EMPTY();
    }
    return state;
  }

  const get = () => state || load();

  // fn changes a copy; it is written atomically (temp file, then rename) and only then becomes the state
  function update(fn) {
    const next = structuredClone(get());
    fn(next);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, file);
    state = next;
    return state;
  }

  function appendAttempt(entry) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      let size = 0;
      try { size = fs.statSync(logFile).size; } catch { /* none yet */ }
      if (size > LOG_MAX_BYTES) {
        const cut = now() - LOG_KEEP_MS;
        const keep = fs.readFileSync(logFile, 'utf8').split('\n').filter(l => { try { return JSON.parse(l).t >= cut; } catch { return false; } });
        fs.writeFileSync(`${logFile}.1`, keep.slice(0, Math.floor(keep.length / 2)).join('\n') + '\n');
        fs.writeFileSync(logFile, keep.slice(Math.floor(keep.length / 2)).join('\n') + '\n');
      }
      fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');
    } catch (err) { log(`phone: attempt log not written (${err.message})`); }
  }

  return { get, update, appendAttempt, file, logFile };
}

module.exports = { createPhoneStore };
