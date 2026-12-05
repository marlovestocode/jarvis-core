// Plan 24 Task 3: the three MCP switches in their own mcp.json (no config.js), and the link file writer.
// Spec: docs/specs/2026-12-01-globe-mcp.md sections 3 and 7.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSettings, SETTINGS_FILE } = require('../src/mcp/settings');
const { writeLink, removeLink, linkPath, parseLink, LINK_FILE } = require('../src/mcp/link');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-set-'));
const OFF = { enabled: false, globeActions: false, nearMe: false };

test('settings: no file, an empty file, junk, an array and a scalar all mean every switch off', () => {
  const dir = tmp();
  try {
    const s = createSettings({ dir });
    assert.equal(path.basename(s.file), 'mcp.json');
    assert.equal(SETTINGS_FILE, 'mcp.json');
    assert.deepEqual(s.read(), OFF);
    for (const text of ['', '   ', 'not json', '[]', '[true,true,true]', '5', 'null', '"x"', '{']) {
      fs.writeFileSync(s.file, text);
      assert.deepEqual(s.read(), OFF, JSON.stringify(text));
    }
    fs.rmSync(s.file); fs.mkdirSync(s.file);   // a directory where the file should be: unreadable
    assert.deepEqual(s.read(), OFF);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('settings: only the boolean true switches something on; unknown keys are ignored', () => {
  const dir = tmp();
  try {
    const s = createSettings({ dir });
    fs.writeFileSync(s.file, JSON.stringify({ enabled: true, globeActions: true, nearMe: true }));
    assert.deepEqual(s.read(), { enabled: true, globeActions: true, nearMe: true });
    fs.writeFileSync(s.file, JSON.stringify({ enabled: true }));
    assert.deepEqual(s.read(), { enabled: true, globeActions: false, nearMe: false });
    for (const bad of ['true', 1, 'yes', [true], {}, null, 'on']) {
      fs.writeFileSync(s.file, JSON.stringify({ enabled: bad, globeActions: bad, nearMe: bad }));
      assert.deepEqual(s.read(), OFF, JSON.stringify(bad));
    }
    fs.writeFileSync(s.file, JSON.stringify({ enabled: true, other: true, __proto__: { nearMe: true } }));
    assert.deepEqual(s.read(), { enabled: true, globeActions: false, nearMe: false });
    fs.writeFileSync(s.file, '{"enabled":true,"__proto__":{"nearMe":true}}');
    assert.deepEqual(s.read(), { enabled: true, globeActions: false, nearMe: false }, 'a __proto__ key in the file switches nothing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('settings: read at every call, so a change applies to the next one', () => {
  const dir = tmp();
  try {
    const s = createSettings({ dir });
    assert.equal(s.read().globeActions, false);
    fs.writeFileSync(s.file, JSON.stringify({ globeActions: true }));
    assert.equal(s.read().globeActions, true);
    fs.writeFileSync(s.file, JSON.stringify({ globeActions: false }));
    assert.equal(s.read().globeActions, false);
    const a = s.read(); a.enabled = true;
    assert.equal(s.read().enabled, false, 'each read is a fresh object');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('config.js, config-schema.js and policy.js are not part of this: no mcp section in the config defaults', () => {
  const { DEFAULTS } = require('../src/core/config');
  assert.ok(!('mcp' in DEFAULTS));
});

test('link file: written with v, port and a 64-hex token through a temp file; parseLink accepts it; removed again', () => {
  const dir = tmp();
  try {
    const token = 'ab'.repeat(32);
    writeLink(dir, { port: 47801, token });
    const file = linkPath({ JARVIS_DATA_DIR: dir });
    assert.equal(path.basename(file), LINK_FILE);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 1, port: 47801, token });
    assert.deepEqual(parseLink(fs.readFileSync(file, 'utf8')), { port: 47801, token });
    assert.deepEqual(fs.readdirSync(dir), [LINK_FILE], 'no temp file is left');
    writeLink(dir, { port: 47802, token: 'cd'.repeat(32) });
    assert.equal(parseLink(fs.readFileSync(file, 'utf8')).port, 47802, 'replaced');
    removeLink(dir);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.doesNotThrow(() => removeLink(dir));
    assert.doesNotThrow(() => removeLink(path.join(dir, 'nope', 'deeper')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('link file: the writer creates the folder', () => {
  const dir = path.join(tmp(), 'sub', 'jarvis-core');
  try {
    writeLink(dir, { port: 47801, token: 'ef'.repeat(32) });
    assert.ok(fs.existsSync(path.join(dir, LINK_FILE)));
  } finally { fs.rmSync(path.dirname(path.dirname(dir)), { recursive: true, force: true }); }
});
