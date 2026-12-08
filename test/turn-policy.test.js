const test = require('node:test');
const assert = require('node:assert/strict');
const { RULES, LIMITS, createPolicy, NUDGE_CAP } = require('../src/core/turn/policy');

// a view of a compose step: the values the rules read, with sane defaults (a text turn, tools offered, no round yet)
const view = (over = {}) => ({
  source: 'text', hints: { tools: true }, useTools: [{ name: 'get_time' }], toolsCapable: true, hasTools: true, toolRounds: 0, okTools: 0, error: undefined, stopped: false,
  aborted: false, question: null, picked: ['core'], messages: [], turnStart: 0, capText: (t, n) => String(t).slice(0, n), escalate: () => {}, ...over,
});
const draft = text => ({ text });

test('the validator rules, in priority order: this is the order of the old `continue` statements and it must not change', () => {
  assert.deepEqual(RULES.map(r => r.name), ['empty', 'escalate', 'claim', 'describe', 'gaveUp', 'selfSearch', 'ground', 'cite']);
  assert.deepEqual({ ...LIMITS }, { model: 1, cap: 1 });
  for (const r of RULES) {
    assert.equal(r.maxTries, 1, r.name);
    assert.equal(typeof r.applies, 'function', r.name);
    assert.equal(typeof r.nudge, 'function', r.name);
    assert.equal(typeof r.log, 'function', r.name);
  }
  assert.deepEqual(RULES.filter(r => r.escalate).map(r => r.name), ['escalate']);
  assert.ok(Object.isFrozen(RULES), 'the table is not edited at run time');
});

test('the first rule that applies wins: an empty draft after a tool is "empty", not whatever comes later', () => {
  const p = createPolicy();
  const hit = p.check(draft('  '), view({ toolRounds: 1 }));
  assert.equal(hit.rule, 'empty');
  assert.match(hit.nudge, /using the tool results above/);
  assert.equal(hit.log, 'Model answered nothing; asking again');
});

test('an empty draft with no tool before it gets the plain nudge', () => {
  assert.match(createPolicy().check(draft(''), view()).nudge, /^Reply to the user's last message/);
});

test('priority: a quick-chat claim is "escalate" before "claim"; with tools on it is "claim"', () => {
  const quick = view({ useTools: undefined, hints: { tools: false } });
  const calls = [];
  const hit = createPolicy().check(draft('Done. Music paused.'), { ...quick, escalate: r => calls.push(r) });
  assert.equal(hit.rule, 'escalate');
  assert.deepEqual(calls, [false], 'the plan is changed before the nudge is read');
  assert.match(hit.nudge, /said something was done/);
  assert.equal(createPolicy().check(draft('Done. Music paused.'), view()).rule, 'claim');
});

test('escalate: a typed "I did not catch that" is a router miss, spoken text is not', () => {
  const quick = over => view({ useTools: undefined, hints: { tools: false }, ...over });
  const calls = [];
  const hit = createPolicy().check(draft("Sorry, I didn't catch that."), quick({ escalate: r => calls.push(r) }));
  assert.equal(hit.rule, 'escalate');
  assert.deepEqual(calls, [true]);
  assert.match(hit.nudge, /not a mishearing/);
  assert.match(hit.log, /refused a typed request/);
  assert.equal(createPolicy().check(draft("Sorry, I didn't catch that."), quick({ source: 'voice' })), null, 'on voice it may be honest');
});

test('each rule fires once; the second time the draft stands', () => {
  const p = createPolicy();
  const v = view();
  assert.equal(p.check(draft('Done. Music paused.'), v).rule, 'claim');
  assert.equal(p.check(draft('Done. Music paused.'), v), null);
  assert.equal(p.tries('claim'), 1);
});

test('a spent rule does not hide the ones after it: claim used up, the next draft can still be "ground"', () => {
  const p = createPolicy();
  p.check(draft('Done. Music paused.'), view());
  const v = view({ toolRounds: 1, okTools: 1, messages: [{ role: 'tool', name: 'get_time', content: 'It is 12:00' }, { role: 'user', content: 'time?' }] });
  const hit = p.check(draft('It is 12:00 and the server has 98765 users'), v);
  assert.equal(hit.rule, 'ground');
  assert.match(hit.nudge, /98765/);
  assert.match(hit.log, /figures no tool result contains \(98765\)/);
});

test('empty, out of tries: the draft falls back to the last tool result, and the later rules read that', () => {
  const p = createPolicy();
  const msgs = [{ role: 'tool', name: 'get_time', content: 'NOON' }];
  const v = view({ toolRounds: 1, okTools: 1, messages: msgs });
  assert.equal(p.check(draft(''), v).rule, 'empty');
  const d = draft('');
  assert.equal(p.check(d, v), null);
  assert.equal(d.text, 'NOON');
  // an error result is not a reply
  const bad = view({ toolRounds: 1, messages: [{ role: 'tool', content: 'Error: nope' }] });
  const p2 = createPolicy();
  p2.check(draft(''), bad);
  const e = draft('');
  assert.equal(p2.check(e, bad), null);
  assert.equal(e.text, '');
});

test('empty is not retried once the turn is being stopped, but the fallback still applies', () => {
  const d = draft('');
  const hit = createPolicy().check(d, view({ aborted: true, toolRounds: 1, messages: [{ role: 'tool', content: 'RESULT' }] }));
  assert.equal(hit, null);
  assert.equal(d.text, 'RESULT');
});

test('empty is left alone while a confirm question waits', () => {
  assert.equal(createPolicy().check(draft(''), view({ question: 'Delete it?' })), null);
});

test('describe: the globe moved and asked for a lookup the model skipped', () => {
  const messages = [{ role: 'tool', name: 'globe_focus', content: 'Focused on Mars. Now call lookup_knowledge with the query "Mars" to describe it.' }];
  const v = view({ toolRounds: 1, okTools: 1, messages, useTools: [{ name: 'lookup_knowledge' }] });
  const hit = createPolicy().check(draft('Mars is red.'), v);
  assert.equal(hit.rule, 'describe');
  assert.match(hit.nudge, /lookup_knowledge with the query "Mars"/);
  // lookup_knowledge is not offered, or was already called: no rule
  assert.equal(createPolicy().check(draft('Mars is red.'), view({ toolRounds: 1, okTools: 1, messages })), null);
  assert.equal(createPolicy().check(draft('Mars is red.'), { ...v, messages: [...messages, { role: 'tool', name: 'lookup_knowledge', content: 'Mars: a planet' }] }), null);
});

test('gaveUp: a refusal on a turn whose skill group matched, with the loaded tool names in the nudge (loading tools excluded)', () => {
  const v = view({ picked: ['media'], useTools: [{ name: 'media_control' }, { name: 'find_tools' }, { function: { name: 'media_volume' } }] });
  const hit = createPolicy().check(draft('I cannot access the queue.'), v);
  assert.equal(hit.rule, 'gaveUp');
  assert.match(hit.nudge, /media_control, media_volume\./);
  // only the core groups matched: a refusal may be honest
  assert.equal(createPolicy().check(draft('I cannot access the queue.'), view({ picked: ['core', 'knowledge'] })), null);
  // only loading tools offered: nothing to name, no rule
  assert.equal(createPolicy().check(draft('I cannot access the queue.'), view({ picked: ['media'], useTools: [{ name: 'find_tools' }] })), null);
});

test('after an error, no rule fires except the empty fallback (the draft is an error message, not a model answer)', () => {
  assert.equal(createPolicy().check(draft('Done. Music paused.'), view({ error: 'boom' })), null);
});

test('limits: "model" and "cap" are counted once each; mark() uses one up', () => {
  const p = createPolicy();
  assert.equal(p.take('model'), true);
  assert.equal(p.take('model'), false);
  assert.equal(p.fired('cap'), false);
  p.mark('cap');
  assert.equal(p.fired('cap'), true);
  assert.equal(p.take('cap'), false, 'the loop already ended itself early: no second last chance');
  assert.match(NUDGE_CAP, /Stop calling tools/);
  // 2026-12-04: "say plainly what you could not get" on every cap made the model invent a failure after a tool that worked
  assert.doesNotMatch(NUDGE_CAP, /say plainly what you could not get/);
  assert.match(NUDGE_CAP, /only if a tool failed/);
});

test('cite: a web_research reply whose [n] is not backed is asked again once, then the unbacked sentences are taken out', async () => {
  const { createWebTools } = require('../src/core/tools/web');
  const { createResearch } = require('../src/core/web/research');
  const page = { title: 'Bridge', url: 'https://bridges.example.org/ggb', host: 'bridges.example.org', published: '', text: 'The Golden Gate Bridge opened to traffic in 1937 after four years of construction work on the strait.' };
  const web = { checkQuery: q => q, search: async () => [{ title: 'Bridge', url: page.url, host: page.host, snippet: 'opened 1937' }], open: async () => page };
  const [deep] = createWebTools({ web, research: createResearch({ web, gapMs: 0 }) });
  const pack = await deep.run({ question: 'when did the golden gate bridge open' }, { turn: { source: 'text' } });
  const v = view({ toolRounds: 1, okTools: 0, messages: [{ role: 'user', content: 'when did it open?' }, { role: 'tool', name: 'web_research', content: pack }] });
  const p = createPolicy();
  assert.equal(p.check(draft('It opened to traffic in 1937. [1]'), v), null, 'a backed citation stands');
  const hit = p.check(draft('It opened to traffic in 1937. [1] It was painted by pirates. [1]'), v);
  assert.equal(hit.rule, 'cite');
  assert.match(hit.nudge, /pirates/);
  assert.match(hit.log, /\[1\]/);
  const again = draft('It opened to traffic in 1937. [1] It was painted by pirates. [1]');
  assert.equal(p.check(again, v), null, 'asked once only');
  assert.equal(again.text, 'It opened to traffic in 1937. [1]');
  const plain = view({ toolRounds: 1, messages: [{ role: 'tool', name: 'get_time', content: 'NOON' }] });
  assert.equal(createPolicy().check(draft('It is noon. [1]'), plain), null, 'no web_research this turn: the rule does not judge');
});
