// "If Jarvis is going to tell me to search something up, he should search it up himself" (owner, 2026-12-08).
// A draft that sends the user off to search, on a turn where no web search ran and a web tool may run, is sent back once with a nudge to call it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPolicy, SELF_SEARCH, NUDGE_NO_MATCH } = require('../src/core/turn/policy');
const { systemPrompt } = require('../src/core/brain/prompt');
const { REMOTE_TOOL_NAMES } = require('../src/core/tools/registry');
const { buildCatalog } = require('../src/core/skills');
const { selectGroups } = require('../src/core/skills/select');
const { createToolIndex } = require('../src/core/skills/toolindex');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner, eligibility } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { createFakeProvider } = require('./helpers/fake-provider');

const view = (over = {}) => ({
  source: 'text', hints: { tools: true }, useTools: [{ name: 'web_research' }], webTool: 'web_research', toolsCapable: true, hasTools: true, toolRounds: 0, okTools: 0,
  error: undefined, stopped: false, aborted: false, question: null, picked: ['core', 'knowledge'], messages: [], turnStart: 0, capText: (t, n) => String(t).slice(0, n), escalate: () => {}, ...over,
});
const draft = text => ({ text });

const DEFLECTIONS = [
  "I don't have an exact count. I'd recommend checking a site like datacentermap.com.",
  'You can look that up on Google for the latest number.',
  'For the most current figures, you may want to search online.',
  'Try searching for "Austin data centers" to find a list.',
  'A quick Google search will give you the answer.',
  "I can't browse the web, but there are many data centers in Austin.",
  'You should check with the city of Austin for that.',
];
const ANSWERS = [
  'Austin has about 50 data centers, per datacentermap.com.',
  'It is 72 degrees and sunny.',
  'I searched the web and found nothing about that.',
  'Your list has 3 items: milk, eggs and bread.',
];

test('the deflection pattern catches "go search it" replies and leaves real answers alone', () => {
  for (const t of DEFLECTIONS) assert.match(t, SELF_SEARCH, t);
  for (const t of ANSWERS) assert.doesNotMatch(t, SELF_SEARCH, t);
});

test('selfSearch: a deflection with no web search this turn asks for the web tool once', () => {
  const p = createPolicy();
  const hit = p.check(draft(DEFLECTIONS[0]), view());
  assert.equal(hit.rule, 'selfSearch');
  assert.match(hit.nudge, /Call web_research now/);
  assert.equal(p.check(draft(DEFLECTIONS[0]), view()), null, 'only once a turn');
});

test('selfSearch: names web_search when that is the web tool the turn may run', () => {
  assert.match(createPolicy().check(draft(DEFLECTIONS[1]), view({ webTool: 'web_search' })).nudge, /Call web_search now/);
});

test('selfSearch stays quiet when a web search already ran, when no web tool may run, or with no tools', () => {
  const searched = view({ toolRounds: 1, messages: [{ role: 'tool', name: 'web_search', content: 'nothing' }] });
  assert.equal(createPolicy().check(draft(DEFLECTIONS[2]), searched), null);
  assert.equal(createPolicy().check(draft(DEFLECTIONS[2]), view({ webTool: null })), null);
  assert.equal(createPolicy().check(draft(DEFLECTIONS[2]), view({ useTools: undefined })), null);
});

test('the prompt tells the model to search rather than send the user off, when a web tool is offered', () => {
  const withWeb = systemPrompt({ tools: [{ name: 'web_research' }, { name: 'lookup_knowledge' }] });
  assert.match(withWeb, /Never tell the user to search, google or look it up themselves/);
  assert.match(withWeb, /search the web before you say you found nothing/);
  const without = systemPrompt({ tools: [{ name: 'get_time' }] });
  assert.doesNotMatch(without, /Never tell the user to search/);
  assert.match(NUDGE_NO_MATCH, /never tell the user to look it up/);
});

test('web_research may run from the owner\'s phone', () => {
  assert.ok(REMOTE_TOOL_NAMES.includes('web_research'));
});

test('turn: a phone reply that says "search it up" is sent back, the model searches, and the answer comes from the search', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-ss-'));
  const P = { type: 'object', properties: { question: { type: 'string' } } };
  const asked = [];
  const groups = [
    { id: 'core', label: 'Core', triggers: [], tools: [{ name: 'get_time', description: 'time', params: P, sideEffects: 'read', async run() { return 'NOON'; } }] },
    { id: 'knowledge', label: 'Knowledge', triggers: [{ words: ['how many', 'search'], w: 3 }], tools: [
      { name: 'web_research', description: 'Research a question on the web.', params: P, sideEffects: 'read', effect: 'read', async run(a) { asked.push(a.question); return '[1] datacentermap.com: Austin has 54 data centers.'; } },
    ] },
  ];
  const catalog = buildCatalog(groups);
  const fp = createFakeProvider([
    [{ type: 'token', text: "I'd recommend checking datacentermap.com for the current count." }, { type: 'done' }],
    [{ type: 'tool_call', id: 'a', name: 'web_research', args: { question: 'how many data centers are in austin' } }, { type: 'done' }],
    [{ type: 'token', text: 'Austin has 54 data centers, per datacentermap.com.' }, { type: 'done' }],
  ], { constrain: async () => ({ kind: 'new', groups: [], confidence: 0.9 }) });
  const providers = createRegistry(); providers.add(NullProvider); providers.add(fp);
  const sessions = createSessionStore(dir);
  const toolIndex = createToolIndex({ catalog, embed: null, embedMs: 50, eligible: eligibility });
  const orc = createOrchestrator({
    bus: createBus(), sessions, providers, tools: createToolRunner(groups.flatMap(g => g.tools), { groups, toolIndex }), catalog, toolIndex,
    getConfig: () => ({ ...DEFAULTS, provider: fp.id }), selectGroups: (t, o) => selectGroups(t, o, catalog),
    route: () => ({ tier: 'deep', think: false, tools: true, reason: 'test' }),
  });
  const s = sessions.create(); sessions.save(s);
  const r = await orc.send(s.id, 'how many data centers are in austin', { speaker: 'remote' });
  assert.deepEqual(asked, ['how many data centers are in austin']);
  assert.equal(r.reply, 'Austin has 54 data centers, per datacentermap.com.');
  assert.match(JSON.stringify(fp.calls[1].messages), /Do not tell the user to search/);
  fs.rmSync(dir, { recursive: true, force: true });
});
