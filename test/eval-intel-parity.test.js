'use strict';
// Parity guard (audit finding C4: the old live eval wired the app differently from src/main/main.js): the option keys buildCore passes to
// createOrchestrator must be exactly those main.js passes. The keys of main.js are read from its source by a brace-matching scan.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createScriptedModel } = require('../eval/intel/models/scripted');
const { buildCore } = require('../eval/intel/harness/core');
const { orchestratorKeys, compareKeys } = require('../eval/intel/harness/parity');

const MAIN = path.join(__dirname, '..', 'src', 'main', 'main.js');

test('parity: the keys buildCore passes to createOrchestrator equal those of main.js', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-parity-'));
  const core = await buildCore({ dataDir, provider: createScriptedModel({}), scenario: { id: 'parity', suite: 'tools', title: 't', tiers: ['det'], steps: [{ kind: 'user', text: 'hi' }] } });
  try {
    const want = orchestratorKeys(fs.readFileSync(MAIN, 'utf8'));
    assert.ok(want.length >= 20, `found ${want.length} keys in main.js`);
    assert.ok(want.includes('memoryBlock') && want.includes('fastPath') && want.includes('timeoutMs'));
    const diff = compareKeys(want, core.orchestratorKeys);
    assert.deepEqual(diff, { missing: [], extra: [] });
  } finally { await core.dispose(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('parity: a fixture source with one extra key fails the comparison (and a missing key does too)', () => {
  const fixture = `const x = createOrchestrator({ bus, sessions, tools, brandNewOption: 1, getConfig });`;
  const keys = orchestratorKeys(fixture);
  assert.deepEqual(keys, ['bus', 'sessions', 'tools', 'brandNewOption', 'getConfig']);
  assert.deepEqual(compareKeys(keys, ['bus', 'sessions', 'tools', 'getConfig']), { missing: ['brandNewOption'], extra: [] });
  assert.deepEqual(compareKeys(['bus'], ['bus', 'oops']), { missing: [], extra: ['oops'] });
});

test('parity: the scan skips braces and commas inside strings, templates, comments, regexes and nested bodies', () => {
  const src = [
    'const { createOrchestrator } = require("x");',
    'ctx.orchestrator = createOrchestrator({',
    '  a: 1, // trailing, comment with } and { and createOrchestrator({ fake: 1 })',
    "  b: 'str, with } brace', /* block, comment: { c: 1 } */",
    '  c: `tpl ${ {x: 1}.x }, still } template`,',
    '  d: async (t, o) => { const m = { e: 1, f: 2 }; return t.replace(/[},{]/g, "") + m.e; },',
    '  "quoted-key": 5, e,',
    '  f(x) { return { g: x }; },',
    '  h: [1, { i: 2 }, (j, k) => j],',
    '});',
    'other({ z: 1 });',
  ].join('\n');
  assert.deepEqual(orchestratorKeys(src), ['a', 'b', 'c', 'd', 'quoted-key', 'e', 'f', 'h']);
});

test('parity: a spread inside the options cannot be checked statically, so the scan refuses it', () => {
  assert.throws(() => orchestratorKeys('createOrchestrator({ a: 1, ...rest });'), /spread/);
  assert.throws(() => orchestratorKeys('nothing here'), /createOrchestrator/);
});
