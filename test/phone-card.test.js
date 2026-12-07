'use strict';
// phone_card and its store (phone/glance.js): synthetic lines only
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGlance, cleanLine, MAX_LEN } = require('../src/core/phone/glance');
const { createPhoneCardTools } = require('../src/core/tools/phone-card');
const { REMOTE_TOOL_NAMES, eligibility } = require('../src/core/tools/registry');
const { toolDeps } = require('./helpers/tool-deps');
const { loadGroups, buildCatalog } = require('../src/core/skills');

test('glance: keeps up to 4 clean, distinct lines and forgets them when they expire', () => {
  let t = 1_000_000;
  const g = createGlance({ now: () => t });
  const r = g.set(['Leave by 5', '**Rain** at 6', 'Leave by 5', 'a\nb', 'five', 'six'], 30);
  assert.deepEqual(r.lines, ['Leave by 5', 'Rain at 6', 'a', 'b']);
  assert.deepEqual(g.get(), r.lines);
  t += 30 * 60e3;
  assert.deepEqual(g.get(), []);
  assert.equal(g.until(), null);
});

test('glance: default and largest time, empty input refused, clear', () => {
  const t = 0;
  const g = createGlance({ now: () => t });
  assert.equal(g.set('x').until, 120 * 60e3);
  assert.equal(g.set('x', 99999).until, 24 * 60 * 60e3);
  assert.throws(() => g.set(['  ', '']), /at least one/);
  assert.equal(g.clear(), true);
  assert.equal(g.clear(), false);
});

test('glance: a long line is cut at a word', () => {
  const s = cleanLine('word '.repeat(30));
  assert.ok(s.length <= MAX_LEN && s.endsWith('…'));
});

test('phone_card: sets, then clears, and says so', async () => {
  const g = createGlance();
  const [tool] = createPhoneCardTools({ glance: g });
  assert.match(await tool.run({ lines: ['Leave by 5'] }), /^Your phone card shows "Leave by 5" until /);
  assert.deepEqual(g.get(), ['Leave by 5']);
  assert.equal(await tool.run({ clear: true }), 'Cleared the lines on your phone card.');
  assert.deepEqual(g.get(), []);
});

test('phone_card: never over remote chat, never on a tainted turn', () => {
  const real = buildCatalog(loadGroups(toolDeps())).byName.get('phone_card').tool;
  assert.ok(!REMOTE_TOOL_NAMES.includes('phone_card'));
  assert.equal(eligibility(real, { speaker: 'remote' }), 'remote');
  assert.equal(eligibility(real, { tainted: true }), 'tainted');
});

test('remote chat controls reminders (owner-approved 2026-12-05) but sets no timer or alarm', () => {
  for (const n of ['list_timers', 'set_reminder', 'cancel_timer']) assert.ok(REMOTE_TOOL_NAMES.includes(n), n);
  for (const n of ['set_timer', 'set_alarm']) assert.ok(!REMOTE_TOOL_NAMES.includes(n), n);
});
