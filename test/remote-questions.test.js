// A question typed on the owner's phone (remote) or a resident's phone (household) is answered even when its words only match PC tools.
// Bug 2026-12-08: "how many data centers are in austin" from the phone app matched the wallpaper globe's data-center tools (PC-only), so tool
// discovery refused the whole turn ("I don't do that over chat. Do it on the PC.") before the model could look it up. Now such a question
// is offered the public lookups; an order that only PC tools can do is still refused, and nothing the remote lists deny can run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildCatalog, loadGroups, selectGroups: selectAll } = require('../src/core/skills');
const { selectGroups } = require('../src/core/skills/select');
const { createToolIndex } = require('../src/core/skills/toolindex');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner, eligibility, REMOTE_TOOL_NAMES, HOUSEHOLD_TOOL_NAMES } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { looksUnsure } = require('../src/core/skills/discover');
const discovery = require('../src/core/turn/stages/discovery');
const { createFakeProvider } = require('./helpers/fake-provider');
const { toolDeps } = require('./helpers/tool-deps');

const say = text => [{ type: 'token', text }, { type: 'done' }];
const P = { type: 'object', properties: { query: { type: 'string' } } };
const REMOTE_NO = "I don't do that over chat. Do it on the PC. This is a rule for chat, not a fault: nothing is broken or disconnected, and retrying will not change it.";

test('the fallback lookups are on both phone lists, so offering them grants nothing new', () => {
  for (const n of discovery.LOOKUPS) {
    assert.ok(REMOTE_TOOL_NAMES.includes(n), `${n} must be on REMOTE_TOOLS`);
    if (n !== 'web_research') assert.ok(HOUSEHOLD_TOOL_NAMES.includes(n), `${n} must be on HOUSEHOLD_TOOLS`);
  }
});

test('the reported questions read as questions; PC orders do not', () => {
  for (const q of ['how many data centers are in austin', 'what is the tallest building in texas', 'how big is the sun']) assert.equal(looksUnsure(q, []), true, q);
  for (const o of ['open spotify', 'delete my downloads folder', 'show data centers on the globe', 'turn off the pc']) assert.equal(looksUnsure(o, []), false, o);
});

// the stage on the real catalog, the way the PC runs it without embeddings: these were refused before the fix
let real = null;
async function stage(text, speaker) {
  if (!real) { const catalog = buildCatalog(loadGroups(toolDeps())); real = { catalog, toolIndex: createToolIndex({ catalog, embed: null, embedMs: 30000, eligible: eligibility }) }; }
  const { catalog, toolIndex } = real;
  const picked = selectAll(text, {}, catalog);
  const scope = { loaded: () => [...picked], offer() {} };
  return discovery.run({
    deps: { tools: { get: () => null }, toolIndex, intelligence: {}, fn: { looksUnsure, closeRivals: () => null, toolContract: () => ({ effect: 'read' }), speakerReason: () => REMOTE_NO } },
    scope, picked, owner: false, speaker, source: 'remote', routeText: text, signal: new AbortController().signal,
  });
}

test('real catalog: phone questions that hit PC-only tools are offered the lookups, not refused', async () => {
  for (const speaker of ['remote', 'household']) {
    for (const q of ['how many data centers are in austin', 'what is the tallest building in texas', 'how big is the sun']) {
      const r = await stage(q, speaker);
      assert.equal(r?.act, 'offer', `${speaker}: ${q}`);
      assert.ok(r.names.includes('web_search') && r.names.includes('lookup_knowledge'));
    }
  }
});

test('real catalog: a guest or unsure voice keeps the old refusal (unchanged)', async () => {
  for (const speaker of ['guest', 'unsure']) assert.equal((await stage('how many data centers are in austin', speaker))?.act, 'decline', speaker);
});

function setup(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-rq-'));
  const ran = [];
  const tool = (name, description, sideEffects) => ({ name, description, params: P, sideEffects, async run() { ran.push(name); return `${name} ran`; } });
  const groups = [
    { id: 'core', label: 'Core', triggers: [], tools: [tool('get_time', 'time', 'read')] },
    { id: 'globe', label: 'Globe', triggers: [{ words: ['globe', 'data centers', 'data center'], w: 3 }], tools: [
      tool('globe_count', 'Count the data centers shown on the wallpaper globe.', 'read'),
      tool('globe_layer', 'Show or hide data centers on the wallpaper globe.', 'write'),
    ] },
    { id: 'knowledge', label: 'Knowledge', triggers: [{ words: ['search', 'wikipedia'], w: 3 }], tools: [
      tool('web_search', 'Search the web.', 'read'), tool('lookup_knowledge', 'Look up a fact.', 'read'),
    ] },
  ];
  const catalog = buildCatalog(groups);
  const c = { ran };
  c.fp = createFakeProvider(script, { constrain: async () => ({ kind: 'new', groups: [], confidence: 0.9 }) });
  const providers = createRegistry(); providers.add(NullProvider); providers.add(c.fp);
  c.sessions = createSessionStore(dir);
  const toolIndex = createToolIndex({ catalog, embed: null, embedMs: 50, eligible: eligibility });
  c.orc = createOrchestrator({
    bus: createBus(), sessions: c.sessions, providers, tools: createToolRunner(groups.flatMap(g => g.tools), { groups, toolIndex }), catalog, toolIndex,
    getConfig: () => ({ ...DEFAULTS, provider: c.fp.id }),
    selectGroups: (t, o) => selectGroups(t, o, catalog),
    route: () => ({ tier: 'deep', think: false, tools: true, reason: 'test' }),
  });
  c.s = c.sessions.create(); c.sessions.save(c.s);
  c.offered = n => (c.fp.calls[n].tools || []).map(t => t.name);
  c.done = () => fs.rmSync(dir, { recursive: true, force: true });
  return c;
}

test('turn: the phone question reaches the model with web_search offered and the PC globe tools hidden', async () => {
  const c = setup([say('Austin has about 50 data centers.')]);
  const r = await c.orc.send(c.s.id, 'how many data centers are in austin', { speaker: 'remote' });
  assert.equal(r.reply, 'Austin has about 50 data centers.');
  assert.ok(c.fp.calls.length >= 1);
  assert.ok(c.offered(0).includes('web_search'));
  assert.ok(!c.offered(0).includes('globe_count') && !c.offered(0).includes('globe_layer'));
  c.done();
});

test('turn: a PC order from the phone is still refused without a model call', async () => {
  const c = setup([say('OK.')]);
  const r = await c.orc.send(c.s.id, 'show data centers on the globe', { speaker: 'remote' });
  assert.equal(r.reply, REMOTE_NO);
  assert.equal(c.fp.calls.length, 0);
  c.done();
});

test('turn: a PC tool the model calls anyway on a phone question is still refused by the runner', async () => {
  const c = setup([[{ type: 'tool_call', id: 't1', name: 'globe_layer', args: { query: 'data centers' } }, { type: 'done' }], say('I can only do that on the PC.')]);
  await c.orc.send(c.s.id, 'how many data centers are in austin', { speaker: 'remote' });
  assert.deepEqual(c.ran, []);
  assert.ok(c.fp.calls.length >= 2, 'the model saw the refusal and answered');
  assert.match(JSON.stringify(c.fp.calls[1].messages), /Do it on the PC/);
  c.done();
});
