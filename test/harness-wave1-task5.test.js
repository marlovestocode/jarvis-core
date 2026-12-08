const test = require('node:test');
const assert = require('node:assert/strict');
const { createOllamaProvider } = require('../src/core/providers/ollama');

const enc = new TextEncoder();
const caps = ['completion', 'tools'];
function mk({ chunks = [], models, model = 'm:latest' }) {
  const j = x => ({ ok: true, status: 200, json: async () => x });
  const fetch = async url => {
    const u = new URL(url).pathname;
    if (u === '/api/tags') return j({ models: models || [{ name: 'm:latest', capabilities: caps, details: { parameter_size: '8B' } }] });
    if (u === '/api/ps') return j({ models: [] });
    if (u === '/api/show') return j({ parameters: '', capabilities: caps });
    let i = 0;
    return { ok: true, body: { getReader: () => ({ read: async () => i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true }, cancel: async () => {} }) } };
  };
  return createOllamaProvider({ getConfig: () => ({ ollama: { model } }), fetch });
}
async function run(p, args = {}) {
  const out = [];
  for await (const c of p.chat({ messages: [{ role: 'user', content: 'x' }], ...args })) out.push(c);
  return out;
}

test('a bare model name matches name:latest', async () => {
  const s = await mk({ model: 'm' }).status();
  assert.equal(s.ready, true);
});

test('a bare model name does not match another tag', async () => {
  const s = await mk({ model: 'm', models: [{ name: 'm:7b', capabilities: caps, details: {} }] }).status();
  assert.equal(s.ready, false);
});

test('a tagged name still needs an exact match', async () => {
  const s = await mk({ model: 'm:7b' }).status();
  assert.equal(s.ready, false);
});

test('the last line without a newline is parsed', async () => {
  const out = await run(mk({ chunks: [JSON.stringify({ message: { content: 'hi' } }) + '\n' + JSON.stringify({ done: true, eval_count: 2 })] }));
  assert.equal(out.at(-1).type, 'done');
  assert.equal(out.at(-1).usage.completionTokens, 2);
});

test('tool call arguments given as a JSON string become an object', async () => {
  const line = { message: { tool_calls: [{ function: { name: 'a', arguments: '{"x":1}' } }] } };
  const out = await run(mk({ chunks: [JSON.stringify(line) + '\n{"done":true}\n'] }));
  assert.deepEqual(out.find(c => c.type === 'tool_call').args, { x: 1 });
});

test('tool call arguments that do not parse become {}', async () => {
  const line = { message: { tool_calls: [{ function: { name: 'a', arguments: '{bad' } }] } };
  const out = await run(mk({ chunks: [JSON.stringify(line) + '\n{"done":true}\n'] }));
  assert.deepEqual(out.find(c => c.type === 'tool_call').args, {});
});
