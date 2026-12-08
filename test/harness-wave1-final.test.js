// Wave 1 final review fixes.
// C1: a lookup-only answer about current state ("Now playing: X", "Timer set for 7:00 AM.") is backed by the read that found it;
//     an action claim ("I paused the music.", "Paused.") is still not. With no tool at all both stay claims.
// I1: within one turn a repeated non-idempotent write (A, B, A) is still "Already done"; across turns A runs again.
// M1: the out-of-steps/out-of-time partial quotes neither soft failures nor ledger "Already done" answers as confirmed.
// M4: an Ollama stream cut in the middle of a line ends with the "ended early" error, not a JSON parse error.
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
const { createLedger } = require('../src/core/tools/ledger');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { createOllamaProvider } = require('../src/core/providers/ollama');
const { createFakeProvider } = require('./helpers/fake-provider');
const { unbackedClaim, UNBACKED_FIX } = require('../src/core/brain/guard');

function setup(provider, tools, orc = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-w1fin-'));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider);
  providers.add(provider);
  const o = createOrchestrator({ bus: createBus(), sessions, providers, tools: createToolRunner(tools || []), getConfig: () => ({ ...DEFAULTS, provider: provider.id }), ...orc });
  const s = sessions.create(); sessions.save(s);
  return { orc: o, s };
}
const getTime = { name: 'get_time', description: 't', params: {}, async run() { return 'It is 12:00 PM.'; } };
const getWeather = { name: 'get_weather', description: 'w', params: {}, async run() { return '70 F, clear.'; } };
const mediaStatus = { name: 'media_status', description: 's', params: {}, async run() { return 'Playing: Song by Artist (Spotify), 1:02 of 3:30. Up next: Song B, Song C. Volume 40%.'; } };
const listTimers = { name: 'list_timers', description: 'l', params: {}, effect: 'read', async run() { return 'One timer: 7:00 AM. One reminder: 5pm dentist.'; } };
const TOOLS = { get_time: getTime, get_weather: getWeather, media_status: mediaStatus, list_timers: listTimers };
const turnWith = (name, text) => createFakeProvider([
  [{ type: 'tool_call', id: 'a', name, args: {} }, { type: 'done' }],
  [{ type: 'token', text }, { type: 'done' }],
]);

// ---- C1 ----

const STATUS = ['Now playing: Song by Artist on Spotify.', 'Playing Song by Artist on Spotify, 1:02 of 3:30.', 'Playing: Song by Artist.',
  'Queued: Song B, Song C.', 'Your timer was set for 7:00 AM.', 'Timer set for 7:00 AM.', 'Reminder set for 5pm: dentist.', 'Alarm set for 6:30 am.',
  'The volume is now 40%.', 'Volume is now at 40%.'];

test('C1 guard: a present-status line is backed by a read, and is still a claim with no tool at all', () => {
  for (const r of STATUS) {
    assert.equal(unbackedClaim(r, 0, 1), false, `read-backed: ${r}`);
    assert.equal(unbackedClaim(r, 0, 0), true, `no tool: ${r}`);
  }
});

test('C1 guard: an action report is never backed by a read', () => {
  for (const r of ['I paused the music.', 'I set a timer.', 'Paused.', 'Opened Chrome.', 'Timer set for five minutes.', 'The timer was set.',
    'The music is now paused.', 'Queued five songs.', 'Got it. Playing it now.', 'The volume was set to 40%.'])
    assert.equal(unbackedClaim(r, 0, 1), true, r);
});

test('C1 orchestrator: lookup-only turns keep honest status answers and strip action claims', async () => {
  const rows = [
    ['media_status', 'Now playing: Song by Artist on Spotify.', true],
    ['media_status', 'Playing Song by Artist on Spotify, 1:02 of 3:30.', true],
    ['media_status', 'Queued: Song B, Song C.', true],
    ['media_status', 'The volume is now 40%.', true],
    ['media_status', 'The music is paused.', true],
    ['list_timers', 'Your timer was set for 7:00 AM.', true],
    ['list_timers', 'Timer set for 7:00 AM.', true],
    ['list_timers', 'Reminder set for 5pm: dentist.', true],
    ['list_timers', 'You have one timer, for 7:00 AM.', true],
    ['get_weather', 'It is 70 F and clear.', true],
    ['get_time', 'It is 12:00 PM.', true],
    // a LOOKS line: any read this turn backs it (the existing LOOKS design), even one that did not read the media
    ['get_time', 'Now playing: Song by Artist.', true],
    ['media_status', 'I paused the music.', false],
    ['media_status', 'Paused.', false],
    ['list_timers', 'I set a timer.', false],
    ['get_weather', 'Opened Chrome.', false],
    ['get_time', 'I paused the music.', false],
  ];
  for (const [tool, text, kept] of rows) {
    const { orc, s } = setup(turnWith(tool, text), [TOOLS[tool]]);
    const res = await orc.send(s.id, 'what is going on', { source: 'text' });
    assert.equal(res.reply, kept ? text : UNBACKED_FIX, `${tool}: ${text}`);
  }
  const { orc, s } = setup(turnWith('get_time', 'It is noon. Paused.'), [getTime]);
  assert.equal((await orc.send(s.id, 'time?', { source: 'text' })).reply, `It is noon. ${UNBACKED_FIX}`);
});

// ---- I1 ----

test('I1 ledger: A, B, A in one turn keeps the second A "Already done"; across turns it runs; idempotent writes always re-run', async () => {
  for (const [idempotent, perTurn, want] of [[false, false, ['A', 'B']], [false, true, ['A', 'B', 'A']], [true, false, ['A', 'B', 'A']]]) {
    const ran = [];
    const runner = createToolRunner([{ name: 'w', description: 'w', params: {}, effect: 'write', idempotent, async run(a) { ran.push(a.v); return `did ${a.v}`; } }]);
    const ledger = createLedger({});
    const res = [];
    for (const [i, v] of ['A', 'B', 'A'].entries()) res.push(await runner.run('w', { v }, { turn: { tainted: false }, ledger, sessionId: 's1', turnId: perTurn ? 't' + i : 't1' }));
    assert.deepEqual(ran, want, `idempotent ${idempotent}, perTurn ${perTurn}`);
    if (want.length === 2) assert.equal(res[2].ledger, 'done');
  }
});

// ---- M1 ----

test('M1: the out-of-steps partial does not quote a soft failure or a ledger "Already done" as confirmed', async () => {
  const soft = { name: 'focus_window', description: 'f', params: {}, effect: 'write', async run() { return 'Could not find that window.'; } };
  {
    const prov = createFakeProvider([{ type: 'tool_call', id: '1', name: 'focus_window', args: {} }, { type: 'done' }]);
    const { orc, s } = setup(prov, [soft], { route: () => ({ tier: 'deep', think: false, tools: true }), maxToolRounds: 1 });
    const r = await orc.send(s.id, 'focus discord', { source: 'text' });
    assert.equal(r.error, 'Too many tool rounds');
    assert.doesNotMatch(r.reply, /Could not find/);
    assert.match(r.reply, /could not confirm anything yet/);
  }
  {
    const send = { name: 'send_message', description: 's', params: {}, effect: 'write', async run() { return 'Sent to Mum.'; } };
    const prov = createFakeProvider([
      [{ type: 'tool_call', id: '1', name: 'send_message', args: { to: 'mum' } }, { type: 'done' }],
      [{ type: 'token', text: 'Sent.' }, { type: 'done' }],
      [{ type: 'tool_call', id: '2', name: 'send_message', args: { to: 'mum' } }, { type: 'done' }],
    ]);
    const { orc, s } = setup(prov, [send], { route: () => ({ tier: 'deep', think: false, tools: true }), maxToolRounds: 1, ledger: createLedger({}) });
    await orc.send(s.id, 'message mum', { source: 'text' });
    const r = await orc.send(s.id, 'message mum', { source: 'text' });
    assert.equal(r.error, 'Too many tool rounds');
    assert.doesNotMatch(r.reply, /Already done/);
    assert.match(r.reply, /could not confirm anything yet/);
  }
});

// ---- M4 ----

test('M4 ollama: a stream cut in the middle of a line ends with "ended early", not a JSON error', async () => {
  const enc = new TextEncoder();
  const json = o => ({ ok: true, status: 200, json: async () => o });
  const tags = { models: [{ name: 'jarvis-worker:latest', capabilities: ['completion', 'tools'], details: {} }] };
  const body = new ReadableStream({ start(c) {
    c.enqueue(enc.encode(JSON.stringify({ message: { role: 'assistant', content: 'Hel' }, done: false }) + '\n'));
    c.enqueue(enc.encode('{"message":{"role":"assistant","cont'));
    c.close();
  } });
  const routes = { '/api/tags': json(tags), '/api/show': json({ parameters: '', capabilities: ['tools'] }), '/api/chat': { ok: true, status: 200, body } };
  const p = createOllamaProvider({ getConfig: () => ({ ollama: { host: 'http://127.0.0.1:11434', model: 'jarvis-worker:latest', think: false } }), fetch: async url => routes[new URL(url).pathname] });
  const got = [];
  await assert.rejects((async () => { for await (const c of p.chat({ messages: [] })) got.push(c); })(), /Ollama stream ended early/);
  assert.deepEqual(got, [{ type: 'token', text: 'Hel' }]);
});
