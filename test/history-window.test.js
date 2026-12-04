// What the model reads of the chat (2026-12-04 audit): the recent turns only, proactive alerts left out, the request after the memo.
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
const { createOrchestrator, historyStart, withBlocks, HISTORY_TURNS, HISTORY_GAP_MS } = require('../src/core/orchestrator');
const { createFakeProvider } = require('./helpers/fake-provider');

const MIN = 60000;
const u = (content, at) => ({ role: 'user', content, ...(at !== undefined ? { at } : {}) });
const a = content => ({ role: 'assistant', content });

test('historyStart: at most HISTORY_TURNS earlier user turns', () => {
  const msgs = [];
  for (let i = 0; i < HISTORY_TURNS + 4; i++) msgs.push(u('q' + i, i * MIN), a('r' + i));
  msgs.push(u('now', 100 * MIN));
  const start = historyStart(msgs, msgs.length - 1, { gapMs: Infinity });
  assert.equal(msgs.slice(start).filter(m => m.role === 'user').length, HISTORY_TURNS + 1);
  assert.equal(msgs[start].role, 'user', 'the window starts at a user message');
});

test('historyStart: a pause longer than the gap cuts the history', () => {
  const msgs = [u('old', 0), a('x'), u('recent', HISTORY_GAP_MS + 5 * MIN), a('y'), u('now', HISTORY_GAP_MS + 10 * MIN)];
  assert.equal(historyStart(msgs, 4), 2);
  const fresh = [u('old', 0), a('x'), u('now', HISTORY_GAP_MS + MIN)];
  assert.equal(historyStart(fresh, 2), 2, 'a new request after a long pause starts clean');
});

test('historyStart: messages without a send time and proactive messages do not cut or count', () => {
  const msgs = [u('a'), a('x'), { role: 'assistant', content: 'CPU is at 92%', proactive: true }, u('b'), a('y'), u('now')];
  assert.equal(historyStart(msgs, 5), 0);
});

test('withBlocks: memo and working memory first, the request last', () => {
  assert.equal(withBlocks({ role: 'user', content: 'how is Rex', memo: 'M', wm: 'W' }).content, 'M\n\nW\n\nRequest: how is Rex');
  const plain = { role: 'user', content: 'hi' };
  assert.equal(withBlocks(plain), plain);
});

function setup(provider, { intelligence } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-hist-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider);
  providers.add(provider);
  const tools = createToolRunner([{ name: 'get_time', description: 't', params: {}, async run() { return 'NOON'; } }]);
  const orc = createOrchestrator({ bus: createBus(), sessions, providers, tools, getConfig: () => ({ ...DEFAULTS, provider: provider.id }), ...(intelligence ? { intelligence } : {}) });
  const s = sessions.create(); sessions.save(s);
  return { sessions, orc, s };
}

test('a turn does not send old turns, alerts from before the last user turn, or turns before a long pause', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'ok' }, { type: 'done' }]);
  const { sessions, orc, s } = setup(fp);
  const t = Date.now();
  const saved = sessions.load(s.id);
  saved.messages.push(u('yesterday topic', t - 20 * 60 * MIN), a('old answer'),
    u('what is playing', t - 10 * MIN), a('Swan Song'),
    { role: 'assistant', content: 'CPU is at 92%, over your limit.', proactive: true },
    u('thanks', t - 5 * MIN), a('Any time.'),
    { role: 'assistant', content: 'Temperature is at 86°C.', proactive: true });
  sessions.save(saved);
  await orc.send(s.id, 'why is it hot?', { source: 'text' });
  const sent = fp.calls[0].messages.map(m => m.content).join('\n');
  assert.ok(!sent.includes('yesterday topic') && !sent.includes('old answer'), 'turns before the pause are not sent');
  assert.ok(sent.includes('what is playing') && sent.includes('thanks'), 'the recent turns are');
  assert.ok(!sent.includes('CPU is at 92%'), 'an alert from before the last user turn is not sent');
  assert.ok(sent.includes('Temperature is at 86°C.'), 'an alert said since the user last spoke is (they may be answering it)');
  assert.equal(sessions.load(s.id).messages.filter(m => m.proactive).length, 2, 'the saved chat keeps every alert');
});

test('intelligence.history false: the old whole-session window', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'ok' }, { type: 'done' }]);
  const { sessions, orc, s } = setup(fp, { intelligence: { history: false } });
  const saved = sessions.load(s.id);
  saved.messages.push(u('yesterday topic', Date.now() - 20 * 60 * MIN), a('old answer'), { role: 'assistant', content: 'CPU alert', proactive: true });
  sessions.save(saved);
  await orc.send(s.id, 'hello', { source: 'text' });
  const sent = fp.calls[0].messages.map(m => m.content).join('\n');
  assert.ok(sent.includes('yesterday topic') && sent.includes('CPU alert'));
});
