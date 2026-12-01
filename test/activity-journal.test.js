const test = require('node:test');
const assert = require('node:assert/strict');
const { createBus } = require('../src/core/bus');
const { createActivityJournal, describe, explainMessages } = require('../src/core/activity/journal');

const SID = '11111111-2222-3333-4444-555555555555';
function setup(messages) {
  const bus = createBus();
  const sessions = { load: id => (id === SID ? { id, messages } : null) };
  return { bus, j: createActivityJournal({ bus, sessions }) };
}

test('a turn is gathered from its corr-tagged events and its words from the chat history', () => {
  const msgs = [{ role: 'user', content: 'old' },
    { role: 'user', content: 'what is the weather tomorrow?' },
    { role: 'assistant', content: 'Let me check the forecast.', toolCalls: [{ id: 'c1', name: 'get_weather', args: { place: 'Dallas', day: 'tomorrow' } }] },
    { role: 'tool', toolCallId: 'c1', name: 'get_weather', content: 'Tomorrow: 71°F, sunny.' },
    { role: 'assistant', content: 'Tomorrow will be sunny and 71.' }];
  const { bus, j } = setup(msgs);
  const turnId = `${SID}:1`;
  bus.withCorr(turnId, () => {
    bus.emit('turn.phase', { turnId, source: 'voice', phase: 'thinking' });
    bus.emit('route', { tier: 'tools', think: false, reason: 'weather', model: 'm1' });
    bus.emit('tool', { id: 'c1', name: 'get_weather', label: 'get_weather · “Dallas”', phase: 'start' });
    bus.emit('net', { source: 'weather', host: 'api.open-meteo.com', ok: true, cached: false, ms: 120 });
    bus.emit('tool', { id: 'c1', name: 'get_weather', phase: 'end', ok: true });
    bus.emit('turn', { turnId, model: 'm1', tps: 40, promptTokens: 900, completionTokens: 20, toolRounds: 1, ms: 2100, trace: [{ state: 'EXECUTING', ms: 5, why: 'tools' }], stages: [] });
    bus.emit('turn.phase', { turnId, source: 'voice', phase: 'idle' });
  });
  const [e] = j.list({ words: true });
  assert.equal(e.kind, 'turn'); assert.equal(e.source, 'voice'); assert.equal(e.status, 'done');
  assert.equal(e.ask, 'what is the weather tomorrow?');
  assert.equal(e.answer, 'Tomorrow will be sunny and 71.');
  assert.equal(e.steps.length, 1);
  assert.deepEqual(e.steps[0].args, { place: 'Dallas', day: 'tomorrow' });
  assert.equal(e.steps[0].why, 'Let me check the forecast.');
  assert.equal(e.steps[0].result, 'Tomorrow: 71°F, sunny.');
  assert.equal(e.steps[0].fetches.length, 1); assert.equal(e.steps[0].fetches[0].host, 'api.open-meteo.com');
  assert.equal(e.route.reason, 'weather'); assert.equal(e.stats.toolRounds, 1);
});

test('without words every free-text field is gone', () => {
  const SECRET = 'zebra-secret';
  const { bus, j } = setup([{ role: 'user', content: SECRET }, { role: 'assistant', content: SECRET, toolCalls: [{ id: 'c', name: 'web_search', args: { query: SECRET } }] }, { role: 'tool', toolCallId: 'c', content: SECRET }, { role: 'assistant', content: SECRET }]);
  const turnId = `${SID}:0`;
  bus.withCorr(turnId, () => {
    bus.emit('turn.phase', { turnId, source: 'text', phase: 'thinking' });
    bus.emit('route', { tier: 'tools', reason: SECRET });
    bus.emit('tool', { id: 'c', name: 'web_search', label: SECRET, phase: 'start' });
    bus.emit('net', { source: 'web', host: SECRET + '.test', ok: true });
    bus.emit('log', { level: 'warn', text: SECRET });
    bus.emit('tool', { id: 'c', name: 'web_search', phase: 'end', ok: true });
    bus.emit('turn.phase', { turnId, source: 'text', phase: 'error', detail: SECRET });
    bus.emit('turn.phase', { turnId, source: 'text', phase: 'idle' });
  });
  const out = JSON.stringify(j.list({ words: false }));
  assert.ok(!out.includes(SECRET), out);
  const [e] = j.list({ words: false });
  assert.equal(e.steps[0].name, 'web_search'); assert.equal(e.status, 'error'); assert.equal(e.noteCount, 1);
});

test('fetches no turn caused are one background line per source per burst, never a turn', () => {
  const { bus, j } = setup([]);
  for (let i = 0; i < 25; i++) bus.emit('net', { source: 'weather', host: i < 12 ? 'mesonet.agron.iastate.edu' : 'opengeo.ncep.noaa.gov', ok: true, cached: i > 0, ms: 3 });
  bus.emit('tool', { id: 't1', name: 'task_step', phase: 'start' });
  bus.emit('tool', { id: 't1', name: 'task_step', phase: 'end', ok: true });
  const list = j.list();
  assert.equal(list.filter(e => e.kind === 'turn').length, 0);
  const wx = list.find(e => e.source === 'weather');
  assert.equal(wx.kind, 'background'); assert.equal(wx.count, 25); assert.equal(wx.cached, 24); assert.equal(wx.hosts.length, 2);
  assert.deepEqual(list.find(e => e.source === 'task').tools, ['task_step']);
});

test('describe and explainMessages read the record, not the bus', () => {
  const e = { kind: 'background', source: 'weather', at: 0, end: 0, count: 24, cached: 20, failed: 0, hosts: ['a'], tools: [] };
  assert.match(describe(e), /nobody asked for it/);
  const m = explainMessages(e);
  assert.equal(m[0].role, 'system'); assert.match(m[1].content, /24 requests/);
});

test('the journal keeps at most max entries', () => {
  const bus = createBus(), j = createActivityJournal({ bus, max: 3 });
  for (let i = 0; i < 5; i++) bus.emit('turn.phase', { turnId: `${SID}:${i}`, source: 'text', phase: 'thinking' });
  assert.equal(j.list().length, 3);
  assert.equal(j.get(`${SID}:0`), null);
});
