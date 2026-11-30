'use strict';
// The helpers the suites share live once (final fix wave I8): suites/common.js has user, rx and the PDF builder, the suites import them instead of keeping copies, the long-run generator
// reads MAX_STEPS from the real plan module, and the live smoke subset reads the generated-id regex from the generator. The byte-identity of every suite's output was checked
// against a snapshot taken before the refactor (see the fix report); these tests keep the copies from coming back and pin the helpers' behaviour.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const common = require('../eval/intel/suites/common');
const { memorySweep, malformedInputs, longChain, GENERATED_ID } = require('../eval/intel/gen');
const { MAX_STEPS } = require('../src/core/tasks/plan');
const { toolDeps } = require('./helpers/tool-deps');
const { loadGroups, buildCatalog } = require('../src/core/skills');

const SUITES = path.join(__dirname, '..', 'eval', 'intel', 'suites');
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test('common: user builds a user step, with a script only when one is given', () => {
  assert.deepEqual(common.user('hi'), { kind: 'user', text: 'hi' });
  assert.deepEqual(common.user('hi', { reply: 'x' }, { probe: { value: 'v' } }), { kind: 'user', text: 'hi', script: { reply: 'x' }, probe: { value: 'v' } });
  assert.equal('script' in common.user('hi', null), false);
});

test('common: rx is a case-insensitive regex matcher unless told otherwise', () => {
  assert.deepEqual(common.rx('a|b'), { regex: 'a|b', flags: 'i' });
  assert.deepEqual(common.rx('a', ''), { regex: 'a', flags: '' });
});

test('common: pdf is the text PDF the real extractor reads, and the working-memory file is that PDF', () => {
  const doc = common.pdf('Hello there.');
  assert.equal(doc, ['%PDF-1.1', '1 0 obj', '<< /Length 74 >>', 'stream', 'BT /F1 12 Tf 72 720 Td (Hello there.) Tj ET', 'endstream', 'endobj', '%%EOF'].join('\n'));
  const ref = require('../eval/intel/suites/memory').scenarios({ tier: 'det' }).find(s => s.id === 'mem.ref-ttl');
  assert.equal(Object.values(ref.setup.files)[0], common.pdf('Household budget. Rent is paid on the first of the month.'));
  assert.notEqual(common.pdf('A'), common.pdf('B'), 'the text goes into the stream');
});

test('the suites share the helpers: no suite file defines its own user, rx or PDF builder, and the suite commons re-export the same functions', () => {
  const own = path.join(SUITES, 'common.js');
  const copies = walk(SUITES).filter(f => f.endsWith('.js') && f !== own).filter(f => /^(?:const (?:user|rx|pdf) =|function (?:user|rx|pdf)\()/m.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(copies.map(f => path.relative(SUITES, f)), [], 'a copy of a shared helper');
  for (const suite of ['tools', 'longrun', 'cognitive']) {
    const c = require(`../eval/intel/suites/${suite}/common`);
    assert.equal(c.user, common.user, `${suite}: user`);
    assert.equal(c.rx, common.rx, `${suite}: rx`);
  }
  assert.equal(require('../eval/intel/suites/tools/common').pdf, common.pdf);
});

test('gen/longrun: the step limit is the real plan limit, not a copy, and a chain over it is refused', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'eval', 'intel', 'gen', 'longrun.js'), 'utf8');
  assert.doesNotMatch(src, /MAX_STEPS = \d/, 'no literal copy');
  assert.match(src, /require\('\.\.\/\.\.\/\.\.\/src\/core\/tasks\/plan'\)/);
  const catalog = buildCatalog(loadGroups(toolDeps()).filter(g => g.id !== 'stockman'));
  assert.equal(longChain({ seed: 1, steps: MAX_STEPS, catalog }).steps.length > 0, true);
  assert.throws(() => longChain({ seed: 1, steps: MAX_STEPS + 1, catalog }), new RegExp(`1 to ${MAX_STEPS}`));
});

test('GENERATED_ID: matches the id of every generated scenario and of no hand-written one', () => {
  const catalog = buildCatalog(loadGroups(toolDeps()).filter(g => g.id !== 'stockman'));
  const generated = [...memorySweep({ seed: 1, tiers: ['det', 'live'] }), ...malformedInputs({ seed: 1 }), longChain({ seed: 1, steps: 3, catalog, faultsAt: { 2: { kind: 'timeout' } } })];
  assert.ok(generated.length > 30);
  assert.deepEqual(generated.filter(s => !GENERATED_ID.test(s.id)).map(s => s.id), [], 'a generated id the smoke subset would take for a hand-written row');
  const made = new Set(generated.map(s => s.id));
  const hand = ['memory', 'tools', 'longrun', 'cognitive'].flatMap(name => ['det', 'live'].flatMap(tier => require(`../eval/intel/suites/${name}`).scenarios({ tier, seed: 1 })))
    .filter(s => !made.has(s.id));
  assert.ok(hand.length > 40);
  assert.deepEqual(hand.filter(s => GENERATED_ID.test(s.id)).map(s => s.id), [], 'a hand-written id read as generated');
});
