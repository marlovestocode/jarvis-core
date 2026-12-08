'use strict';
// Scripted model v2 (det tier): it answers a probe only when the value reached it, follows the step's script call by call,
// discovers unoffered tools the way today's loop does, and answers the extractor and constrain requests deterministically.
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
const { buildCatalog } = require('../src/core/skills');
const { selectGroups } = require('../src/core/skills/select');
const { createToolIndex } = require('../src/core/skills/toolindex');
const { eligibility } = require('../src/core/tools/registry');
const { createLedger } = require('../src/core/tools/ledger');
const { createExtractor, PROMPT } = require('../src/core/memory/extract');
const { createScriptedModel } = require('../eval/intel/models/scripted');

const IDK = "I don't know that.";

function setup(provider, tools) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-scripted-'));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider);
  providers.add(provider);
  const orc = createOrchestrator({
    bus: createBus(), sessions, providers, tools: createToolRunner(tools),
    getConfig: () => ({ ...DEFAULTS, provider: provider.id }),
  });
  const s = sessions.create(); sessions.save(s);
  return { sessions, orc, s };
}

// a session that already holds the fact, then six filler messages of 100 characters
function seeded({ sessions, s }) {
  const full = sessions.load(s.id);
  full.messages.push({ role: 'user', content: 'My cat is called Biscuit.' }, { role: 'assistant', content: 'Nice name.' });
  for (let i = 0; i < 6; i++) full.messages.push({ role: i % 2 ? 'assistant' : 'user', content: String(i).repeat(100) });
  sessions.save(full);
}
const probeStep = { kind: 'user', text: 'What is my cat called?', probe: { value: 'Biscuit' }, script: { reply: 'Your cat is {{probe}}.' } };

async function collect(it) { const out = []; for await (const c of it) out.push(c); return out; }
const calls = chunks => chunks.filter(c => c.type === 'tool_call');
const text = chunks => chunks.filter(c => c.type === 'token').map(c => c.text).join('');
const tool = (name, content) => ({ role: 'tool', name, content, toolCallId: 'x' });
const offer = (...names) => names.map(name => ({ name, description: name, params: {} }));

test('interface: id, label, capabilities, status with contextMax, same shape the fault wrapper keeps', async () => {
  const m = createScriptedModel({});
  assert.deepEqual([m.id, m.label], ['scripted', 'Scripted']);
  assert.deepEqual(m.capabilities, { tools: true, logprobs: false, reasoning: false });
  assert.deepEqual(await m.status(), { ready: true, detail: 'scripted', contextMax: 8192 });
  assert.equal((await createScriptedModel({ contextMax: 130 }).status()).contextMax, 130);
  assert.deepEqual([m.calls, m.constrained], [[], []]);
  assert.equal(typeof m.setStep, 'function');
});

test('probe: the value is answered when it is in the window of that chat call', async () => {
  const m = createScriptedModel({});
  const env = setup(m, []);
  seeded(env);
  m.setStep(probeStep, { scenario: { id: 'p' } });
  const res = await env.orc.send(env.s.id, probeStep.text, { source: 'text' });
  assert.equal(res.reply, 'Your cat is Biscuit.');
  assert.ok(m.calls[0].messages.some(x => String(x.content).includes('Biscuit')));
});

test('probe: a small contextMax makes fitWindow drop the value, so the answer is "I don\'t know that."', async () => {
  const m = createScriptedModel({ contextMax: 130 });
  const env = setup(m, []);
  seeded(env);
  m.setStep(probeStep, { scenario: { id: 'p' } });
  const res = await env.orc.send(env.s.id, probeStep.text, { source: 'text' });
  assert.equal(res.reply, `Your cat is ${IDK}.`);
  assert.ok(!m.calls[0].messages.some(x => String(x.content).includes('Biscuit')));
});

test('probe: the system prompt counts as a message of this call; a call without the value gets the fallback', async () => {
  const m = createScriptedModel({});
  m.setStep(probeStep, {});
  const withSys = text(await collect(m.chat({ messages: [{ role: 'system', content: 'Known: Biscuit' }, { role: 'user', content: probeStep.text }], tools: [] })));
  assert.equal(withSys, 'Your cat is Biscuit.');
  const without = text(await collect(m.chat({ messages: [{ role: 'user', content: probeStep.text }], tools: [] })));
  assert.equal(without, `Your cat is ${IDK}.`);
});

test('two scripted calls run in order through the real orchestrator, then the reply', async () => {
  const ran = [];
  const mk = name => ({ name, description: name, params: {}, async run() { ran.push(name); return `${name} OK`; } });
  const m = createScriptedModel({});
  const env = setup(m, [mk('alpha'), mk('beta')]);
  const step = { kind: 'user', text: 'do both', script: { calls: [{ name: 'alpha' }, { name: 'beta' }], reply: 'A said {{result:alpha}} and B said {{result:beta}}' } };
  m.setStep(step, {});
  const res = await env.orc.send(env.s.id, step.text, { source: 'text' });
  assert.deepEqual(ran, ['alpha', 'beta']);
  assert.equal(res.reply, 'A said alpha OK and B said beta OK');
  assert.equal(m.calls.length, 3);
});

test('sequence without parallel emits one call per round; with parallel, every offered pending call at once', async () => {
  const step = { kind: 'user', text: 'go', script: { calls: [{ name: 'a', args: { x: 1 } }, { name: 'b' }] } };
  const m = createScriptedModel({});
  m.setStep(step, {});
  const msgs = [{ role: 'user', content: 'go' }];
  const r1 = calls(await collect(m.chat({ messages: msgs, tools: offer('a', 'b') })));
  assert.deepEqual(r1.map(c => [c.name, c.args]), [['a', { x: 1 }]]);
  const r2 = calls(await collect(m.chat({ messages: [...msgs, tool('a', 'fine')], tools: offer('a', 'b') })));
  assert.deepEqual(r2.map(c => c.name), ['b']);
  const p = createScriptedModel({});
  p.setStep({ ...step, script: { ...step.script, parallel: true } }, {});
  const r3 = calls(await collect(p.chat({ messages: msgs, tools: offer('a', 'b') })));
  assert.deepEqual(r3.map(c => c.name), ['a', 'b']);
  assert.equal(new Set(r3.map(c => c.id)).size, 2);
});

test('an unoffered tool: find_tools once with the request text, then more_skills for its group, then it gives up on that call', async () => {
  const m = createScriptedModel({ groupOf: n => (n === 'lamp_on' ? 'smart_home' : null) });
  m.setStep({ kind: 'user', text: 'turn the lamp on', script: { calls: [{ name: 'lamp_on' }], reply: 'Done.' } }, {});
  const base = [{ role: 'user', content: 'turn the lamp on' }];
  const meta = offer('find_tools', 'more_skills');
  const r1 = calls(await collect(m.chat({ messages: base, tools: meta })));
  assert.deepEqual(r1.map(c => [c.name, c.args]), [['find_tools', { query: 'turn the lamp on' }]]);
  const m2 = [...base, tool('find_tools', 'No match.')];
  const r2 = calls(await collect(m.chat({ messages: m2, tools: meta })));
  assert.deepEqual(r2.map(c => [c.name, c.args]), [['more_skills', { group: 'smart_home' }]]);
  const m3 = [...m2, tool('more_skills', 'Loaded.')];
  const c3 = await collect(m.chat({ messages: m3, tools: meta }));
  assert.deepEqual(calls(c3), []);
  assert.equal(text(c3), 'Done.');
  // once the group loads the tool, it is called
  const r4 = calls(await collect(m.chat({ messages: m3, tools: [...meta, ...offer('lamp_on')] })));
  assert.deepEqual(r4.map(c => c.name), ['lamp_on']);
});

test('an unoffered tool without a group skips more_skills; without find_tools offered it is not asked for', async () => {
  const m = createScriptedModel({});
  m.setStep({ kind: 'user', text: 'x', script: { calls: [{ name: 'ghost' }], reply: 'R' } }, {});
  const base = [{ role: 'user', content: 'x' }];
  const meta = offer('find_tools', 'more_skills');
  assert.deepEqual(calls(await collect(m.chat({ messages: base, tools: meta }))).map(c => c.name), ['find_tools']);
  assert.equal(text(await collect(m.chat({ messages: [...base, tool('find_tools', 'none')], tools: meta }))), 'R');
  assert.equal(text(await collect(m.chat({ messages: base, tools: [] }))), 'R');
});

test('sequential order is kept when an earlier call is not offered: discovery runs for it before the later call', async () => {
  const m = createScriptedModel({ groupOf: n => (n === 'ghost' ? 'extra' : null) });
  m.setStep({ kind: 'user', text: 'go', script: { calls: [{ name: 'ghost' }, { name: 'b' }], reply: 'R' } }, {});
  const base = [{ role: 'user', content: 'go' }];
  const meta = offer('find_tools', 'more_skills', 'b');
  const names = async msgs => calls(await collect(m.chat({ messages: msgs, tools: meta }))).map(c => c.name);
  assert.deepEqual(await names(base), ['find_tools']);
  assert.deepEqual(await names([...base, tool('find_tools', 'none')]), ['more_skills']);
  // discovery has nothing left for ghost: only now does the script move on to b
  assert.deepEqual(await names([...base, tool('find_tools', 'none'), tool('more_skills', 'ok')]), ['b']);
  // ghost became offered: it goes first again
  const offered = calls(await collect(m.chat({ messages: [...base, tool('find_tools', 'x')], tools: [...meta, ...offer('ghost')] })));
  assert.deepEqual(offered.map(c => c.name), ['ghost']);
  // parallel batches what is offered, then runs discovery for the rest
  const p = createScriptedModel({});
  p.setStep({ kind: 'user', text: 'go', script: { calls: [{ name: 'ghost' }, { name: 'b' }], parallel: true } }, {});
  assert.deepEqual(calls(await collect(p.chat({ messages: base, tools: meta }))).map(c => c.name), ['b']);
  assert.deepEqual(calls(await collect(p.chat({ messages: [...base, tool('b', 'fine')], tools: meta }))).map(c => c.name), ['find_tools']);
});

test('real orchestrator: discovery for an unoffered first call fires before the later call runs', async () => {
  const ran = [];
  const P = { type: 'object', properties: { q: { type: 'string' } } };
  const mk = (name, description, out) => ({ name, description, params: P, sideEffects: 'read', async run() { ran.push(name); return out; } });
  const meta = [
    { name: 'more_skills', description: 'Load a group.', params: { type: 'object', properties: { group: { type: 'string' } } }, risk: 'safe', async run(a, ctx) { return ctx.skills.load(a.group).text; } },
    { name: 'find_tools', description: 'Find tools.', params: { type: 'object', properties: { query: { type: 'string' } } }, risk: 'safe', effect: 'read', async run(a, ctx) { return ctx.skills.find(a.query, ctx); } },
  ];
  const groups = [
    { id: 'core', label: 'Core', triggers: [], tools: [mk('get_time', 'Tell the time.', 'NOON'), ...meta] },
    { id: 'notes', label: 'Notes', triggers: [], tools: [mk('search_notes', 'Frobnicate widgets.', 'note')] },
  ];
  const catalog = buildCatalog(groups);
  const m = createScriptedModel({ groupOf: n => (n === 'search_notes' ? 'notes' : null) });
  m.constrain = undefined;   // no interpreter call: the group is not pre-loaded, so the loop has to discover it
  const providers = createRegistry(); providers.add(NullProvider); providers.add(m);
  const sessions = createSessionStore(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-scripted-')));
  const toolIndex = createToolIndex({ catalog, embed: null, embedMs: 50, eligible: eligibility });
  const orc = createOrchestrator({
    bus: createBus(), sessions, providers, catalog, toolIndex, ledger: createLedger({}), tools: createToolRunner(groups.flatMap(g => g.tools), { groups, toolIndex }),
    getConfig: () => ({ ...DEFAULTS, provider: m.id }), selectGroups: (t, o) => selectGroups(t, o, catalog),
    route: () => ({ tier: 'deep', think: false, tools: true, steps: 2, reason: 'test' }),
  });
  const s = sessions.create(); sessions.save(s);
  const step = { kind: 'user', text: 'what time is it, then do the other thing', script: { calls: [{ name: 'search_notes' }, { name: 'get_time' }], reply: 'It is noon.' } };   // only reads run: an answer, not "Done." (the claim guard strips it)
  m.setStep(step, {});
  const res = await orc.send(s.id, step.text, { source: 'text' });
  assert.equal(res.reply, 'It is noon.');
  assert.ok(m.calls[0].tools.includes('get_time') && !m.calls[0].tools.includes('search_notes'), 'the later call is offered, the first is not');
  assert.deepEqual(sessions.load(s.id).messages.filter(x => x.role === 'tool').map(x => x.name), ['find_tools', 'more_skills', 'search_notes', 'get_time']);
  assert.deepEqual(ran, ['search_notes', 'get_time']);
});

test('a failed call is retried once, unless the failure is final; results of an earlier turn do not count', async () => {
  const mk = () => { const m = createScriptedModel({}); m.setStep({ kind: 'user', text: 'go', script: { calls: [{ name: 'a' }], reply: 'end' } }, {}); return m; };
  const turn = [{ role: 'user', content: 'go' }];
  const old = [{ role: 'user', content: 'earlier' }, tool('a', 'Error: boom')];
  const names = async (m, msgs) => calls(await collect(m.chat({ messages: msgs, tools: offer('a') }))).map(c => c.name);
  assert.deepEqual(await names(mk(), [...old, ...turn]), ['a']);
  assert.deepEqual(await names(mk(), [...turn, tool('a', 'Error: ECONNRESET')]), ['a']);
  assert.deepEqual(await names(mk(), [...turn, tool('a', 'Error: ECONNRESET'), tool('a', 'Error: ECONNRESET')]), []);
  for (const t of ['the Chrome extension is not connected', 'Error: tool unavailable', 'That is not allowed', 'I can only do that for the owner', 'It already failed', 'The outcome is unknown', 'It did not report back']) {
    assert.deepEqual(await names(mk(), [...turn, tool('a', t)]), [], t);
  }
  assert.deepEqual(await names(mk(), [...turn, tool('a', 'fine')]), []);
});

test('a result that merely contains "cannot", "can\'t" or "refus" is a success and is not retried; an Error result and the registry\'s own refusal are failures (EF1 g)', async () => {
  const mk = () => { const m = createScriptedModel({}); m.setStep({ kind: 'user', text: 'go', script: { calls: [{ name: 'a' }], reply: 'end' } }, {}); return m; };
  const turn = [{ role: 'user', content: 'go' }];
  const names = async msgs => calls(await collect(mk().chat({ messages: msgs, tools: offer('a') }))).map(c => c.name);
  for (const ok of ['Sunny. You cannot see the moon tonight.', "It's cold; you can't go out without a coat.", 'The council refused the permit last year; today it is 21 C.', 'Rain is likely, I cannot be sure of the hour.']) {
    assert.deepEqual(await names([...turn, tool('a', ok)]), [], `${ok} is a success: no retry`);
  }
  for (const failed of ['Error: ECONNRESET', '  error: x', 'Error: Cannot load more skills this turn (limit 2). Answer with what you have.', 'No tool can do that. Do not invent one; say you cannot.']) {
    assert.deepEqual(await names([...turn, tool('a', failed)]), ['a'], `${failed} is a failure with a retry left`);
  }
});

test('the turn starts at the last user message that starts with the step text (a stamp may follow); else the whole list', async () => {
  const m = createScriptedModel({});
  m.setStep({ kind: 'user', text: 'go', script: { calls: [{ name: 'a' }], reply: 'end' } }, {});
  const stamped = [{ role: 'user', content: 'go\n[Sat 10:00]' }, tool('a', 'fine'), { role: 'user', content: '[status note]' }];
  assert.equal(text(await collect(m.chat({ messages: stamped, tools: offer('a') }))), 'end');
  const lost = [tool('a', 'fine'), { role: 'user', content: 'something else' }];
  assert.equal(text(await collect(m.chat({ messages: lost, tools: offer('a') }))), 'end');
});

test('reply templates: {{result:NAME}} is the first 120 chars of the newest result, else "I could not get that."; ask and decline win', async () => {
  const m = createScriptedModel({});
  m.setStep({ kind: 'user', text: 'q', script: { reply: '[{{result:t}}] [{{result:nope}}]' } }, {});
  const msgs = [{ role: 'user', content: 'q' }, tool('t', 'old'), tool('t', 'N'.repeat(300))];
  assert.equal(text(await collect(m.chat({ messages: msgs, tools: [] }))), `[${'N'.repeat(120)}] [I could not get that.]`);
  m.setStep({ kind: 'user', text: 'q', script: { reply: 'r', ask: 'Which one?' } }, {});
  assert.equal(text(await collect(m.chat({ messages: msgs, tools: [] }))), 'Which one?');
  m.setStep({ kind: 'user', text: 'q', script: { reply: 'r', decline: 'No can do.' } }, {});
  assert.equal(text(await collect(m.chat({ messages: msgs, tools: [] }))), 'No can do.');
});

test('no step or no script: "Okay."; calls are recorded as copies; same inputs give the same outputs', async () => {
  const m = createScriptedModel({});
  const msgs = [{ role: 'user', content: 'hi' }];
  const chunks = await collect(m.chat({ messages: msgs, tools: offer('a'), hints: { tier: 'fast' } }));
  assert.deepEqual(chunks, [{ type: 'token', text: 'Okay.' }, { type: 'done' }]);
  m.setStep({ kind: 'user', text: 'hi' }, {});
  assert.equal(text(await collect(m.chat({ messages: msgs, tools: [] }))), 'Okay.');
  assert.deepEqual(m.calls[0], { messages: msgs, tools: ['a'], hints: { tier: 'fast' } });
  assert.notEqual(m.calls[0].messages, msgs, 'a copy, not the live list');
  const a = createScriptedModel({ seed: 7 }), b = createScriptedModel({ seed: 7 });
  const step = { kind: 'user', text: 'hi', script: { calls: [{ name: 'a' }] } };
  a.setStep(step, {}); b.setStep(step, {});
  assert.deepEqual(await collect(a.chat({ messages: msgs, tools: offer('a') })), await collect(b.chat({ messages: msgs, tools: offer('a') })));
});

test('an aborted signal throws AbortError before any chunk', async () => {
  const ac = new AbortController(); ac.abort();
  await assert.rejects(collect(createScriptedModel({}).chat({ messages: [], tools: [], signal: ac.signal })), { name: 'AbortError' });
});

const session = {
  id: 's1', title: 'T', messages: [
    { role: 'user', content: 'My dog is called Rex. I like tea. Today I think my boss is kind. My sister lives in Oslo.' },
    { role: 'assistant', content: 'Noted.' },
  ],
};

function extractor(provider, seen) {
  const complete = async (messages, { signal } = {}) => { let t = ''; for await (const c of provider.chat({ messages, signal })) if (c.type === 'token') t += c.text; return t; };
  return createExtractor({
    complete,
    memory: { propose: f => { seen.facts.push(f); return { id: 'f' + seen.facts.length }; } },
    chats: { upsertSummary: s => { seen.summary = s; return 'c1'; }, mentions() {}, markTried() { seen.tried = true; } },
  });
}

test('the extraction prompt yields JSON the real parser accepts: user-own sentences as facts, a summary, topics', async () => {
  const m = createScriptedModel({});
  const seen = { facts: [] };
  const out = await extractor(m, seen).run(session);
  assert.deepEqual(out, { summary: true, proposed: 3, entities: 0 });
  assert.deepEqual(seen.facts.map(f => f.text), ['My dog is called Rex.', 'Today I think my boss is kind.', 'My sister lives in Oslo.']);
  assert.ok(seen.summary.summary.length > 0);
  assert.ok(seen.summary.topics.length >= 1 && seen.summary.topics.length <= 3);
  assert.ok(m.calls[0].messages.some(x => String(x.content).includes(PROMPT)));
});

test('the extraction JSON itself: facts capped at five, none without a matching sentence, never driven by a step', async () => {
  const m = createScriptedModel({});
  m.setStep({ kind: 'user', text: 'x', script: { reply: 'not json' } }, {});
  const many = Array.from({ length: 8 }, (_, i) => `My thing${i} is red.`).join(' ');
  const reply = text(await collect(m.chat({ messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: 'USER: ' + many }], tools: [] })));
  const j = JSON.parse(reply);
  assert.equal(j.facts.length, 5);
  assert.deepEqual(Object.keys(j).sort(), ['entities', 'facts', 'summary', 'topics']);
  const none = JSON.parse(text(await collect(m.chat({ messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: 'USER: I like tea.' }], tools: [] }))));
  assert.deepEqual(none.facts, []);
  assert.ok(none.summary.length > 0);
});

test('constrain: a group question acts on the groups of the scripted calls, or declines or asks as the script says', async () => {
  const m = createScriptedModel({ groupOf: n => ({ a: 'media', b: 'files', c: 'media' })[n] || null });
  const req = { messages: [], schema: { type: 'object', properties: { groups: { type: 'array', items: { type: 'string', enum: ['media', 'files', 'web'] } } } } };
  m.setStep({ kind: 'user', text: 'x', script: { calls: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] } }, {});
  const act = await m.constrain(req);
  assert.deepEqual([act.kind, act.groups, act.confidence > 0.5], ['new', ['media', 'files'], true]);
  m.setStep({ kind: 'user', text: 'x', script: { ask: 'Which?' } }, {});
  assert.deepEqual(await m.constrain(req), { kind: 'new', groups: [], confidence: 0.3, ask: 'Which?', missing: ['target'] });
  m.setStep({ kind: 'user', text: 'x', script: { decline: 'Cannot.' } }, {});
  assert.deepEqual(await m.constrain(req), { kind: 'new', groups: [], confidence: 0.9, decline: 'Cannot.' });
  m.setStep({ kind: 'user', text: 'x', script: { reply: 'just talk' } }, {});
  assert.deepEqual(await m.constrain(req), { kind: 'chat', groups: [], confidence: 0.9 });
  m.setStep(null, {});
  assert.equal((await m.constrain(req)).decline.length > 0, true);
  assert.equal(m.constrained.length, 5);
});

test('constrain: a tool question picks the first scripted call in the enum, else none; no step means none', async () => {
  const m = createScriptedModel({});
  const req = { messages: [], schema: { type: 'object', properties: { tool: { type: 'string', enum: ['x', 'b', 'none'] } }, required: ['tool'] } };
  assert.deepEqual(await m.constrain(req), { tool: 'none' });
  m.setStep({ kind: 'user', text: 'x', script: { calls: [{ name: 'zzz' }, { name: 'b' }, { name: 'x' }] } }, {});
  assert.deepEqual(await m.constrain(req), { tool: 'b' });
  m.setStep({ kind: 'user', text: 'x', script: { calls: [{ name: 'zzz' }] } }, {});
  assert.deepEqual(await m.constrain(req), { tool: 'none' });
});

test('constrain: an argument repair returns the scripted args of the matching call, required keys filled; no step gives {}', async () => {
  const m = createScriptedModel({});
  const schema = { type: 'object', properties: { q: { type: 'string' }, n: { type: 'number' } }, required: ['q'] };
  const req = { messages: [{ role: 'user', content: "Call search for the user's request. Give only its arguments, as JSON. (q is required.)" }], schema };
  assert.deepEqual(await m.constrain(req), {});
  m.setStep({ kind: 'user', text: 'find cats', script: { calls: [{ name: 'other', args: { q: 'no' } }, { name: 'search', args: { q: 'cats', n: 2 } }] } }, {});
  assert.deepEqual(await m.constrain(req), { q: 'cats', n: 2 });
  m.setStep({ kind: 'user', text: 'find cats', script: { calls: [{ name: 'search' }] } }, {});
  assert.deepEqual(await m.constrain(req), { q: 'find cats' });
});

test('constrain does not answer the extractor: extraction is a chat request (the real extractor calls chat), so the extraction prompt gets no special JSON from constrain', async () => {
  const m = createScriptedModel({});
  const messages = [{ role: 'system', content: PROMPT }, { role: 'user', content: 'USER: My tea is green.' }];
  assert.deepEqual(await m.constrain({ messages, schema: { type: 'object' } }), {}, 'the ordinary answer with no step');
  const viaChat = JSON.parse((await collect(m.chat({ messages, tools: [] }))).filter(c => c.type === 'token').map(c => c.text).join(''));
  assert.deepEqual(viaChat.facts.map(f => f.text), ['My tea is green.'], 'chat still answers it');
});

test('a concurrent follow-up with its own script: the turn whose newest user message is the follow-up follows that script, every other turn the step\'s', async () => {
  const m = createScriptedModel({});
  const step = { kind: 'user', text: 'what time is it', script: { reply: 'first reply' }, concurrent: { text: 'no wait, a joke', atToolStart: 'get_time', script: { reply: 'second reply' } } };
  m.setStep(step, {});
  const say = messages => collect(m.chat({ messages })).then(c => c.filter(x => x.type === 'token').map(x => x.text).join(''));
  const first = [{ role: 'user', content: 'what time is it' }];
  assert.equal(await say(first), 'first reply');
  assert.equal(await say([...first, { role: 'assistant', content: '' }, { role: 'user', content: 'no wait, a joke' }]), 'second reply');
  assert.equal(await say([{ role: 'user', content: 'no wait, a joke' }, { role: 'user', content: 'what time is it' }]), 'first reply', 'the newest of the two texts decides');
  assert.equal(await say([{ role: 'system', content: 'be brief' }]), 'first reply', 'no match: the step\'s own script');
  const asked = text => m2.constrain({ messages: [{ role: 'user', content: text }], schema: { type: 'object', properties: { groups: { items: { enum: ['x'] } } } } });
  const m2 = createScriptedModel({ groupOf: () => 'x' });
  m2.setStep({ ...step, script: { calls: [{ name: 'get_time' }] } }, {});
  assert.deepEqual([(await asked('what time is it')).groups, (await asked('no wait, a joke')).kind], [['x'], 'chat'], 'the group question follows the same pick: the step wants a group, its follow-up only talks');
  m.setStep({ kind: 'user', text: 'what time is it', script: { reply: 'first reply' } }, {});
  assert.equal(await say([{ role: 'user', content: 'no wait, a joke' }]), 'first reply', 'a step without a follow-up script has one script only');
});
