// Plan 24 Task 4: the README section on the globe over MCP says what the code does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TOOL_NAMES } = require('../src/mcp/surface');
const { SETTINGS_FILE, createSettings } = require('../src/mcp/settings');
const { LINK_FILE } = require('../src/mcp/link');

const ROOT = path.join(__dirname, '..');
const README = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const section = README.slice(README.indexOf('## ✦ The globe over MCP'), README.indexOf('## ✦ Repository layout'));

test('README: the section exists and warns that answers go to the other program\'s cloud AI', () => {
  assert.ok(section.length > 200);
  assert.match(section, /sent by that program to its own cloud AI service/);
});

test('README: the claude mcp add line is there and the script path in it exists in the repo', () => {
  const m = /^claude mcp add jarvis-globe -- node (.+)$/m.exec(section);
  assert.ok(m, 'the command line');
  const rel = /(src[\\/]mcp[\\/]globe-mcp\.js)$/.exec(m[1]);
  assert.ok(rel, m[1]);
  assert.ok(fs.existsSync(path.join(ROOT, rel[1].replace(/\\/g, '/'))));
});

test('README: the three switch names, their file names and all eight tool names match the code', () => {
  const keys = Object.keys(createSettings({ dir: path.join(ROOT, 'no-such-dir') }).read());
  assert.deepEqual(keys, ['enabled', 'globeActions', 'nearMe']);
  for (const k of keys) assert.ok(section.includes(`\`${k}\``), k);
  assert.ok(section.includes(SETTINGS_FILE) && section.includes(LINK_FILE));
  for (const n of TOOL_NAMES) assert.ok(section.includes(`\`${n}\``), n);
  assert.match(section, /"enabled": true, "globeActions": false, "nearMe": false/);
  assert.ok(!/[0-9a-f]{64}/.test(section), 'no token in the docs');
});
