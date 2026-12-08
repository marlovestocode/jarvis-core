// Audit M1/M2: Ollama must be told its window (options.num_ctx), the orchestrator must trim to the window of the model that serves
// the turn, and a tools turn must never fall back onto a model that cannot call tools.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOllamaProvider } = require('../src/core/providers/ollama');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { createFakeProvider } = require('./helpers/fake-provider');

const enc = new TextEncoder();
const jsonRes = obj => ({ ok: true, status: 200, json: async () => obj });
const stream = () => ({ ok: true, status: 200, body: new ReadableStream({ start(c) { c.enqueue(enc.encode(JSON.stringify({ message: { role: 'assistant', content: 'hi' }, done: true }) + '\n')); c.close(); } }) });
const tag = (name, caps, size = '4.0B') => ({ name, capabilities: caps, details: { parameter_size: size } });

// shows: { model name → /api/show answer }; calls collects every request
function build({ cfg = {}, tags, shows = {} } = {}) {
  const calls = [];
  const T = tags || { models: [tag('main:latest', ['completion', 'tools'], '4.0B'), tag('fast:latest', ['completion', 'tools'], '1.0B')] };
  const fetch = async (url, opts = {}) => {
    const p = new URL(url).pathname;
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ path: p, body });
    if (p === '/api/tags') return jsonRes(T);
    if (p === '/api/ps') return jsonRes({ models: [] });
    if (p === '/api/show') return jsonRes(shows[body.name] || { capabilities: [] });
    if (p === '/api/generate') return jsonRes({});
    if (p === '/api/chat') return body.stream ? stream() : jsonRes({ message: { content: '{"a":1}' } });
    throw new Error('unexpected ' + p);
  };
  const config = { ollama: { host: 'http://127.0.0.1:11434', model: 'main:latest', fastModel: 'fast:latest', auto: true, ...cfg } };
  const p = createOllamaProvider({ getConfig: () => config, fetch, connectRetries: 0 });
  return { p, calls, config };
}
const drain = async it => { for await (const _ of it) { /* consume */ } };
const chatBody = calls => calls.filter(c => c.path === '/api/chat').at(-1).body;

test('chat sends the Modelfile num_ctx', async () => {
  const { p, calls } = build({ shows: { 'main:latest': { parameters: 'num_ctx 16384\ntemperature 0.3' } } });
  await drain(p.chat({ messages: [{ role: 'user', content: 'x' }], hints: { tier: 'deep', tools: false } }));
  assert.equal(chatBody(calls).options.num_ctx, 16384);
});

test('chat sends 8192 when neither config nor Modelfile sets a window', async () => {
  const { p, calls } = build();
  await drain(p.chat({ messages: [{ role: 'user', content: 'x' }], hints: { tier: 'deep' } }));
  assert.equal(chatBody(calls).options.num_ctx, 8192);
});

test('config numCtx wins over the Modelfile; an out-of-range value is ignored', async () => {
  const shows = { 'main:latest': { parameters: 'num_ctx 16384' } };
  const a = build({ cfg: { numCtx: 4096 }, shows });
  await drain(a.p.chat({ messages: [{ role: 'user', content: 'x' }], hints: { tier: 'deep' } }));
  assert.equal(chatBody(a.calls).options.num_ctx, 4096);
  const b = build({ cfg: { numCtx: 12 }, shows });
  await drain(b.p.chat({ messages: [{ role: 'user', content: 'x' }], hints: { tier: 'deep' } }));
  assert.equal(chatBody(b.calls).options.num_ctx, 16384);
});

test('the window is clamped to the model trained context length', async () => {
  const { p, calls } = build({ cfg: { numCtx: 65536 }, shows: { 'main:latest': { model_info: { 'llama.context_length': 4096 } } } });
  await drain(p.chat({ messages: [{ role: 'user', content: 'x' }], hints: { tier: 'deep' } }));
  assert.equal(chatBody(calls).options.num_ctx, 4096);
  assert.equal((await p.status()).contextMax, 4096);
});

test('chat, constrain and warm send the same num_ctx for a model', async () => {
  const { p, calls } = build({ shows: { 'main:latest': { parameters: 'num_ctx 6144' } } });
  await p.warm();
  await p.constrain({ messages: [{ role: 'user', content: 'x' }], schema: { type: 'object' }, hints: { tier: 'deep' } });
  await drain(p.chat({ messages: [{ role: 'user', content: 'x' }], hints: { tier: 'deep' } }));
  const gen = calls.find(c => c.path === '/api/generate' && c.body.model === 'main:latest');
  const con = calls.find(c => c.path === '/api/chat' && c.body.stream === false);
  const cht = calls.find(c => c.path === '/api/chat' && c.body.stream === true);
  assert.equal(gen.body.options.num_ctx, 6144);
  assert.equal(con.body.options.num_ctx, 6144);
  assert.equal(con.body.options.temperature, 0, 'existing constrain options are kept');
  assert.equal(con.body.options.num_predict, 300);
  assert.equal(cht.body.options.num_ctx, 6144);
  assert.equal(gen.body.keep_alive, '30m', 'keep_alive is unchanged');
});

test('the fast model has its own window (contextFor), never undefined', async () => {
  const { p, calls } = build({ shows: { 'main:latest': { parameters: 'num_ctx 16384' }, 'fast:latest': { parameters: 'num_ctx 3072' } } });
  await drain(p.chat({ messages: [{ role: 'user', content: 'x' }], hints: { prefer: 'fast', tier: 'fast' } }));
  const fast = calls.filter(c => c.path === '/api/chat').at(-1).body;
  assert.equal(fast.model, 'fast:latest');
  assert.equal(fast.options.num_ctx, 3072);
  assert.equal(p.contextFor('fast:latest'), 3072);
  assert.equal((await p.status()).contextMax, 16384, 'status reports the main model');
  assert.equal(p.contextFor('unseen:1b'), 8192, 'a model not looked at yet still gets the default');
});

test('orchestrator trims to the window of the model serving the turn', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-numctx-'));
  const fake = createFakeProvider([{ type: 'token', text: 'ok' }, { type: 'done' }], { contextMax: 100000 });
  fake.resolveModel = () => 'small';
  fake.contextFor = n => (n === 'small' ? 600 : 100000);   // the turn is served by a model with a 600-token window
  const providers = createRegistry();
  providers.add(NullProvider); providers.add(fake);
  const sessions = createSessionStore(dir);
  const orc = createOrchestrator({ bus: createBus(), sessions, providers, tools: createToolRunner([]), getConfig: () => ({ ...DEFAULTS, provider: 'fake' }) });
  const s = sessions.create();
  s.messages.push({ role: 'user', content: 'OLDHISTORY ' + 'y'.repeat(3000), at: Date.now() - 5000 }, { role: 'assistant', content: 'old answer' });
  sessions.save(s);
  await orc.send(s.id, 'the question', { source: 'text' });
  assert.ok(!fake.calls[0].messages.some(m => /OLDHISTORY/.test(m.content)), 'old history was trimmed to the serving model window');
  assert.ok(fake.calls[0].messages.some(m => /the question/.test(m.content)));
});

test('fitWindow trims when only the 8192 default applies', async () => {
  const { p } = build();
  await drain(p.chat({ messages: [{ role: 'user', content: 'x' }], hints: { tier: 'deep' } }));
  const { fitWindow } = require('../src/core/orchestrator');
  const msgs = [{ role: 'user', content: 'o'.repeat(40000) }, { role: 'assistant', content: 'a' }, { role: 'user', content: 'REQ' }];
  const w = fitWindow(msgs, p.contextFor('main:latest'), 0, 0, 2);
  assert.ok(!w.some(m => m.content.length > 30000), 'the oversized history is trimmed at 8192 tokens');
  assert.equal(w.at(-1).content, 'REQ');
});

test('a tools turn never falls back onto a model without tools', async () => {
  const tags = { models: [tag('main:latest', ['completion'], '4.0B'), tag('plain:1b', ['completion'], '1.0B')] };
  const { p, calls } = build({ tags });
  await p.status().catch(() => {});
  assert.equal(p.resolveModel({ tier: 'deep', tools: true }), null, 'no tool-capable model: nothing is picked');
  await assert.rejects(drain(p.chat({ messages: [{ role: 'user', content: 'x' }], tools: [{ name: 't', description: 'd', params: {} }], hints: { tier: 'deep', tools: true } })), e => e.code === 'MODEL_MISSING' && /tool/i.test(e.message));
  assert.ok(!calls.some(c => c.path === '/api/chat'), 'nothing was sent to a model that would drop the tools');
  assert.equal(p.resolveModel({ tier: 'deep', tools: false }), 'main:latest', 'a turn with no tools is unaffected');
});

test('retry avoiding the failed model picks another tool model, or none', async () => {
  const tags = { models: [tag('main:latest', ['completion', 'tools'], '4.0B'), tag('plain:1b', ['completion'], '1.0B'), tag('other:2b', ['completion', 'tools'], '2.0B')] };
  const { p } = build({ tags, cfg: { fastModel: '' } });
  await p.status();
  assert.equal(p.resolveModel({ tools: true, avoid: 'main:latest' }), 'other:2b');
  const only = build({ tags: { models: [tag('main:latest', ['completion', 'tools']), tag('plain:1b', ['completion'], '1.0B')] }, cfg: { fastModel: '' } });
  await only.p.status();
  // the one tool model is the one being avoided: retrying on it beats a model that would drop the tools (the old behaviour)
  assert.equal(only.p.resolveModel({ tools: true, avoid: 'main:latest' }), 'main:latest');
  const none = build({ tags: { models: [tag('plain:1b', ['completion'], '1.0B')] }, cfg: { model: 'plain:1b', fastModel: '' } });
  await none.p.status();
  assert.equal(none.p.resolveModel({ tools: true, avoid: 'plain:1b' }), null, 'no model supports tools at all');
});

test('retry with a single installed tool model retries on that same model', async () => {
  const solo = build({ tags: { models: [tag('main:latest', ['completion', 'tools'])] }, cfg: { fastModel: '' } });
  await solo.p.status();
  assert.equal(solo.p.resolveModel({ tier: 'deep', tools: true, avoid: 'main:latest' }), 'main:latest');
  assert.equal(solo.p.resolveModel({ tools: true, avoid: 'main:latest' }), 'main:latest');
});

test('a non-local host does not throw out of send(); the error shows its message', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-numctx-'));
  const { p } = build({ cfg: { host: 'http://evil.example:11434' } });
  const providers = createRegistry();
  providers.add(NullProvider); providers.add(p);
  const sessions = createSessionStore(dir);
  const orc = createOrchestrator({ bus: createBus(), sessions, providers, tools: createToolRunner([]), getConfig: () => ({ ...DEFAULTS, provider: 'ollama' }) });
  const s = sessions.create();
  const r = await orc.send(s.id, 'hello', { source: 'text' });
  const text = JSON.stringify(r) + JSON.stringify(sessions.get ? sessions.get(s.id) : s);
  assert.match(text, /must be local/);
});

test('validateConfig reports a bad ollama.numCtx', () => {
  const { validateConfig } = require('../src/core/config');
  const paths = raw => (validateConfig(raw) || []).map(x => x.path);
  assert.ok(paths({ ollama: { numCtx: 12 } }).includes('ollama.numCtx'));
  assert.ok(paths({ ollama: { numCtx: 500000 } }).includes('ollama.numCtx'));
  assert.ok(paths({ ollama: { numCtx: 3000.5 } }).includes('ollama.numCtx'));
  assert.ok(!paths({ ollama: { numCtx: 0 } }).includes('ollama.numCtx'));
  assert.ok(!paths({ ollama: { numCtx: 16384 } }).includes('ollama.numCtx'));
});

test('vision client sends the same num_ctx as the main model', async () => {
  const { createVisionClient } = require('../src/core/vision/client');
  const { p, config } = build({ cfg: { numCtx: 12288 } });
  const seen = [];
  const v = createVisionClient({ getConfig: () => config, contextFor: n => p.contextFor(n), fetch: async (u, o) => { seen.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ message: { content: 'x' } }) }; } });
  await v.describe({ image: Buffer.from('img') });
  assert.equal(seen[0].options.num_ctx, 12288);
  assert.equal(seen[0].options.temperature, 0.1, 'existing options are kept');
  assert.equal(seen[0].model, 'main:latest');
});
