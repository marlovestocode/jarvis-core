'use strict';
// Remote chat (CL-0104): the Discord direct-message transport, the command handler, and the 'remote' speaker tier (read-only tools only).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDiscordBot, chunks, TOKEN_ENV, OWNER_ENV } = require('../src/core/net/discord-bot');
const { createRemoteChat, brainFallback } = require('../src/core/remote/chat');
const { createPolicy } = require('../src/core/net/policy');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { systemPrompt } = require('../src/core/brain/prompt');
const { instant } = require('../src/core/brain/instant');
const { createFakeProvider } = require('./helpers/fake-provider');

// a plain fake that passes TOKEN_RE (50-120 chars) but is not shaped like a real Discord token, so secret scanners leave it alone
const TOKEN = 'fake-discord-bot-token-for-tests-only-not-a-real-secret', OWNER = '123456789012345678', OTHER = '999999999999999999';
const ENV = { [TOKEN_ENV]: TOKEN, [OWNER_ENV]: OWNER };
const policyFor = alerts => createPolicy(() => ({ online: { enabled: true, alerts } }));

// a tiny fake of Discord's REST: one DM channel, messages with increasing ids
function fakeDiscord() {
  const d = { calls: [], messages: [], next: 1000, posts: [], throttle: 0 };
  d.say = (author, content, bot = false) => { d.messages.push({ id: String(++d.next), author: { id: author, bot }, content }); };
  d.fetch = async (url, init) => {
    d.calls.push({ url, method: init.method, auth: init.headers.Authorization, ua: init.headers['User-Agent'], body: init.body });
    const u = new URL(url), p = u.pathname.replace('/api/v10', '');
    if (d.throttle > 0) { d.throttle--; return { status: 429, ok: false, json: async () => ({ retry_after: 0.01 }) }; }
    if (p === '/users/@me/channels') return { status: 200, ok: true, json: async () => ({ id: '555000111222333444' }) };
    if (p.endsWith('/typing')) return { status: 204, ok: true };
    if (p.endsWith('/messages') && init.method === 'GET') {
      const after = BigInt(u.searchParams.get('after') || 0), lim = Number(u.searchParams.get('limit'));
      const list = d.messages.filter(m => BigInt(m.id) > after).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1)).slice(0, lim);   // Discord returns newest first
      return { status: 200, ok: true, json: async () => list };
    }
    if (p.endsWith('/messages') && init.method === 'POST') { const b = JSON.parse(init.body); d.posts.push(b); return { status: 200, ok: true, json: async () => ({ id: String(++d.next) }) }; }
    return { status: 404, ok: false, json: async () => ({}) };
  };
  return d;
}
const rig = ({ alerts = true, env = ENV, handler = async t => `echo: ${t}`, enabled } = {}) => {
  const d = fakeDiscord(), logs = [];
  const bot = createDiscordBot({ policy: policyFor(alerts), fetch: d.fetch, env, handler, log: m => logs.push(m), enabled: enabled || (() => alerts) });
  return { d, bot, logs };
};

test('bot: the baseline is the newest message, so nothing sent while jarvis was off is replayed; then only the owner is answered, in order, once', async () => {
  const { d, bot } = rig();
  d.say(OWNER, 'old command sent while jarvis was off');
  assert.deepEqual(await bot.tick(), { baseline: '1001' });
  d.say(OWNER, 'first'); d.say(OTHER, 'not the owner'); d.say(OWNER, 'a bot echo', true); d.say(OWNER, 'second');
  assert.deepEqual(await bot.tick(), { handled: 2 });
  assert.deepEqual(d.posts.map(p => p.content), ['echo: first', 'echo: second']);
  assert.ok(d.posts.every(p => JSON.stringify(p.allowed_mentions) === '{"parse":[]}'));
  assert.deepEqual(await bot.tick(), { handled: 0 }); assert.equal(d.posts.length, 2, 'nothing is answered twice');
  const c = d.calls.find(x => x.url.endsWith('/users/@me/channels')); assert.equal(JSON.parse(c.body).recipient_id, OWNER);
  assert.ok(d.calls.every(x => x.auth === `Bot ${TOKEN}` && /^DiscordBot \(/.test(x.ua) && x.url.startsWith('https://discord.com/api/v10/')));
});

test('bot: off without both variables, with online.alerts off, or with a malformed id or token; nothing is sent', async () => {
  for (const r of [rig({ env: {} }), rig({ env: { [TOKEN_ENV]: TOKEN } }), rig({ env: { [TOKEN_ENV]: 'short', [OWNER_ENV]: OWNER } }), rig({ env: { [TOKEN_ENV]: TOKEN, [OWNER_ENV]: 'me' } }), rig({ alerts: false })]) {
    assert.deepEqual(await r.bot.tick(), { skipped: true }); assert.equal(r.d.calls.length, 0);
  }
  assert.equal(rig({ env: {} }).bot.start(), false, 'unconfigured: no polling timer is armed');
  const off = rig({ alerts: false, enabled: () => true });                      // the policy itself also refuses when online.alerts is false
  const out = await off.bot.tick(); assert.equal(out.fatal, true); assert.match(out.error, /alerts lookups are off/); assert.equal(off.d.calls.length, 0);
});

test('bot: a failing handler answers plainly, a rate limit waits and retries, errors never leak the token', async () => {
  const bad = rig({ handler: async () => { throw new Error(`boom ${TOKEN}`); } });
  await bad.bot.tick(); bad.d.say(OWNER, 'hi'); await bad.bot.tick();
  assert.match(bad.d.posts[0].content, /Something went wrong/); assert.ok(bad.logs.every(l => !l.includes(TOKEN)));
  const thr = rig(); await thr.bot.tick(); thr.d.say(OWNER, 'hi'); thr.d.throttle = 1;
  const r = await thr.bot.tick(); assert.ok(r.retryMs >= 200 && r.retryMs <= 30000, 'told to wait');
  assert.deepEqual(await thr.bot.tick(), { handled: 1 }); assert.equal(thr.d.posts.length, 1);
  const denied = rig({ env: ENV }); denied.d.fetch = async () => ({ status: 401, ok: false, json: async () => ({}) });
  const dd = createDiscordBot({ policy: policyFor(true), fetch: denied.d.fetch, env: ENV, handler: async () => 'x', log: m => denied.logs.push(m) });
  assert.equal((await dd.tick()).fatal, true); assert.match(denied.logs[0], /token/i);
});

test('bot: long replies are split under the Discord limit without losing text', () => {
  const long = Array.from({ length: 80 }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n');
  const parts = chunks(long); assert.ok(parts.length > 1 && parts.every(p => p.length <= 1900)); assert.equal(parts.join('\n').replace(/\s+/g, ' ').length >= long.replace(/\s+/g, ' ').length - parts.length, true);
  assert.deepEqual(chunks('  '), []);
});

// ---- the command handler -----------------------------------------------------------------------------------------------------------------
function chat() {
  const c = { brain: [], paused: 0, resumed: 0, t: 1e9 };
  c.h = createRemoteChat({ now: () => c.t, code: () => '4821', brain: async t => { c.brain.push(t); return 'brain says hi'; }, status: async () => 'STATUS', research: async () => 'RESEARCH', pause: async () => { c.paused++; return 'paused'; }, resume: async () => { c.resumed++; return 'resumed'; } });
  return c;
}
test('commands: status, research, pause and help are plain code and never reach the brain; anything else does', async () => {
  const c = chat();
  assert.equal(await c.h.handle('Status'), 'STATUS'); assert.equal(await c.h.handle('/report'), 'STATUS'); assert.equal(await c.h.handle('research!'), 'RESEARCH');
  assert.equal(await c.h.handle('pause'), 'paused'); assert.equal(c.paused, 1); assert.match(await c.h.handle('help'), /Jarvis by chat/);
  assert.deepEqual(c.brain, []);
  assert.equal(await c.h.handle('what is the weather like?'), 'brain says hi'); assert.deepEqual(c.brain, ['what is the weather like?']);
  assert.equal(await c.h.handle('please resume the sandbox with 4821 and also status'), 'brain says hi', 'a sentence is not a command');
  assert.equal(await c.h.handle('   '), null);
});

test('resume: needs a one-time code from "resume", valid 5 minutes, single use; a wrong code or a bare code does nothing', async () => {
  const c = chat();
  assert.match(await c.h.handle('resume 4821'), /not valid or has expired/); assert.equal(c.resumed, 0, 'no code was issued yet');
  assert.match(await c.h.handle('resume'), /reply `resume 4821` within 5 minutes/);
  assert.match(await c.h.handle('resume 1111'), /not the code/); assert.equal(c.resumed, 0);
  assert.match(await c.h.handle('resume 4821'), /not valid or has expired/, 'a wrong try cancels the code');
  await c.h.handle('resume'); c.t += 6 * 60000; assert.match(await c.h.handle('resume 4821'), /expired/); assert.equal(c.resumed, 0);
  await c.h.handle('resume'); assert.equal(await c.h.handle('resume 4821'), 'resumed'); assert.equal(c.resumed, 1);
  assert.match(await c.h.handle('resume 4821'), /not valid/, 'single use'); assert.equal(c.resumed, 1);
});

// ---- the remote speaker tier -------------------------------------------------------------------------------------------------------------
const call = (id, name, args = {}) => [{ type: 'tool_call', id, name, args }, { type: 'done' }];
const say = text => [{ type: 'token', text }, { type: 'done' }];
function orc(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-remote-')), c = { ran: [], turns: [] };
  const bus = createBus(); c.sessions = createSessionStore(dir);
  const tool = (name, over = {}) => ({ name, description: name, params: {}, async run(a, ctx) { c.ran.push(name); c.turns.push(ctx.turn); return `${name} ok`; }, ...over });
  c.tools = createToolRunner([tool('get_time'), tool('stockman_status'), tool('open_app'), tool('close_app', { risk: 'confirm' }), tool('remember', { needsClean: true }), tool('pc_run'), tool('media_control')]);
  c.fp = createFakeProvider(script);
  const providers = createRegistry(); providers.add(NullProvider); providers.add(c.fp);
  c.orc = createOrchestrator({ bus, sessions: c.sessions, providers, tools: c.tools, getConfig: () => ({ ...DEFAULTS, provider: c.fp.id }), systemPrompt, promptInfo: () => ({}), fastPath: async text => instant(text, { now: new Date() }) });
  c.s = c.sessions.create(); c.sessions.save(c.s);
  c.toolMsgs = () => c.sessions.load(c.s.id).messages.filter(m => m.role === 'tool').map(m => m.content);
  return c;
}

test("remote turn: read-only tools run (tainted turn, speaker 'remote'); the PC, apps, media, confirm and memory-write tools are refused with the chat text", async () => {
  const c = orc([call('a', 'get_time'), call('b', 'stockman_status'), call('c', 'open_app'), call('d', 'close_app'), say('done'), call('e', 'remember'), call('f', 'pc_run'), call('g', 'media_control'), say('done too')]);
  await c.orc.send(c.s.id, 'do the first part of that', { source: 'text', speaker: 'remote' });
  await c.orc.send(c.s.id, 'and the second part', { source: 'text', speaker: 'remote' });
  assert.deepEqual(c.ran, ['get_time', 'stockman_status']);
  assert.ok(c.turns.every(t => t.speaker === 'remote' && t.tainted === true));
  const refused = c.toolMsgs().filter(m => /^Error: I don't do that over chat/.test(m)); assert.equal(refused.length, 5);
});

test('remote turn: an unknown speaker string still fails closed as a guest, and the owner is unchanged', async () => {
  const a = orc([call('a', 'get_time'), say('x')]); await a.orc.send(a.s.id, 'use your clock tool please', { source: 'text', speaker: 'whoever' });
  assert.deepEqual(a.ran, ['get_time']); assert.equal(a.turns[0].speaker, 'guest');
  const b = orc([call('a', 'open_app'), say('x')]); await b.orc.send(b.s.id, 'use your app tool please', { source: 'text' });
  assert.deepEqual(b.ran, ['open_app'], 'the owner at the PC still runs everything');
});

// ---- the real catalog: exactly this list runs for a remote turn, everything else is refused ------------------------------------------------------------
const { toolDeps } = require('./helpers/tool-deps');
const { createTaskTools } = require('../src/core/tools/tasks');
const { loadGroups, buildCatalog } = require('../src/core/skills');
const REMOTE_TEXT = "Error: I don't do that over chat. Do it on the PC. This is a rule for chat, not a fault: nothing is broken or disconnected, and retrying will not change it.";
const ALLOWED = ['get_time', 'more_skills', 'find_tools', 'jarvis_status', 'list_timers', 'set_reminder', 'cancel_timer', 'lookup_knowledge', 'read_article', 'web_search', 'web_open', 'news_headlines', 'get_weather', 'weather_alerts', 'weather_threat', 'sports_scores',
  'calculate', 'solve_equation', 'integrate', 'differentiate', 'statistics', 'convert_units', 'physics_constant', 'date_calc', 'get_lyrics', 'find_song_by_lyric',
  'recall_chats', 'memory_about', 'memory_list', 'list_show', 'list_add', 'list_remove', 'list_add_usual', 'list_price', 'price_check', 'price_record', 'trip_plan', 'trip_cancel', 'trip_status', 'trip_show', 'trip_history', 'commute_time', 'place_list', 'vehicle_show', 'stockman_status', 'stockman_research', 'stockman_stock', 'stockman_market', 'stockman_trades', 'stockman_scoreboard', 'stockman_risk', 'stockman_watch',
  'self_diagnostics', 'skills_list', 'analytics_summary', 'self_config', 'get_system_stats', 'process_top', 'connectivity_status', 'web_research'];
// tools that act on, or read, the owner's PC: these must stay refused over chat
const MUST_DENY = ['open_app', 'close_app', 'focus_window', 'list_windows', 'find_files', 'open_path', 'move_files', 'delete_to_recycle_bin', 'set_system_volume', 'lock_screen', 'power', 'window_arrange', 'end_unresponsive_app',
  'clipboard_read', 'clipboard_write', 'clipboard_history', 'screenshot', 'screen_look', 'read_document', 'search_file_text', 'list_recent_files', 'copy_files', 'zip_files', 'browser_open_url', 'browser_read_page', 'browser_history_search',
  'media_control', 'youtube_music', 'ytm_play_library', 'set_timer', 'set_alarm', 'monitor_set', 'routine_close', 'task_run', 'task_control', 'globe_focus', 'open_dashboard', 'self_log',
  'audio_output_set', 'brightness_set', 'wifi_set', 'bluetooth_set', 'remember', 'forget_memory', 'list_clear', 'phone_card', 'place_save', 'place_forget', 'vehicle_set'];
test('remote over the real catalog: the allowed list runs, every other tool is refused with the chat text, and the PC-side tools are all in the refused set', async () => {
  const d = toolDeps(); d.tasks = createTaskTools({ runner: {} });
  const cat = buildCatalog(loadGroups(d)), called = [];
  const groups = cat.groups.map(g => ({ ...g, tools: g.tools.map(t => ({ ...t, run: async () => { called.push(t.name); return 'ok'; } })) }));
  const tools = groups.flatMap(g => g.tools), runner = createToolRunner(tools, { groups }), names = tools.map(t => t.name);
  for (const a of ALLOWED) assert.ok(names.includes(a), `allowlisted ${a} exists`);
  for (const m of MUST_DENY) { assert.ok(names.includes(m), `${m} exists`); assert.ok(!ALLOWED.includes(m), `${m} must not be allowed`); }
  const argsFor = t => { const out = {}, props = t.params?.properties || {}; for (const k of t.params?.required || []) { const p = props[k] || {}; out[k] = p.enum ? p.enum[0] : p.type === 'integer' || p.type === 'number' ? 1 : p.type === 'boolean' ? true : p.type === 'array' ? [] : p.type === 'object' ? {} : 'x'; } return out; };
  for (const t of tools) {
    called.length = 0;
    const r = await runner.run(t.name, argsFor(t), { turn: { source: 'text', tainted: true, speaker: 'remote' } });
    if (ALLOWED.includes(t.name)) assert.deepEqual(called, [t.name], `${t.name} should run for a remote turn (${r.text})`);
    else { assert.equal(r.text, REMOTE_TEXT, `${t.name} must be refused over chat`); assert.deepEqual(called, [], `${t.name} must not run`); }
  }
});

test('the car from the phone: vehicle_set runs on the paired phone own clean turn only, never Discord and never after outside text', async () => {
  const d = toolDeps();
  const cat = buildCatalog(loadGroups(d)), called = [];
  const tools = cat.groups.flatMap(g => g.tools).map(t => ({ ...t, run: async () => { called.push(t.name); return 'ok'; } }));
  const runner = createToolRunner(tools, { groups: cat.groups });
  const args = { year: 1996, make: 'Buick', model: 'LeSabre' };
  const phone = { source: 'text', tainted: true, speaker: 'remote', channel: 'phone', readOutside: false };
  await runner.run('vehicle_set', args, { turn: phone });
  assert.deepEqual(called, ['vehicle_set']);
  called.length = 0;
  assert.equal((await runner.run('vehicle_set', args, { turn: { source: 'text', tainted: true, speaker: 'remote' } })).text, REMOTE_TEXT);   // Discord
  assert.match((await runner.run('vehicle_set', args, { turn: { ...phone, readOutside: true } })).text, /^Error/);   // read a page this turn
  assert.equal((await runner.run('place_save', { name: 'home', address: 'x' }, { turn: phone })).text, REMOTE_TEXT);   // home stays PC-only
  assert.deepEqual(called, []);
});

test('brainFallback: names the failure instead of a blank-sounding line', () => {
  assert.match(brainFallback({ reply: '', error: 'Ollama is not running' }), /offline.*Ollama/);
  assert.match(brainFallback({ reply: '', error: 'Model timed out' }), /could not answer.*timed out/);
  assert.equal(brainFallback({ reply: '' }), 'I have nothing to say to that.');
  assert.equal(brainFallback(undefined), 'I have nothing to say to that.');
});

// a brain that returns null (a Discord turn that a quicker follow-up replaced: main.js returns null for r.superseded) posts nothing at all
test('a null brain reply passes through the chat and the bot posts nothing for it, while the next message is still answered', async () => {
  const chat = createRemoteChat({ brain: async t => (t === 'first' ? null : `got ${t}`), status: async () => 's', research: async () => 'r', pause: async () => 'p', resume: async () => 'u' });
  assert.equal(await chat.handle('first'), null);
  const { d, bot } = rig({ handler: t => chat.handle(t) });
  d.say(OWNER, 'baseline');
  await bot.tick();
  d.say(OWNER, 'first'); d.say(OWNER, 'second');
  assert.deepEqual(await bot.tick(), { handled: 2 });
  assert.deepEqual(d.posts.map(p => p.content), ['got second']);
});

test('bot: polls every 4 s while a conversation is going, every 15 s when quiet; errors still back off', async () => {
  const d = fakeDiscord(), delays = [];
  let t = 0, fire = null;
  const bot = createDiscordBot({ policy: policyFor(true), fetch: d.fetch, env: ENV, handler: async x => `echo: ${x}`, enabled: () => true, now: () => t,
    setTimer: (fn, ms) => { delays.push(ms); fire = fn; return {}; }, clearTimer: () => {} });
  const step = async ms => { t += ms; await fire(); };
  bot.start();
  assert.deepEqual(delays, [4000]);
  await step(4000);                       // baseline, just started: still the quick pace
  assert.equal(delays.at(-1), 4000);
  await step(130000);                     // nothing for over 2 minutes: quiet pace
  assert.equal(delays.at(-1), 15000);
  d.say(OWNER, 'hello');
  await step(15000);                      // a message: back to the quick pace
  assert.equal(delays.at(-1), 4000);
  assert.deepEqual(d.posts.map(p => p.content), ['echo: hello']);
  d.throttle = 1;
  await step(4000);                       // a rate limit waits what Discord said, not the poll pace
  assert.ok(delays.at(-1) < 4000);
  bot.stop();
});
