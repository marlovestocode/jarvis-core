'use strict';
// Music from the phone chat (owner asked 2026-12-09): "play X" in the paired phone's chat runs the PC's music tools; Discord and unsure voices still can't.
const test = require('node:test');
const assert = require('node:assert');
const { eligibility, createToolRunner, REMOTE_TOOL_NAMES, PHONE_ONLY_NAMES } = require('../src/core/tools/registry');
const discovery = require('../src/core/turn/stages/discovery');

const MUSIC = ['youtube_music', 'media_control', 'media_status'];
const mk = name => ({ name, description: name, params: { type: 'object', properties: {} }, run: async () => 'ran' });

test('music tools: on the remote list, the paired phone only', () => {
  for (const n of MUSIC) {
    assert.ok(REMOTE_TOOL_NAMES.includes(n) && PHONE_ONLY_NAMES.includes(n), n);
    assert.strictEqual(eligibility({ name: n }, { speaker: 'remote', channel: 'phone', tainted: true }), null, n);
    assert.strictEqual(eligibility({ name: n }, { speaker: 'remote', tainted: true }), 'remote', `${n} over Discord`);
    assert.strictEqual(eligibility({ name: n }, { speaker: 'unsure', tainted: true }), 'unsure', n);
  }
});

test('music tools: the runner plays from the phone and refuses Discord', async () => {
  const runner = createToolRunner(MUSIC.map(mk));
  const phone = await runner.run('youtube_music', {}, { turn: { source: 'text', tainted: true, speaker: 'remote', channel: 'phone', readOutside: false } });
  assert.strictEqual(phone.ok, true);
  const discord = await runner.run('youtube_music', {}, { turn: { source: 'text', tainted: true, speaker: 'remote' } });
  assert.strictEqual(discord.ok, false);
});

test('discovery: a phone turn asks the tool finder with its channel, and offers what it finds', async () => {
  let asked = null;
  const ctx = {
    deps: { tools: {}, intelligence: {}, toolIndex: { find: async (t, o) => { asked = o; return { outcome: 'tools', tools: [{ name: 'youtube_music' }] }; } },
      fn: { looksUnsure: () => false, closeRivals: () => null, toolContract: () => ({ effect: 'act' }), speakerReason: () => 'no' } },
    scope: { loaded: () => [] }, picked: { confidence: 'medium' }, owner: false, speaker: 'remote', channel: 'phone', source: 'text', routeText: 'play chrome cowboy by scrim',
  };
  const r = await discovery.run(ctx);
  assert.strictEqual(asked.channel, 'phone');
  assert.deepStrictEqual(r.names, ['youtube_music']);
  assert.strictEqual(r.turn.channel, 'phone');
});
