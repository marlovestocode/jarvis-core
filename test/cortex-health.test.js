// Cortex integration phase 1 and 3 (plan docs/cortex-integration-plan-2026-11-21.md, CL-0115): poison chat summaries are not stored or
// quoted, unreviewed proposals expire, the cortex reports counts per kind, the self-check names a stopped summary writer and stored poison,
// and the StockMan writer logs one line per outage instead of one per try.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../src/core/cortex');
const { createSessionStore } = require('../src/core/session');
const { createChats } = require('../src/core/memory/chats');
const { createMemory } = require('../src/core/memory/facts');
const { createMemorySystem } = require('../src/core/memory/system');
const { createCortexWriter } = require('../src/core/stockman/jarvis/cortex-writer');

const DAY = 864e5;
// the two summaries still active in the live cortex on 2026-11-21, reworded
const POISON = 'The user is frustrated with the assistant\'s inability to access their media queue and keeps asking for the next songs.';
const CLEAN = 'We talked about Rex the dog and his vet visit on Friday.';

function chatsSetup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jhealth-'));
  const sessions = createSessionStore(dir);
  const cortex = open({});
  return { cortex, sessions, chats: createChats({ cortex, sessions }) };
}

test('cortex-health: a poison summary is not stored and counts as a try', () => {
  const { cortex, chats } = chatsSetup();
  assert.equal(chats.upsertSummary({ sessionId: 's1', title: 'music', summary: POISON }), null);
  const stub = chats.find('s1');
  assert.equal(stub.status, 'archived', 'only an archived stub, never recalled');
  assert.equal(stub.data.tries, 1);
  assert.equal(cortex.node.list({ kind: 'chat', status: 'active' }).length, 0);
});

test('cortex-health: a poison summary leaves an older clean summary of the same chat in place', () => {
  const { chats } = chatsSetup();
  const id = chats.upsertSummary({ sessionId: 's1', title: 'dog', summary: CLEAN });
  assert.equal(chats.upsertSummary({ sessionId: 's1', title: 'dog', summary: POISON }), null);
  const n = chats.find('s1');
  assert.equal(n.id, id);
  assert.equal(n.text, CLEAN);
  assert.equal(n.status, 'active');
});

test('cortex-health: recall_chats never quotes a poison summary stored before the filter', async () => {
  const { cortex, chats } = chatsSetup();
  const src = cortex.source.add({ kind: 'model', ref: 'history/old.json' });
  cortex.node.upsert({ kind: 'chat', key: 'chat:old', text: POISON + ' Songs, queue, music.', data: { title: 'music' }, source: src });
  const r = await chats.recall({ query: 'media queue songs' });
  assert.doesNotMatch(r.text, /frustrated/);
});

test('cortex-health: unreviewed proposals older than 14 days expire with the entities only they mention', () => {
  let t = 1_790_000_000_000;
  const clock = () => t;
  const cortex = open({ now: clock });
  const memory = createMemory({ cortex, now: clock });
  const old = memory.propose({ text: 'My sister Ana lives in Austin', entities: [{ name: 'Ana', type: 'person', key: 'person:ana' }] });
  assert.ok(old.id);
  t += 10 * DAY;
  const fresh = memory.propose({ text: 'I like green tea in the morning' });
  t += 5 * DAY;   // old is 15 days, fresh is 5
  assert.equal(memory.oldestPendingAt(), 1_790_000_000_000);
  assert.equal(memory.expirePending({ days: 14 }), 1);
  assert.equal(cortex.node.get(old.id), null);
  assert.ok(cortex.node.get(fresh.id));
  assert.equal(cortex.node.find({ kind: 'entity', key: 'person:ana' }), null, 'the orphaned pending entity goes too');
  assert.equal(memory.propose({ text: 'My sister Ana lives in Austin' }).id > 0, true, 'removed, not rejected: it can be proposed again');
});

test('cortex-health: census counts nodes by kind and status and events by kind', () => {
  const cortex = open({});
  const src = cortex.source.add({ kind: 'tool', ref: 't' });
  cortex.node.upsert({ kind: 'fact', text: 'one fact here', status: 'pending', source: src });
  cortex.node.upsert({ kind: 'fact', text: 'two fact here', source: src });
  cortex.event.add({ kind: 'lookup', payload: { q: 'x' }, at: 5 });
  cortex.event.add({ kind: 'lookup', payload: { q: 'y' }, at: 9 });
  const c = cortex.census();
  assert.deepEqual(c.nodes.fact, { pending: 1, active: 1 });
  assert.deepEqual(c.events.lookup, { n: 2, last: 9 });
});

function sysSetup({ t0 = 1_790_000_000_000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jhsys-'));
  const sessions = createSessionStore(dir);
  const clock = { t: t0 };
  const sys = createMemorySystem({ dataDir: dir, sessions, now: () => clock.t, getConfig: () => ({ memory: { autoCapture: true }, cortex: {}, ollama: {} }),
    complete: async () => '{}', makeEmbedder: () => null });
  return { sys, sessions, clock };
}

test('cortex-health: the check shows counts and stays quiet when nothing is behind', async () => {
  const { sys } = sysSetup();
  await sys.ready;
  const c = sys.check();
  assert.notEqual(c.level, 'bad', c.detail);
  assert.match(c.detail, /0 events/);
  assert.match(c.detail, /0 to review/);
  sys.close();
});

test('cortex-health: the check is a problem when stored memories are poison', async () => {
  const { sys } = sysSetup();
  await sys.ready;
  const src = sys.cortex.source.add({ kind: 'model', ref: 'history/x.json' });
  sys.cortex.node.upsert({ kind: 'chat', key: 'chat:x', text: POISON, source: src });
  const c = sys.check();
  assert.equal(c.level, 'bad');
  assert.match(c.detail, /1 stored memory says what JARVIS cannot do/);
  assert.equal(sys.health().poison, 1);
  sys.close();
});

test('cortex-health: a chat left unsummarized for over a day is a problem line', async () => {
  const { sys, sessions } = sysSetup({ t0: Date.now() + 3 * DAY });   // the session store stamps real time; the check runs 3 days later
  await sys.ready;
  const s = sessions.create();
  s.messages.push({ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: 'tell me about dogs' }, { role: 'assistant', content: 'Dogs are great.' });
  sessions.save(s);
  const c = sys.check();
  assert.equal(c.level, 'bad', c.detail);
  assert.match(c.detail, /chat summaries have not been written for \d+ days/);
  assert.ok(sys.health().captureLagMs > DAY);
  sys.close();
});

test('cortex-health: the StockMan writer logs one line per outage, retries, and says when it works again', async () => {
  const cortex = open({});
  const logs = [];
  let fails = 3;
  const writer = createCortexWriter({ cortex, retryMs: 5, log: l => logs.push(l), request: async () => { if (fails-- > 0) throw new Error('engine is starting'); return []; } });
  await writer.sync();
  await writer.sync();
  await writer.sync();
  assert.equal(logs.filter(l => /sync failed/.test(l)).length, 1, logs.join('\n'));
  await new Promise(r => setTimeout(r, 30));   // the timed retry runs and succeeds
  assert.ok(logs.some(l => /sync works again after 3 failed tries/.test(l)), logs.join('\n'));
  await writer.sync();
  assert.equal(logs.filter(l => /works again/.test(l)).length, 1);
  writer.stop();
  cortex.close();
});
