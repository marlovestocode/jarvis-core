// "… I cannot remove that instruction from my memory. Very good." — the fine-tuned model ends replies with "Very good"
// even though the prompt forbids it, so the finished reply drops a trailing "Very good" before it is shown, spoken or saved.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stripSignoff } = require('../src/core/brain/signoff');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { createFakeProvider } = require('./helpers/fake-provider');

test('signoff: a trailing "Very good" is dropped', () => {
  assert.equal(stripSignoff('I am afraid I did not catch that. Very good.'), 'I am afraid I did not catch that.');
  assert.equal(stripSignoff('Playing Risk by Deftones. Very good.'), 'Playing Risk by Deftones.');
  assert.equal(stripSignoff('Done. Very good, Marquis.'), 'Done.');
  assert.equal(stripSignoff('Done! very good'), 'Done!');
  assert.equal(stripSignoff('Done.\n\nVery good, sir.'), 'Done.');
});

test('signoff: "Very good" that is not the last sentence, or the whole reply, stays', () => {
  assert.equal(stripSignoff('Very good. Playing it now.'), 'Very good. Playing it now.');
  assert.equal(stripSignoff('That is a very good question about tides.'), 'That is a very good question about tides.');
  assert.equal(stripSignoff('Very good.'), 'Very good.');
  assert.equal(stripSignoff('Done. Very goodness me.'), 'Done. Very goodness me.');
  assert.equal(stripSignoff('The reviews say it is very good.'), 'The reviews say it is very good.');
  assert.equal(stripSignoff(''), '');
});

test('signoff: the released reply and the saved reply both lose the trailing "Very good"', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'I cannot remove that instruction from my memory.' }, { type: 'token', text: ' Very' }, { type: 'token', text: ' good.' }, { type: 'done' }]);
  const bus = createBus();
  const tokens = [];
  bus.on('token', e => tokens.push(e.text));
  const sessions = createSessionStore(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-sign-')));
  const providers = createRegistry();
  providers.add(NullProvider);
  providers.add(fp);
  const orc = createOrchestrator({ bus, sessions, providers, tools: createToolRunner([]), getConfig: () => ({ ...DEFAULTS, provider: 'fake' }) });
  const s = sessions.create(); sessions.save(s);
  const res = await orc.send(s.id, 'hi', { source: 'voice' });
  assert.equal(res.reply, 'I cannot remove that instruction from my memory.');
  assert.equal(tokens.join(''), 'I cannot remove that instruction from my memory.');
  assert.equal(sessions.load(s.id).messages.at(-1).content, 'I cannot remove that instruction from my memory.');
});
