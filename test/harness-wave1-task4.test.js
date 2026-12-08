// Task 4: what counts as proof for "I did it", and which words are a claim. A read-only lookup (get_time, get_weather) cannot back
// "I paused the music"; only a tool that changes something can. The phrase tables are the claim guard's known misses and false alarms.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { createFakeProvider } = require('./helpers/fake-provider');
const { unbackedClaim, stripClaims, UNBACKED_FIX } = require('../src/core/brain/guard');

function setup(provider, tools) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-w1t4-'));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider);
  providers.add(provider);
  const orc = createOrchestrator({ bus: createBus(), sessions, providers, tools: createToolRunner(tools || []), getConfig: () => ({ ...DEFAULTS, provider: provider.id }) });
  const s = sessions.create(); sessions.save(s);
  return { orc, s };
}
const getTime = { name: 'get_time', description: 't', params: {}, async run() { return 'It is 12:00 PM.'; } };
const getWeather = { name: 'get_weather', description: 'w', params: {}, async run() { return '70 F, clear.'; } };
const mediaStatus = { name: 'media_status', description: 's', params: {}, async run() { return 'Paused: Song by Artist.'; } };
const mediaControl = { name: 'media_control', description: 'm', params: {}, effect: 'write', async run() { return 'Paused: Song by Artist.'; } };
const findTools = { name: 'find_tools', description: 'f', params: {}, async run() { return 'Offered: media_control.'; } };
// a read-contract tool that visibly acts (radio_stop): it declares untrusted: false, so its confirmation backs "Stopped the radio."
const radioStop = { name: 'radio_stop', description: 'r', params: {}, effect: 'read', untrusted: false, async run() { return 'Stopped the radio.'; } };
const listTimers = { name: 'list_timers', description: 'l', params: {}, effect: 'read', async run() { return 'One timer: 7:00 AM.'; } };
const turnWith = (name, text) => createFakeProvider([
  [{ type: 'tool_call', id: 'a', name, args: {} }, { type: 'done' }],
  [{ type: 'token', text }, { type: 'done' }],
]);

test('claim words: replies that say an action was done, with no tool, are claims', () => {
  for (const r of ['Timer set for five minutes.', 'Volume set to 50.', 'Paused.', 'Music paused.', 'Opened Chrome.', 'Message sent.', 'Reminder created.',
    'Screenshot taken.', 'Timer cancelled.', 'I cancelled the timer.', 'I locked your screen.', 'I created a reminder.', 'I scheduled it for 5pm.',
    'I took a screenshot.', 'I put milk on your list.', 'I went ahead and muted it.', "I'm playing it now.", "I'll remember that.", "I've noted that down.",
    'Locking your screen now.', 'Your playlist is now playing.', 'The song was added to your queue.'])
    assert.equal(unbackedClaim(r, 0), true, r);
});

test('claim words: plain speech that only looks like an action is not a claim', () => {
  for (const r of ['Let me try to explain.', "I'm tracking you.", 'I opened with a joke.', 'I set my own limits on what I discuss.', 'I turned 5 last year.',
    'I started as a small project.', 'Playing the piano is fun.', 'Added to that, the weather is cold.', 'Turned out well.', 'Done right, it takes 20 minutes.',
    'Windows 11 was released in 2021 and it has been changed a lot.', 'It is closed on Sundays.'])
    assert.equal(unbackedClaim(r, 0), false, r);
});

test('lookup wording is not an action claim, even with no action tool', () => {
  for (const r of ['I checked the weather: 70 F.', 'I looked it up.', 'I found 3 results.', "Here's what I found."]) assert.equal(unbackedClaim(r, 0), false, r);
});

test('a read-only tool backs a state read, never an action; stripClaims keeps the backed state', () => {
  assert.equal(unbackedClaim('The music is already paused.', 0, 1), false, 'media_status read it this turn');
  assert.equal(unbackedClaim('The music is already paused.', 0, 0), true, 'nothing read it');
  assert.equal(unbackedClaim('It is noon. I also paused the music.', 0, 1), true, 'a lookup cannot back "I paused"');
  assert.equal(stripClaims('The music is already paused. I also muted it.', 1), `The music is already paused. ${UNBACKED_FIX}`);
});

test('orchestrator: get_time does not back "I also paused the music"', async () => {
  const { orc, s } = setup(turnWith('get_time', 'It is noon. I also paused the music.'), [getTime]);
  const res = await orc.send(s.id, 'what time is it', { source: 'text' });
  assert.equal(res.reply, `It is noon. ${UNBACKED_FIX}`);
});

test('orchestrator: find_tools alone backs nothing', async () => {
  const { orc, s } = setup(turnWith('find_tools', 'Paused.'), [findTools]);
  const res = await orc.send(s.id, 'pause', { source: 'text' });
  assert.ok(res.reply.includes(UNBACKED_FIX), res.reply);
});

test('orchestrator: a lookup turn keeps its lookup wording; a state read after media_status is kept', async () => {
  for (const text of ['I checked the weather: 70 F.', 'I looked it up. It is 70 F.', 'I found 3 results.', "Here's what I found: 70 F and clear."]) {
    const { orc, s } = setup(turnWith('get_weather', text), [getWeather]);
    const res = await orc.send(s.id, 'weather?', { source: 'text' });
    assert.equal(res.reply, text);
  }
  const { orc, s } = setup(turnWith('media_status', 'The music is already paused.'), [mediaStatus]);
  assert.equal((await orc.send(s.id, 'is it paused?', { source: 'text' })).reply, 'The music is already paused.');
});

test('orchestrator: a real write tool still backs "Paused."', async () => {
  const { orc, s } = setup(turnWith('media_control', 'Paused.'), [mediaControl]);
  const res = await orc.send(s.id, 'pause', { source: 'text' });
  assert.equal(res.reply, 'Paused.');
});

test('orchestrator: a read-contract tool that acts (untrusted: false) backs an action; get_time still does not', async () => {
  let { orc, s } = setup(turnWith('radio_stop', 'Stopped the radio.'), [radioStop]);
  assert.equal((await orc.send(s.id, 'stop the radio', { source: 'text' })).reply, 'Stopped the radio.');
  ({ orc, s } = setup(turnWith('get_time', 'I paused the music.'), [getTime]));
  assert.equal((await orc.send(s.id, 'what time is it', { source: 'text' })).reply, UNBACKED_FIX);
});

test('present-state passive ("is set", "is paused") is a state read: a lookup backs it, nothing else does', () => {
  for (const r of ['Your timer is set for 7 AM.', 'Your alarm is set for 6:30.', 'The timer is set to go off in 4 minutes.', 'The music is paused.',
    'Playback is paused right now.', 'Volume is set to 40%.', 'The window is closed.', 'Your screen is locked.']) {
    assert.equal(unbackedClaim(r, 0, 1), false, `read-backed: ${r}`);
    assert.equal(unbackedClaim(r, 0, 0), true, `no tool: ${r}`);
  }
  for (const r of ['The music is now paused.', 'The timer was set.', 'The timer has been set.', 'The volume is successfully set to 40%.', 'The music is just paused.'])
    assert.equal(unbackedClaim(r, 0, 1), true, `action form: ${r}`);
});

test('orchestrator: list_timers and media_status back present state; get_time does not back "is now paused"', async () => {
  let { orc, s } = setup(turnWith('list_timers', 'Your timer is set for 7 AM.'), [listTimers]);
  assert.equal((await orc.send(s.id, 'what timers do I have', { source: 'text' })).reply, 'Your timer is set for 7 AM.');
  ({ orc, s } = setup(turnWith('media_status', 'The music is paused.'), [mediaStatus]));
  assert.equal((await orc.send(s.id, 'is it paused?', { source: 'text' })).reply, 'The music is paused.');
  ({ orc, s } = setup(turnWith('get_time', 'It is noon. The music is now paused.'), [getTime]));
  assert.equal((await orc.send(s.id, 'what time is it', { source: 'text' })).reply, `It is noon. ${UNBACKED_FIX}`);
});
