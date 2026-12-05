'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const { DEFAULTS, loadConfig } = require('../src/core/config');
const { PHONE_PORT } = require('../src/core/net/services');
const { STATIC } = require('../src/core/phone/server');
const fs = require('node:fs');
const path = require('node:path');

test('phone access is OFF by default and only a real boolean turns it on', () => {
  assert.strictEqual(DEFAULTS.phone.enabled, false);
  const load = raw => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphonecfg-'));
    try { fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(raw)); return loadConfig(dir, { log: () => {} }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  assert.strictEqual(load({}).phone.enabled, false);
  assert.strictEqual(load({ phone: { enabled: 'yes' } }).phone.enabled, false);
  assert.strictEqual(load({ phone: { enabled: true } }).phone.enabled, true);
});

test('the phone port is defined once, in services.js', () => {
  assert.strictEqual(PHONE_PORT, 47820);
});

test('every file the phone server serves exists', () => {
  for (const [, [file]] of STATIC) assert.ok(fs.existsSync(path.join(__dirname, '..', 'src', 'ui', 'phone', file)), file);
});
