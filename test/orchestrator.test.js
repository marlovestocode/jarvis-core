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
const { createPresence } = require('../src/core/presence');

function setup(provider, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-orc-'));
  const bus = createBus();
  const events = [];
  bus.on('*', ev => events.push(ev));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider);
  providers.add(provider);
  const ran = [];
  const tools = opts.tools || createToolRunner([{
    name: 'get_time', description: 't', params: {}, async run(a) { ran.push(a); return 'NOON'; },
  }]);
  const orc = createOrchestrator({
    bus, sessions, providers, tools,
    getConfig: () => ({ ...DEFAULTS, provider: provider.id }),
    ...opts.orc,
  });
  const s = sessions.create(); sessions.save(s);
  return { bus, events, sessions, orc, s, ran };
}
const of = (events, type) => events.filter(e => e.type === type);
// the turn's phase channel (presence.js derives the legacy 'state' event from it; the orchestrator no longer writes that)
const states = events => of(events, 'turn.phase').map(e => e.phase);

test('text turn: user + assistant saved, the committed reply emitted once (reply gate), ends phase idle', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'Hel' }, { type: 'token', text: 'lo' }, { type: 'done' }]);
  const { events, sessions, orc, s } = setup(fp);
  const res = await orc.send(s.id, 'hi', { source: 'text' });
  assert.equal(res.reply, 'Hello');
  assert.equal(res.stopped, false);
  assert.equal(res.error, undefined);
  assert.deepEqual(sessions.load(s.id).messages.map(m => [m.role, m.content]), [['user', 'hi'], ['assistant', 'Hello']]);
  assert.deepEqual(of(events, 'token').map(e => e.text), ['Hello']);
  assert.equal(of(events, 'draft').length, 2, 'one text-free draft event per streamed token');
  assert.deepEqual(states(events), ['thinking', 'idle']);
  assert.equal(of(events, 'provider')[0].id, 'fake');
  assert.equal(of(events, 'context').length, 1);
  assert.equal(orc.busy, false);
});

test('voice turn: the phase channel ends idle too; presence leaves the orb to the voice controller', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'ok' }, { type: 'done' }]);
  const { events, orc, s } = setup(fp);
  await orc.send(s.id, 'hi', { source: 'voice' });
  assert.deepEqual(states(events), ['thinking', 'idle']);
  assert.ok(of(events, 'turn.phase').every(e => e.source === 'voice'));
  assert.equal(of(events, 'state').length, 0, 'the orchestrator never writes the legacy state event');
});

test('tool turn: tool_call → tool start/end events, tool message saved, provider called again, final reply', async () => {
  const fp = createFakeProvider([
    [{ type: 'tool_call', id: 'c1', name: 'get_time', args: { a: 1 } }, { type: 'done' }],
    [{ type: 'token', text: 'It is noon' }, { type: 'done' }],
  ]);
  const { events, sessions, orc, s, ran } = setup(fp);
  const res = await orc.send(s.id, 'time?', { source: 'text' });
  assert.equal(res.reply, 'It is noon');
  assert.deepEqual(ran, [{ a: 1 }]);
  assert.deepEqual(of(events, 'tool').map(e => [e.id, e.name, e.phase, e.ok]), [['c1', 'get_time', 'start', undefined], ['c1', 'get_time', 'end', true]]);
  assert.equal(fp.calls.length, 2);
  const msgs = sessions.load(s.id).messages;
  const tm = msgs.find(m => m.role === 'tool');
  assert.deepEqual([tm.content, tm.toolCallId, tm.name], ['NOON', 'c1', 'get_time']);
  assert.ok(fp.calls[1].messages.some(m => m.role === 'tool' && m.content === 'NOON'));
  assert.equal(msgs.at(-1).content, 'It is noon');
  assert.ok(Array.isArray(fp.calls[0].tools) && fp.calls[0].tools[0].name === 'get_time');
});

test('network citations belong to their turn, persist, and are never sent to the model', async () => {
  let ctx;
  const tools = createToolRunner([{ name: 'get_weather', params: {}, run: async () => { ctx.bus.emit('net', { source: 'weather', host: 'api.open-meteo.com', ok: true, cached: true, ageMs: 120000 }); return 'weather'; } }]);
  const fp = createFakeProvider([
    [{ type: 'tool_call', id: 'w', name: 'get_weather' }, { type: 'done' }],
    [{ type: 'token', text: 'Fine weather' }, { type: 'done' }],
    [{ type: 'token', text: 'Hi' }, { type: 'done' }],
  ]);
  ctx = setup(fp, { tools });
  await ctx.orc.send(ctx.s.id, 'weather');
  const reply = ctx.sessions.load(ctx.s.id).messages.at(-1);
  assert.equal(reply.lookups[0].host, 'api.open-meteo.com');
  await ctx.orc.send(ctx.s.id, 'hi');
  assert.equal(ctx.sessions.load(ctx.s.id).messages.at(-1).lookups, undefined);
  assert.ok(fp.calls.at(-1).messages.every(m => !('lookups' in m)));
});

test('a repeated identical tool call is not run again and the model is told to answer', async () => {
  const fp = createFakeProvider([
    [{ type: 'tool_call', id: 'a', name: 'get_time', args: {} }, { type: 'done' }],
    [{ type: 'tool_call', id: 'b', name: 'get_time', args: {} }, { type: 'done' }],
    [{ type: 'token', text: 'It is noon.' }, { type: 'done' }],
  ]);
  const { orc, s, ran, sessions } = setup(fp);
  const res = await orc.send(s.id, 'time?', { source: 'text' });
  assert.equal(res.reply, 'It is noon.');
  assert.equal(ran.length, 1);
  const tool = sessions.load(s.id).messages.filter(m => m.role === 'tool');
  assert.match(tool[1].content, /already made this exact call/);
});

test('tool loop capped at 5 rounds; a model that still asks for tools after the last-chance round → error Too many tool rounds', async () => {
  const fp = createFakeProvider(Array.from({ length: 7 }, (_, i) => [{ type: 'tool_call', id: `c${i}`, name: 'get_time', args: { n: i } }, { type: 'done' }]));
  const { events, orc, s, ran, sessions } = setup(fp);
  const res = await orc.send(s.id, 'loop', { source: 'text' });
  assert.equal(res.error, 'Too many tool rounds');
  assert.equal(ran.length, 5);
  assert.equal(fp.calls.length, 7, 'five rounds, the sixth ask, and one last round with no tools');
  assert.equal(fp.calls[6].tools, undefined, 'the last-chance round offers no tools');
  assert.deepEqual(states(events).slice(-2), ['error', 'idle']);
  assert.equal(sessions.load(s.id).messages.at(-1).error, 'Too many tool rounds');
});

test('stop() mid-stream: partial reply saved with stopped:true, result.stopped true', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'part' }, { type: 'hang' }]);
  const { events, sessions, orc, s } = setup(fp);
  const p = orc.send(s.id, 'go', { source: 'text' });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(orc.busy, true);
  orc.stop();
  const res = await p;
  assert.equal(res.stopped, true);
  assert.equal(res.reply, 'part');
  const last = sessions.load(s.id).messages.at(-1);
  assert.deepEqual([last.role, last.content, last.stopped], ['assistant', 'part', true]);
  assert.equal(states(events).at(-1), 'idle');
});

test('stop() is honored even when the provider ignores the signal', async () => {
  const deaf = { id: 'deaf', label: 'Deaf', capabilities: { tools: false }, async status() { return { ready: true, detail: '' }; },
    async *chat() { yield { type: 'token', text: 'x' }; await new Promise(() => {}); } };
  const { orc, s } = setup(deaf);
  const p = orc.send(s.id, 'go', { source: 'text' });
  await new Promise(r => setTimeout(r, 20));
  orc.stop();
  const res = await p;
  assert.equal(res.stopped, true);
});

test('silence timeout: partial kept, error Model timed out, state error then idle', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'half' }, { type: 'hang' }]);
  const { events, sessions, orc, s } = setup(fp, { orc: { timeoutMs: 50 } });
  const res = await orc.send(s.id, 'go', { source: 'text' });
  assert.equal(res.error, 'Model timed out');
  assert.equal(res.reply, 'half');
  const last = sessions.load(s.id).messages.at(-1);
  assert.deepEqual([last.content, last.error], ['half', 'Model timed out']);
  assert.deepEqual(states(events).slice(-2), ['error', 'idle']);
});

test('silence timer resets on every chunk', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'a' }, { type: 'token', text: 'b' }, { type: 'token', text: 'c' }, { type: 'done' }], { delayMs: 30 });
  const { orc, s } = setup(fp, { orc: { timeoutMs: 50 } });
  const res = await orc.send(s.id, 'go', { source: 'text' });
  assert.equal(res.error, undefined);
  assert.equal(res.reply, 'abc');
});

test('provider throws: error saved on message, state error', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'x' }, { type: 'throw', message: 'GPU on fire' }]);
  const { events, sessions, orc, s } = setup(fp);
  const res = await orc.send(s.id, 'go', { source: 'text' });
  assert.equal(res.error, 'GPU on fire');
  assert.equal(sessions.load(s.id).messages.at(-1).error, 'GPU on fire');
  assert.ok(states(events).includes('error'));
  assert.equal(of(events, 'turn.phase').find(e => e.phase === 'error').detail, 'GPU on fire');
});

// was: "send while busy rejects with Error(BUSY)" at once. A request now waits for the running turn (turn/queue.js) and only gets BUSY when
// its lane's cap runs out; a same-session follow-up replaces the running turn instead (test/reply-gate.test.js G5, test/turn-queue.test.js).
test('send while another session turn runs waits, and rejects with Error(BUSY) only when the lane cap runs out', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const fp = createFakeProvider([{ type: 'hang' }]);
    const { sessions, orc, s } = setup(fp, { orc: { queueWaitMs: { text: 500 } } });
    const other = sessions.create(); sessions.save(other);
    const p = orc.send(s.id, 'one', { source: 'text' });
    await new Promise(r => setImmediate(r));
    assert.equal(orc.busy, true);
    const two = orc.send(other.id, 'two', { source: 'text' });
    const caught = two.catch(e => e);
    await new Promise(r => setImmediate(r));
    test.mock.timers.tick(499);
    await new Promise(r => setImmediate(r));
    assert.equal(orc.busy, true, 'still waiting inside the cap');
    test.mock.timers.tick(2);
    assert.equal((await caught).message, 'BUSY');
    orc.stop();
    await p;
    assert.deepEqual(sessions.load(s.id).messages.filter(m => m.role === 'user').map(m => m.content), ['one']);
    assert.deepEqual(sessions.load(other.id).messages, [], 'the request that gave up left nothing behind');
    assert.equal(orc.busy, false);
  } finally { test.mock.timers.reset(); }
});

test('contextMax 130: only the newest messages that fit are sent (content plus per-message overhead); session keeps all', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'k' }, { type: 'done' }], { contextMax: 130 });
  const { sessions, orc, s } = setup(fp, { tools: createToolRunner([]) });   // no tool definitions: only messages count here
  const full = sessions.load(s.id);
  for (let i = 0; i < 10; i++) full.messages.push({ role: i % 2 ? 'assistant' : 'user', content: String(i).repeat(100) });
  sessions.save(full);
  await orc.send(s.id, 'Q'.repeat(150), { source: 'text' });
  const sent = fp.calls[0].messages;
  const chars = sent.reduce((n, m) => n + m.content.length, 0);
  assert.ok(chars <= 520, 'sent ' + chars + ' chars');
  assert.equal(sent.at(-1).content, 'Q'.repeat(150));
  assert.deepEqual(sent.map(m => m.content[0]), ['8', '9', 'Q']);
  assert.equal(sessions.load(s.id).messages.length, 12);
});

test('huge message alone is still sent even if it exceeds contextMax', async () => {
  const fp = createFakeProvider([{ type: 'done' }], { contextMax: 10 });
  const { orc, s } = setup(fp);
  await orc.send(s.id, 'Z'.repeat(1000), { source: 'text' });
  assert.equal(fp.calls[0].messages.length, 1);
});

test('tools not passed to provider when capabilities.tools is false', async () => {
  const fp = createFakeProvider([{ type: 'done' }], { tools: false });
  const { orc, s } = setup(fp);
  await orc.send(s.id, 'x', { source: 'text' });
  assert.equal(fp.calls[0].tools, undefined);
});

test('alts/prob forwarded on draft events, never the text of the token or its alternatives', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'a', prob: 0.3, alts: [{ text: 'b', prob: 0.2 }] }, { type: 'reasoning', text: 'hmmm' }, { type: 'done' }]);
  const { events, orc, s } = setup(fp);
  await orc.send(s.id, 'x', { source: 'text' });
  const d = of(events, 'draft')[0];
  assert.equal(d.prob, 0.3);
  assert.deepEqual(d.alts, [{ prob: 0.2 }]);
  assert.equal(d.text, undefined);
  assert.deepEqual(of(events, 'reasoning').map(e => e.chars), [4]);
  assert.equal(of(events, 'reasoning')[0].text, undefined);
});

test('unknown session id creates a new chat', async () => {
  const { orc, sessions } = setup(createFakeProvider([{ type: 'done' }], { id: 'other' }));
  const res = await orc.send(null, 'hello', { source: 'text' });
  assert.ok(res.sessionId);
  assert.equal(sessions.load(res.sessionId).messages[0].content, 'hello');
});

// ---- brain hooks: system prompt, routing, turn stats ----
function setupBrain(provider, extra = {}) {
  return setup(provider, { orc: {
    systemPrompt: ctx => `SYS source=${ctx.source} tools=${ctx.tools.map(t => t.name).join(',')} model=${ctx.model}`,
    route: (text, ctx) => ({ tier: /hard/.test(text) ? 'deep' : 'fast', think: /hard/.test(text), reason: 'test', source: ctx.source }),
    ...extra,
  } });
}

test('system prompt is sent first on every round and never saved', async () => {
  const fp = createFakeProvider([
    [{ type: 'tool_call', id: 'c1', name: 'get_time', args: {} }, { type: 'done' }],
    [{ type: 'token', text: 'ok' }, { type: 'done' }],
  ]);
  fp.resolveModel = hints => (hints.tier === 'fast' ? 'small' : 'big');
  const { orc, s, sessions } = setupBrain(fp);
  await orc.send(s.id, 'hard question', { source: 'voice' });
  for (const call of fp.calls) {
    assert.equal(call.messages[0].role, 'system');
    assert.equal(call.messages[0].content, 'SYS source=voice tools=get_time model=big');
  }
  assert.ok(sessions.load(s.id).messages.every(m => m.role !== 'system'));
});

test('route hints reach the provider and a route event is emitted', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'hey' }, { type: 'done' }]);
  fp.resolveModel = hints => (hints.tier === 'fast' ? 'small' : 'big');
  const { orc, s, events } = setupBrain(fp);
  await orc.send(s.id, 'hi', { source: 'text' });
  assert.deepEqual(fp.calls[0].hints, { tier: 'fast', think: false, reason: 'test', source: 'text' });
  const r = of(events, 'route')[0];
  assert.deepEqual([r.tier, r.think, r.model], ['fast', false, 'small']);
});

test('turn event carries model, tokens and speed', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'a' }, { type: 'token', text: 'b' }, { type: 'done', usage: { promptTokens: 40, completionTokens: 20, evalMs: 400 } }]);
  fp.resolveModel = () => 'big';
  const { orc, s, events } = setupBrain(fp);
  await orc.send(s.id, 'hard one', { source: 'text' });
  const t = of(events, 'turn')[0];
  assert.equal(t.model, 'big');
  assert.equal(t.completionTokens, 20);
  assert.equal(t.promptTokens, 40);
  assert.equal(t.tps, 50);
  assert.equal(t.think, true);
  assert.ok(t.ms >= 0);
});

test('system prompt counts toward the context window', async () => {
  const fp = createFakeProvider([{ type: 'done' }], { contextMax: 100 });
  const { orc, s, sessions } = setup(fp, { orc: { systemPrompt: () => 'S'.repeat(200) } });
  const full = sessions.load(s.id);
  for (let i = 0; i < 4; i++) full.messages.push({ role: i % 2 ? 'assistant' : 'user', content: String(i).repeat(100) });
  sessions.save(full);
  await orc.send(s.id, 'Q'.repeat(50), { source: 'text' });
  const sent = fp.calls[0].messages;
  assert.equal(sent[0].role, 'system');
  const chars = sent.reduce((n, m) => n + m.content.length, 0);
  assert.ok(chars <= 400, `sent ${chars} chars`);
  assert.equal(sent.at(-1).content, 'Q'.repeat(50));
});

test('hints.tools === false: no tools sent and the prompt lists none', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'hi' }, { type: 'done' }]);
  const seen = [];
  const { orc, s } = setup(fp, { orc: { systemPrompt: ctx => { seen.push(ctx); return 'S'; }, route: () => ({ tier: 'fast', think: false, tools: false }) } });
  await orc.send(s.id, 'hello', { source: 'text' });
  assert.equal(fp.calls[0].tools, undefined);
  assert.deepEqual(seen[0].tools, []);
  assert.equal(seen[0].brief, true);
});

test('skill fast path: answers without the model, records history, silent voice reply stays silent', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'MODEL' }, { type: 'done' }]);
  const fastPath = async (text, { source }) => (/^pause$/.test(text) ? { reply: source === 'voice' ? '' : 'Paused.', record: 'Paused.', tool: 'media_control', ok: true } : null);
  const { events, sessions, orc, s } = setup(fp, { orc: { fastPath } });
  const v = await orc.send(s.id, 'pause', { source: 'voice' });
  assert.equal(v.reply, ''); assert.equal(v.skill, 'media_control');
  assert.equal(of(events, 'token').length, 0);
  assert.deepEqual(of(events, 'tool').map(e => [e.name, e.phase]), [['media_control', 'start'], ['media_control', 'end']]);
  assert.deepEqual(sessions.load(s.id).messages.map(m => [m.role, m.content, !!m.silent]), [['user', 'pause', false], ['assistant', 'Paused.', true]]);
  const t = await orc.send(s.id, 'pause', { source: 'text' });
  assert.equal(t.reply, 'Paused.');
  assert.deepEqual(of(events, 'token').map(e => e.text), ['Paused.']);
  const m = await orc.send(s.id, 'hello there', { source: 'text' });
  assert.equal(m.reply, 'MODEL');   // not a skill: the model answers
});

test('skill fast path that throws falls back to the model', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'MODEL' }, { type: 'done' }]);
  const { orc, s } = setup(fp, { orc: { fastPath: async () => { throw new Error('host down'); } } });
  assert.equal((await orc.send(s.id, 'pause', { source: 'text' })).reply, 'MODEL');
});

test('promptInfo may be async (media line reaches the system prompt)', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'ok' }, { type: 'done' }]);
  const { orc, s } = setup(fp, { orc: { systemPrompt: ({ media }) => `SYS ${media}`, promptInfo: async () => ({ media: 'Media: playing X.' }) } });
  await orc.send(s.id, 'hi', { source: 'text' });
  assert.equal(fp.calls[0].messages[0].content, 'SYS Media: playing X.');
});

test('contextMax: tool definitions and room for the answer are taken out of the history budget', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'k' }, { type: 'done' }], { contextMax: 1000 });   // 4000 chars
  const { sessions, orc, s } = setup(fp);
  const full = sessions.load(s.id);
  for (let i = 0; i < 10; i++) full.messages.push({ role: i % 2 ? 'assistant' : 'user', content: String(i).repeat(600) });
  sessions.save(full);
  await orc.send(s.id, 'Q'.repeat(100), { source: 'text' });
  const sent = fp.calls[0].messages;
  const specChars = JSON.stringify(fp.calls[0].tools).length;
  assert.ok(specChars > 0);
  const chars = sent.reduce((n, m) => n + m.content.length, 0);
  assert.ok(chars + specChars * 1.3 + 400 <= 4000, `history ${chars} + tools ${specChars} must leave room in 4000 chars`);
  assert.equal(sent.at(-1).content, 'Q'.repeat(100));
  assert.ok(sent.length < 11);
});

test('stamp: each user message carries its own send time to the provider, the same text every turn, and history stays clean', async () => {
  const fp = createFakeProvider([[{ type: 'tool_call', id: 'c1', name: 'get_time', args: {} }, { type: 'done' }], [{ type: 'token', text: 'ok' }, { type: 'done' }]]);
  const { sessions, orc, s } = setup(fp, { orc: { stamp: d => `Now: ${d.getTime()}.`, systemPrompt: () => 'SYS' } });
  await orc.send(s.id, 'first', { source: 'text' });
  await new Promise(r => setTimeout(r, 5));
  await orc.send(s.id, 'second', { source: 'text' });
  const users = c => c.messages.filter(m => m.role === 'user').map(m => m.content);
  const saved = sessions.load(s.id).messages.filter(m => m.role === 'user');
  assert.deepEqual(saved.map(m => m.content), ['first', 'second']);
  assert.ok(saved[0].at > 0 && saved[1].at > saved[0].at);
  assert.deepEqual(users(fp.calls[0]), [`first\n\nNow: ${saved[0].at}.`]);
  assert.deepEqual(users(fp.calls[1]), users(fp.calls[0]));                               // the tool round: same prompt
  assert.deepEqual(users(fp.calls[2]), [`first\n\nNow: ${saved[0].at}.`, `second\n\nNow: ${saved[1].at}.`]);   // the old message is byte-identical
  assert.equal(fp.calls[0].messages[0].content, 'SYS');
  // a message from before stamps existed (no `at`) is sent as it is
  const old = sessions.create(); old.messages.push({ role: 'user', content: 'old' }, { role: 'assistant', content: 'a' }); sessions.save(old);
  await orc.send(old.id, 'new', { source: 'text' });
  assert.equal(users(fp.calls.at(-1))[0], 'old');
});

// --- W1: the memory block in the turn ---
function fakeBlock({ memo = 'Relevant from memory: Rex is a dog', ids = [7, 8], fail = false } = {}) {
  const calls = { forTurn: [], afterTurn: [], onUserMessage: [] };
  return {
    calls,
    async forTurn(a) { calls.forTurn.push(a); if (fail) throw new Error('recall broke'); return { memo, ids }; },
    afterTurn(a) { calls.afterTurn.push(a); },
    onUserMessage(a) { calls.onUserMessage.push(a); return false; },
  };
}

test('memory: the memo is on the current user message; only the newest message renders it', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'ok' }, { type: 'done' }]);
  const block = fakeBlock();
  const { sessions, orc, s } = setup(fp, { orc: { memoryBlock: block, stamp: d => `Now: ${d.getTime()}.`, systemPrompt: () => 'SYS' } });
  await orc.send(s.id, 'how is Rex', { source: 'text' });
  const saved = sessions.load(s.id).messages.filter(m => m.role === 'user');
  assert.equal(saved[0].memo, 'Relevant from memory: Rex is a dog');
  assert.equal(saved[0].content, 'how is Rex', 'history text stays clean');
  const users = c => c.messages.filter(m => m.role === 'user').map(m => m.content);
  assert.deepEqual(users(fp.calls[0]), [`Relevant from memory: Rex is a dog\n\nRequest: how is Rex\n\nNow: ${saved[0].at}.`], 'the request comes after the memo, right before its time');
  block.forTurn = async () => ({ memo: 'Relevant from memory: something else', ids: [9] });
  await orc.send(s.id, 'and his vet?', { source: 'text' });
  assert.equal(users(fp.calls[1])[0], `how is Rex\n\nNow: ${saved[0].at}.`, 'the older message no longer carries its memo');
  assert.equal(sessions.load(s.id).messages[0].memo, 'Relevant from memory: Rex is a dog', 'the saved memo stays for the UI');
  assert.match(users(fp.calls[1])[1], /something else/);
});

test('memory: system prompt identical across two turns with the same profile', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'ok' }, { type: 'done' }]);
  const { orc, s } = setup(fp, { orc: { memoryBlock: fakeBlock(), promptInfo: () => ({ memory: 'likes jazz', memoryIds: [1] }), systemPrompt: ({ memory }) => `SYS ${memory}` } });
  await orc.send(s.id, 'one', { source: 'text' });
  await orc.send(s.id, 'two', { source: 'text' });
  assert.equal(fp.calls[0].messages[0].content, 'SYS likes jazz');
  assert.equal(fp.calls[1].messages[0].content, fp.calls[0].messages[0].content);
});

test('memory: forTurn gets the previous user message, brief and the profile ids', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'ok' }, { type: 'done' }]);
  const block = fakeBlock();
  const { orc, s } = setup(fp, { orc: { memoryBlock: block, promptInfo: () => ({ memoryIds: [1, 2] }), systemPrompt: () => 'SYS', route: () => ({ tier: 'fast', tools: false }) } });
  await orc.send(s.id, 'tell me about the vet', { source: 'text' });
  await orc.send(s.id, 'when?', { source: 'text' });
  assert.deepEqual(block.calls.forTurn[1], { text: 'when?', previousUserText: 'tell me about the vet', brief: true, profileIds: [1, 2], sessionId: s.id });
});

test('memory: forTurn throwing → the turn still answers, no memo', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'fine' }, { type: 'done' }]);
  const { sessions, orc, s } = setup(fp, { orc: { memoryBlock: fakeBlock({ fail: true }) } });
  const r = await orc.send(s.id, 'hello', { source: 'text' });
  assert.equal(r.reply, 'fine');
  assert.equal(sessions.load(s.id).messages[0].memo, undefined);
});

test('memory: a tainted turn → afterTurn gets tainted: true', async () => {
  const fp = createFakeProvider([
    [{ type: 'tool_call', id: 'c1', name: 'lookup_knowledge', args: {} }, { type: 'done' }],
    [{ type: 'token', text: 'done' }, { type: 'done' }],
  ]);
  const block = fakeBlock();
  const tools = createToolRunner([{ name: 'lookup_knowledge', untrusted: true, description: 'w', params: {}, async run() { return 'page text'; } }]);
  const { orc, s } = setup(fp, { tools, orc: { memoryBlock: block } });
  await orc.send(s.id, 'read that page', { source: 'text' });
  assert.deepEqual(block.calls.afterTurn, [{ ids: [7, 8], tainted: true }]);
});

test('memory: "no, that\'s wrong" after a recall → onUserMessage gets the last ids', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'ok' }, { type: 'done' }]);
  const block = fakeBlock();
  const { orc, s, sessions } = setup(fp, { orc: { memoryBlock: block } });
  await orc.send(s.id, 'how is Rex', { source: 'text' });
  await orc.send(s.id, "no, that's wrong", { source: 'text' });
  assert.deepEqual(block.calls.onUserMessage[0], { text: 'how is Rex', lastIds: [] });
  assert.deepEqual(block.calls.onUserMessage[1], { text: "no, that's wrong", lastIds: [7, 8] });
  const other = sessions.create(); sessions.save(other);
  await orc.send(other.id, 'no', { source: 'text' });
  assert.deepEqual(block.calls.onUserMessage[2].lastIds, [], 'another chat has no last recall');
});

test('memory: a forgotten item is pruned from the saved memo; older messages send no memo at all', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'ok' }, { type: 'done' }]);
  const block = fakeBlock({ memo: 'HEADER\nRex is a dog\nRex likes walks', ids: [7, 8] });
  let dead = new Set();
  block.prune = (memo, ids) => {
    if (!ids.some(id => dead.has(id))) return null;
    const lines = memo.split('\n');
    const keep = ids.map((id, i) => [id, lines[i + 1]]).filter(([id]) => !dead.has(id));
    return { memo: keep.length ? [lines[0], ...keep.map(x => x[1])].join('\n') : '', ids: keep.map(x => x[0]) };
  };
  const { sessions, orc, s } = setup(fp, { orc: { memoryBlock: block } });
  await orc.send(s.id, 'how is Rex', { source: 'text' });
  dead = new Set([7]);
  block.forTurn = async () => ({ memo: '', ids: [] });
  await orc.send(s.id, 'forget that he is a dog', { source: 'text' });
  const first = fp.calls[1].messages.filter(m => m.role === 'user')[0].content;
  assert.equal(first, 'how is Rex', 'the older message goes to the model without any memo');
  const saved = sessions.load(s.id).messages[0];
  assert.deepEqual(saved.memoIds, [8]);
  assert.doesNotMatch(saved.memo, /Rex is a dog/);
  assert.match(saved.memo, /Rex likes walks/);
});

test('a reply that gives up or asks back, with a skill matched and no tool called, is retried once with the tool names', async () => {
  const fp = createFakeProvider([
    [{ type: 'token', text: 'Are you referring to the media queue or a specific playlist?' }, { type: 'done' }],
    [{ type: 'tool_call', id: 'c1', name: 'get_time', args: {} }, { type: 'done' }],
    [{ type: 'token', text: 'It is NOON.' }, { type: 'done' }],
  ]);
  const { orc, s, ran, events } = setup(fp, { orc: {
    route: () => ({ tier: 'deep', think: false, tools: true, steps: 2, reason: 'test' }),
    selectGroups: () => ['core', 'media'],
  } });
  const res = await orc.send(s.id, 'What are the next 12 songs in queue?', { source: 'text' });
  assert.equal(ran.length, 1, 'the tool was called after the nudge');
  assert.match(res.reply, /NOON/);
  assert.ok(events.some(e => e.type === 'log' && /gave up without trying a tool/.test(e.text)));
  const second = fp.calls[1].messages.map(m => m.content).join('\n');
  assert.match(second, /these tools are loaded for this request: get_time/);
});

test('a refusal with only core/knowledge matched is not retried (no skill area to try)', async () => {
  const fp = createFakeProvider([[{ type: 'token', text: 'I cannot do that.' }, { type: 'done' }]]);
  const { orc, s } = setup(fp, { orc: { route: () => ({ tier: 'deep', think: false, tools: true, steps: 1, reason: 'test' }), selectGroups: () => ['core', 'knowledge'] } });
  const res = await orc.send(s.id, 'do the impossible', { source: 'text' });
  assert.equal(fp.calls.length, 1);
  assert.match(res.reply, /cannot/);
});

test('append during a turn is kept: written into the in-flight session, not saved over', async () => {
  const fp = createFakeProvider([
    [{ type: 'tool_call', id: 'c1', name: 'get_time', args: {} }, { type: 'done' }],
    [{ type: 'token', text: 'It is noon' }, { type: 'done' }],
  ]);
  let orcRef; let handled;
  const tools = createToolRunner([{ name: 'get_time', description: 't', params: {}, async run() { handled = orcRef.append(s.id, { role: 'assistant', content: 'Timer done', proactive: true }); return 'NOON'; } }]);
  const { orc, sessions, s } = setup(fp, { tools });
  orcRef = orc;
  await orc.send(s.id, 'time?', { source: 'text' });
  assert.equal(handled, true);
  const msgs = sessions.load(s.id).messages;
  assert.ok(msgs.some(m => m.proactive && m.content === 'Timer done'), 'proactive message survived');
  const i = msgs.findIndex(m => m.proactive);
  assert.equal(msgs[i - 1].content, 'It is noon', 'lands after the turn, not between tool call and result');
  assert.equal(orc.append(s.id, { role: 'assistant', content: 'x' }), false, 'no turn running: caller saves itself');
});

// ---- turnId on events (corr) and the trace on the turn event (blueprint S1, S7) ----
test('every event of a turn carries its turnId as corr, including events a tool emits after an await; the turn event has the trace', async () => {
  let ctx;
  const tools = createToolRunner([{ name: 'get_weather', params: {}, run: async () => {
    await new Promise(r => setTimeout(r, 5));
    ctx.bus.emit('net', { source: 'weather', host: 'api.open-meteo.com', ok: true, cached: false, ageMs: 0 });
    await new Promise(r => setImmediate(r));
    ctx.bus.emit('log', { level: 'info', text: 'deep in a tool' });
    return 'weather';
  } }]);
  const fp = createFakeProvider([
    [{ type: 'tool_call', id: 'w', name: 'get_weather' }, { type: 'done' }],
    [{ type: 'token', text: 'Fine weather' }, { type: 'done' }],
  ]);
  ctx = setup(fp, { tools });
  await ctx.orc.send(ctx.s.id, 'weather');
  const turn = of(ctx.events, 'turn')[0];
  assert.equal(turn.turnId, `${ctx.s.id}:0`);
  for (const type of ['turn.phase', 'tool', 'net', 'token', 'reply', 'turn']) {
    const evs = of(ctx.events, type);
    assert.ok(evs.length, type);
    assert.ok(evs.every(e => e.corr === turn.turnId), `${type} carries corr`);
  }
  assert.ok(ctx.events.filter(e => e.type === 'log' && e.text === 'deep in a tool').every(e => e.corr === turn.turnId));
  assert.equal(of(ctx.events, 'reply')[0].turnId, turn.turnId, 'the reply event already named its turn');
  // the machine's trace rides on the turn event: [{ state, ms }] in the order the turn went through, ending DONE
  assert.ok(Array.isArray(turn.trace) && turn.trace.length >= 3);
  assert.deepEqual(turn.trace.slice(0, 2).map(x => x.state), ['IDLE', 'PERCEIVING']);
  assert.equal(turn.trace.at(-1).state, 'DONE');
  assert.ok(turn.trace.every(x => typeof x.state === 'string' && Number.isFinite(x.ms) && x.ms >= 0));
  assert.ok(turn.trace.some(x => x.state === 'EXECUTING') && turn.trace.some(x => x.state === 'COMPOSED'));
});

test('the next turn gets its own turnId; events outside a turn carry no corr', async () => {
  const fp = createFakeProvider([
    [{ type: 'token', text: 'one' }, { type: 'done' }],
    [{ type: 'token', text: 'two' }, { type: 'done' }],
  ]);
  const { bus, events, orc, s } = setup(fp);
  await orc.send(s.id, 'a', { source: 'text' });
  await orc.send(s.id, 'b', { source: 'text' });
  bus.emit('log', { level: 'info', text: 'after' });
  const turns = of(events, 'turn').map(e => e.turnId);
  assert.deepEqual(turns, [`${s.id}:0`, `${s.id}:2`]);
  assert.equal(events.at(-1).corr, undefined);
  assert.ok(of(events, 'token').every((e, i) => e.corr === turns[i]));
});

// ---- the state split (blueprint S5): the orchestrator writes turn.phase only; presence derives the legacy state ----
test('turn.phase carries turnId and source; presence turns a text turn into thinking then idle', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'Hello' }, { type: 'done' }]);
  const { bus, events, orc, s } = setup(fp);
  const presence = createPresence({ bus });
  await orc.send(s.id, 'hi', { source: 'text' });
  const phases = of(events, 'turn.phase');
  assert.deepEqual(phases.map(e => [e.phase, e.source, e.turnId]), [['thinking', 'text', `${s.id}:0`], ['idle', 'text', `${s.id}:0`]]);
  assert.deepEqual(of(events, 'state').map(e => e.state), ['thinking', 'idle']);
  assert.equal(presence.presence().busy, false);
});

test('a remote turn (Discord) changes neither the legacy orb state nor voice.mode, but is busy for the model', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'All quiet.' }, { type: 'done' }]);
  const { bus, events, orc, s } = setup(fp);
  const presence = createPresence({ bus });
  const during = [];
  presence.onChange(p => during.push([p.busy, p.localBusy]));
  const res = await orc.send(s.id, 'status?', { source: 'text', speaker: 'remote' });
  assert.equal(res.reply, 'All quiet.');
  assert.deepEqual(of(events, 'turn.phase').map(e => [e.phase, e.source]), [['thinking', 'remote'], ['idle', 'remote']]);
  assert.equal(of(events, 'state').length, 0);
  assert.equal(of(events, 'voice.mode').length, 0);
  assert.deepEqual(during, [[true, false], [false, false]]);
  assert.equal(of(events, 'token')[0].text, 'All quiet.', 'the reply itself still reaches its consumers');
});

test('a failing remote turn reports turn.phase error (for the log and metrics) without an orb error', async () => {
  const fp = createFakeProvider([[{ type: 'throw', message: 'GPU on fire' }]]);
  const { bus, events, orc, s } = setup(fp);
  createPresence({ bus });
  await orc.send(s.id, 'status?', { source: 'text', speaker: 'remote' });
  assert.equal(of(events, 'turn.phase').find(e => e.phase === 'error').detail, 'GPU on fire');
  assert.equal(of(events, 'state').length, 0);
});

test('a voice turn that fails ends error then idle on turn.phase; presence shows the error and leaves the idle to the voice controller', async () => {
  const fp = createFakeProvider([[{ type: 'throw', message: 'GPU on fire' }]]);
  const { bus, events, orc, s } = setup(fp);
  createPresence({ bus });
  bus.emit('voice.mode', { mode: 'listening' });
  await orc.send(s.id, 'hi', { source: 'voice' });
  assert.deepEqual(of(events, 'state').map(e => e.state), ['listening', 'thinking', 'error']);
  bus.emit('voice.mode', { mode: 'idle' });
  assert.equal(of(events, 'state').at(-1).state, 'idle');
});

test('an exception inside a turn still ends its phase (the orb must not stay on thinking)', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'x' }, { type: 'done' }]);
  const { events, orc, s } = setup(fp, { orc: { stamp: () => { throw new Error('stamp broke'); } } });
  await assert.rejects(orc.send(s.id, 'hi', { source: 'text' }), /stamp broke/);
  assert.deepEqual(of(events, 'turn.phase').map(e => e.phase), ['thinking', 'idle']);
  assert.equal(orc.busy, false);
});

// ---- the globe snapshot of a turn (entity-context spec §4): taken in send() for the owner only, before the queue ----

const GLOBE_STATE = () => ({ at: 5, mode: 'explore', center: { lat: 47.6397, lon: -122.3911 }, spanDeg: 6.3, layers: ['flights', 'ships'],
  selection: { kind: 'satellite', key: '44713', at: { lat: 12.3456, lon: -150.2468 }, sat: { group: 'starlink', altKm: 551.2, speedKmS: 7.6, periodMin: 95.4, inclDeg: 53 } } });
const fakeView = state => { let cur = state; const v = { reads: 0, current() { v.reads++; return cur; }, set(x) { cur = x; } }; return v; };
const toolCall = (id, name) => [{ type: 'tool_call', id, name, args: {} }, { type: 'done' }];
const sayIt = text => [{ type: 'token', text }, { type: 'done' }];

function globeSetup({ script, viewState, probe, route, selectGroups, live, orc = {} } = {}) {
  const seen = [], routes = [], picks = [];
  const tool = { name: 'probe', description: 'p', params: { type: 'object', properties: {} }, async run(a, ctx) { seen.push(ctx.globe); return probe ? probe(ctx) : 'ok'; } };
  const groups = [{ id: 'core', label: 'Core', triggers: [], tools: [tool] }];
  const tools = createToolRunner(groups.flatMap(g => g.tools), { groups });
  const fp = createFakeProvider(script || [toolCall('c1', 'probe'), sayIt('done')]);
  const c = setup(fp, { tools, orc: {
    viewState, ...(live ? { live } : {}),
    route: (t, o) => { routes.push({ t, o }); return route ? route(t, o) : { tier: 'deep', tools: true, think: false, depth: 1, steps: 1, reason: 'test' }; },
    selectGroups: (t, o) => { picks.push({ t, o }); return selectGroups ? selectGroups(t, o) : ['core']; },
    ...orc,
  } });
  return { ...c, seen, routes, picks, fp };
}

test('globe snapshot: an owner turn gets a deep-frozen copy as ctx.globe, taken once; it is not the live state object', async () => {
  const live = fakeView(GLOBE_STATE());
  const c = globeSetup({ viewState: live });
  await c.orc.send(c.s.id, 'what is this', { source: 'text' });
  assert.equal(live.reads, 1, 'taken once per turn');
  const g = c.seen[0];
  assert.equal(g.selection.key, '44713');
  assert.ok(Object.isFrozen(g) && Object.isFrozen(g.selection) && Object.isFrozen(g.selection.at) && Object.isFrozen(g.selection.sat) && Object.isFrozen(g.center) && Object.isFrozen(g.layers));
  assert.throws(() => { 'use strict'; g.selection.at.lat = 0; }, TypeError);
});

test('globe snapshot: no state is null (captured, nothing there); no view state wired is undefined (never captured)', async () => {
  const none = globeSetup({ viewState: { current: () => null } });
  await none.orc.send(none.s.id, 'hello', { source: 'text' });
  assert.equal(none.seen[0], null);
  const unwired = globeSetup({});
  await unwired.orc.send(unwired.s.id, 'hello', { source: 'text' });
  assert.equal(unwired.seen[0], undefined);
  const broken = globeSetup({ viewState: { current: () => { throw new Error('x'); } } });
  await broken.orc.send(broken.s.id, 'hello', { source: 'text' });
  assert.equal(broken.seen[0], null, 'a view state that throws is "no state", and the turn still runs');
});

test('globe snapshot: taken in send() before the queue: a turn that waited means what was selected when it was asked', async () => {
  const live = fakeView(GLOBE_STATE());
  let startA; const aStarted = new Promise(r => { startA = r; });
  let release; const gate = new Promise(r => { release = r; });
  const fp = createFakeProvider([toolCall('a1', 'slow'), sayIt('A done'), toolCall('b1', 'probe'), sayIt('B done')]);
  const seen = [];
  const slow = { name: 'slow', description: 's', params: { type: 'object', properties: {} }, async run() { startA(); await gate; return 'ok'; } };
  const probe = { name: 'probe', description: 'p', params: { type: 'object', properties: {} }, async run(a, ctx) { seen.push(ctx.globe); return 'ok'; } };
  const groups = [{ id: 'core', label: 'Core', triggers: [], tools: [slow, probe] }];
  const c = setup(fp, { tools: createToolRunner(groups.flatMap(g => g.tools), { groups }), orc: { viewState: live, route: () => ({ tier: 'deep', tools: true, think: false, depth: 1, steps: 1, reason: 'test' }), selectGroups: () => ['core'] } });
  const other = c.sessions.create(); c.sessions.save(other);
  const a = c.orc.send(c.s.id, 'first', { source: 'text' });
  await aStarted;                                                        // turn A is running its tool
  const picked = { ...GLOBE_STATE(), selection: { kind: 'flight', key: 'a0b1c2' } };
  live.set(picked);
  const b = c.orc.send(other.id, 'what is this', { source: 'text' });    // B waits in the queue; its snapshot is taken now
  await new Promise(r => setTimeout(r, 20));
  live.set({ ...GLOBE_STATE(), selection: { kind: 'ship', key: '212302000' } });   // the user clicks something else while B is waiting
  release();
  await Promise.all([a, b]);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].selection, { kind: 'flight', key: 'a0b1c2' });
});

test('globe snapshot: not captured for a guest, an unsure or a remote speaker; the view state is not even read', async () => {
  for (const speaker of ['guest', 'unsure', 'remote']) {
    const live = fakeView(GLOBE_STATE());
    const c = globeSetup({ viewState: live, script: [sayIt('hello')] });
    await c.orc.send(c.s.id, 'what is this', { source: speaker === 'remote' ? 'remote' : 'voice', speaker });
    assert.equal(live.reads, 0, speaker);
    assert.ok(c.routes.every(r => !('selection' in r.o)), `route options: ${speaker}`);
    assert.ok(c.picks.every(p => !('selection' in p.o)), `selectGroups options: ${speaker}`);
  }
});

test('globe snapshot: never in a bus event, the saved session, the reply or the turn trace (it holds the exact centre)', async () => {
  const c = globeSetup({ viewState: fakeView(GLOBE_STATE()) });
  const res = await c.orc.send(c.s.id, 'what is this', { source: 'text' });
  const all = JSON.stringify([c.events, c.sessions.load(c.s.id), res]);
  for (const digits of ['47.6397', '122.3911', '12.3456', '150.2468', '47.64', '-122.39']) assert.ok(!all.includes(digits), `leaked ${digits}`);
  assert.ok(!/"globe"\s*:\s*\{/.test(all));
});

test('globe snapshot: route and selectGroups get selection: true only when the snapshot has a selection (plain route)', async () => {
  const withSel = globeSetup({ viewState: fakeView(GLOBE_STATE()) });
  await withSel.orc.send(withSel.s.id, 'what is this', { source: 'text' });
  assert.deepEqual(withSel.routes[0].o, { source: 'text', selection: true });
  assert.deepEqual(withSel.picks[0].o.selection, true);
  for (const state of [{ ...GLOBE_STATE(), selection: null }, null]) {
    const c = globeSetup({ viewState: fakeView(state) });
    await c.orc.send(c.s.id, 'what is this', { source: 'text' });
    assert.deepEqual(c.routes[0].o, { source: 'text' });
    assert.ok(!('selection' in c.picks[0].o));
  }
  const unwired = globeSetup({});
  await unwired.orc.send(unwired.s.id, 'what is this', { source: 'text' });
  assert.deepEqual(unwired.routes[0].o, { source: 'text' });
});

test('globe snapshot: the live-state plan path passes the flag the same way', async () => {
  const live = { snapshot: () => ({ tools: [] }) };
  const withSel = globeSetup({ viewState: fakeView(GLOBE_STATE()), live });
  await withSel.orc.send(withSel.s.id, 'what is this', { source: 'text' });
  assert.deepEqual(withSel.routes[0].o, { source: 'text', selection: true });
  assert.equal(withSel.picks[0].o.selection, true);
  const none = globeSetup({ viewState: fakeView({ ...GLOBE_STATE(), selection: null }), live });
  await none.orc.send(none.s.id, 'what is this', { source: 'text' });
  assert.deepEqual(none.routes[0].o, { source: 'text' });
  assert.ok(!('selection' in none.picks[0].o));
});

test('globe snapshot: the escalate re-read of the request gets the flag; the answer-join check does not, on purpose', async () => {
  // quick chat that claims an action is redone as a tool turn: selectGroups is read a second time, with the flag
  const esc = globeSetup({
    viewState: fakeView(GLOBE_STATE()),
    route: () => ({ tier: 'fast', tools: false, think: false }),
    script: [sayIt("I've set a timer for 5 minutes."), toolCall('c1', 'probe'), sayIt('Done.')],
  });
  const res = await esc.orc.send(esc.s.id, 'timer 5 minutes please', { source: 'text' });
  assert.equal(res.reply, 'Done.');
  assert.ok(esc.events.some(e => e.type === 'route' && e.reason === 'escalated'));
  assert.equal(esc.picks.length, 2);
  assert.ok(esc.picks.every(p => p.o.selection === true), JSON.stringify(esc.picks.map(p => p.o)));
  // a short answer to JARVIS's own question: the join check reads the answer alone, with no selection and nothing else
  const ask = globeSetup({
    viewState: fakeView(GLOBE_STATE()),
    script: [sayIt('ok'), sayIt('ok')],
    orc: { catalog: {}, fastPath: async text => (text === 'set a timer' ? { reply: 'For how long?', ask: true } : null) },
  });
  await ask.orc.send(ask.s.id, 'set a timer', { source: 'text' });
  await ask.orc.send(ask.s.id, 'that one', { source: 'text' });
  const join = ask.picks.find(p => p.t === 'that one');
  assert.deepEqual(join.o, { source: 'text' }, 'the answer-join call is unchanged');
  const joined = ask.picks.find(p => p.t === 'set a timer that one');
  assert.equal(joined.o.selection, true, 'the request itself is routed with the flag');
});

test('globe snapshot, end to end: "what\'s this" with a selection offers globe_whats_this and answers about it; without one the tool is not offered', async () => {
  const { loadGroups, buildCatalog, selectGroups } = require('../src/core/skills');
  const { route } = require('../src/core/brain/router');
  const { toolDeps } = require('./helpers/tool-deps');
  const run = async selection => {
    const live = fakeView({ ...GLOBE_STATE(), selection });
    const cat = buildCatalog(loadGroups({ ...toolDeps(), viewState: live }));
    const tools = createToolRunner(cat.tools, { groups: cat.groups });
    const fp = createFakeProvider([toolCall('c1', 'globe_whats_this'), sayIt('It is Mars.')]);
    const c = setup(fp, { tools, orc: { viewState: live, route, selectGroups: (t, o) => selectGroups(t, o, cat), catalog: cat } });
    const res = await c.orc.send(c.s.id, "what's this", { source: 'text' });
    return { c, fp, res, live };
  };
  const on = await run({ kind: 'body', key: 'mars' });
  assert.ok(on.fp.calls[0].tools.some(t => t.name === 'globe_whats_this'), 'offered with a selection');
  const tool = on.c.sessions.load(on.c.s.id).messages.find(m => m.role === 'tool');
  assert.match(tool.content, /That's Mars, a planet\./);
  assert.equal(on.live.reads, 1, 'the tool read only the snapshot of the turn');
  const off = await run(null);
  assert.ok(!off.fp.calls[0].tools || !off.fp.calls[0].tools.some(t => t.name === 'globe_whats_this'), 'not offered without a selection');
});

test('globe snapshot, end to end with the real fast path: "what\'s this" with a selection reaches globe_whats_this; without one it stays the media answer', async () => {
  const { loadGroups, buildCatalog, selectGroups } = require('../src/core/skills');
  const { route } = require('../src/core/brain/router');
  const { toolDeps } = require('./helpers/tool-deps');
  const run = async selection => {
    const live = fakeView({ ...GLOBE_STATE(), selection });
    const cat = buildCatalog(loadGroups({ ...toolDeps(), viewState: live }));
    const tools = createToolRunner(cat.tools, { groups: cat.groups });
    const { parse } = require('../src/core/media/intent');
    const media = { handle: async (t, o) => (parse(t, o)?.what === 'now' ? { reply: "Nothing's playing.", ok: true, tool: 'youtube_music' } : null) };   // the real media grammar; the skill itself is tested in media.test.js
    const fp = createFakeProvider([toolCall('c1', 'globe_whats_this'), sayIt('It is Mars.')]);
    const c = setup(fp, { tools, orc: { viewState: live, route, selectGroups: (t, o) => selectGroups(t, o, cat), catalog: cat, fastPath: async (t, o) => media.handle(t, o) } });
    const res = await c.orc.send(c.s.id, "What's this?", { source: 'text' });
    return { c, fp, res };
  };
  const on = await run({ kind: 'body', key: 'mars' });
  assert.equal(on.fp.calls.length > 0, true, 'the model was asked');
  assert.match(on.c.sessions.load(on.c.s.id).messages.find(m => m.role === 'tool').content, /That's Mars, a planet\./);
  const off = await run(null);
  assert.equal(off.fp.calls.length, 0, 'no model call: the media fast path answered');
  assert.equal(off.res.reply, "Nothing's playing.");
});
