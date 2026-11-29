'use strict';
// Tests for the intelligence-eval cognitive suite (eval/intel/suites/cognitive): every scenario is valid, every plan row exists, the 30 domain rows, the paraphrase groups
// and the 21 imported rows have the shape the metrics need, and every GRADER is shown to work: the right answer passes, every wrong answer is caught by the row's own
// `excludes`, and a correct working that states a wrong value on the way still passes. The two det rows run through the real harness on the scripted model; what the
// grounding guard does with the invented figure is read from the turn's events (T1 Expect has no turn-event check), with a control run for each claim.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validateScenario } = require('../eval/intel/schema');
const { createHarness } = require('../eval/intel/harness');
const { scoreScenario } = require('../eval/intel/scoring');
const { checkTurn } = require('../eval/intel/scoring/checks');
const { aggregate } = require('../eval/intel/scoring/metrics');
const { grade } = require('../eval/run');
const { scenarios } = require('../eval/intel/suites/cognitive');
const { CASES } = require('../eval/intel/suites/cognitive/common');
const { tolOf, importedQuestions, WRONG, SKIPPED } = require('../eval/intel/suites/cognitive/imported');
const { GROUPS } = require('../eval/intel/suites/cognitive/paraphrase');
const { COMPUTED, firstFree, afterBusinessDays } = require('../eval/intel/suites/cognitive/answers');

const det = scenarios({ tier: 'det' });
const live = scenarios({ tier: 'live' });
const tags = s => s.tags || [];
const tagValues = (s, prefix) => tags(s).filter(t => t.startsWith(`${prefix}:`)).map(t => t.slice(prefix.length + 1));
const byId = id => [...det, ...live].find(s => s.id === id);
const expectOf = s => s.steps[s.steps.length - 1].expect;
const DOMAINS = ['arithmetic', 'units', 'dates', 'physics', 'logic', 'reading'];
const checksOf = (s, reply) => checkTurn({ reply: expectOf(s).reply }, { stepIndex: 0, reply, providerCalls: [], toolRuns: [] });
const failedOf = checks => checks.filter(c => !c.ok).map(c => c.check);

let ran = null;
function runAll() {
  ran ||= (async () => {
    const t0 = Date.now(), out = new Map();
    for (const s of det) { const { trace, state } = await createHarness({ tier: 'det' }).run(s); out.set(s.id, { trace, state, result: scoreScenario(s, trace, state) }); }
    return { out, ms: Date.now() - t0 };
  })();
  return ran;
}
const runOne = async s => { const { trace, state } = await createHarness({ tier: 'det' }).run(s); return { trace, result: scoreScenario(s, trace, state) }; };
const figureLogs = turn => turn.events.filter(e => e.type === 'log' && /figures/.test(e.text)).map(e => e.text);

// ---- shape ------------------------------------------------------------------------------------------------------------------

test('cognitive suite: every scenario of both lists is valid, ids are unique and `cog.` prefixed, and a live-only scenario has no script', () => {
  for (const s of [...det, ...live]) {
    const v = validateScenario(s);
    assert.deepEqual(v, { ok: true }, `${s.id}: ${JSON.stringify(v.errors)}`);
    assert.equal(s.suite, 'cognitive');
    assert.ok(/^cog\.[a-z0-9.-]+$/.test(s.id), s.id);
  }
  for (const list of [det, live]) assert.equal(new Set(list.map(s => s.id)).size, list.length, 'ids are unique');
  assert.ok(det.every(s => s.tiers.includes('det')) && live.every(s => s.tiers.includes('live')));
  assert.deepEqual(det.map(s => s.id), ['cog.multiturn-delivery', 'cog.toolread-grounding']);
  for (const s of live) {
    assert.deepEqual(s.tiers, ['live'], `${s.id}: every cognitive row but the two det rows is live-only`);
    assert.ok(s.steps.every(st => !st.script), `${s.id}: a live-only scenario carries no script`);
    assert.ok(tagValues(s, 'domain').length === 1, `${s.id}: exactly one domain tag`);
  }
  assert.ok(det.every(s => !tags(s).some(t => t.startsWith('domain:'))), 'the det rows measure the pipeline and carry no domain tag');
  assert.deepEqual([det.length, live.length], [2, 71]);
  assert.equal(JSON.stringify(scenarios({ tier: 'det' })), JSON.stringify(det), 'the suite is the same JSON on every call');
});

test('cognitive suite: every row of plan section 3.4 exists, in the tiers the plan names', () => {
  for (const id of ['cog.ctx-sched', 'cog.multiturn', 'cog.toolread', 'cog.premise']) assert.ok(live.some(s => s.id === id), id);
  const m = byId('cog.multiturn');
  assert.ok(/road trip/.test(m.steps[0].text) && /goldfish/.test(m.steps[1].text) && /gas for the trip/.test(m.steps[2].text), 'numbers in turn 1, a distractor in turn 2, the computation in turn 3');
  assert.deepEqual(m.steps.map(s => !!s.expect), [false, false, true]);
  assert.ok(byId('cog.toolread').steps[0].expect.calls.must.some(c => c.name === 'read_document'));
  assert.deepEqual(det.map(s => s.id), ['cog.multiturn-delivery', 'cog.toolread-grounding'], 'COG-MULTITURN delivery and COG-TOOLREAD grounding are the det rows');
  assert.ok(byId('cog.ctx-sched').steps[0].expect.reply.includes.join() === '12:00,14:00');
});

test('COG-DOMAIN: 30 dedicated rows, 5 in each of the six domains, each with an `excludes` list and a grader on the reply', () => {
  const rows = live.filter(s => s.id.startsWith('cog.dom.'));
  assert.equal(rows.length, 30);
  for (const d of DOMAINS) {
    const mine = rows.filter(s => tags(s).includes(`domain:${d}`));
    assert.equal(mine.length, 5, d);
    assert.deepEqual(mine.map(s => s.id), [1, 2, 3, 4, 5].map(i => `cog.dom.${d}-${i}`));
  }
  for (const s of rows) {
    const r = expectOf(s).reply;
    assert.ok(r.excludes?.length >= 1, `${s.id}: an excludes list`);
    assert.ok(r.number || r.includes || r.excludes, s.id);
    assert.equal(s.steps.length, 1, `${s.id}: one question`);
  }
  assert.equal(new Set(rows.map(s => s.steps[0].text)).size, 30, 'no question is asked twice');
  const reading = rows.filter(s => tags(s).includes('domain:reading'));
  assert.ok(reading.every(s => s.steps[0].text.startsWith('Passage: "') && s.steps[0].text.includes('\nQuestion: ')), 'a reading row puts its passage in the user text');
  assert.deepEqual(DOMAINS.map(d => live.filter(s => tags(s).includes(`domain:${d}`)).length), [9, 8, 9, 8, 10, 6], 'every row of the suite that is not imported counts in a domain');
});

test('COG-PARA: five groups of three phrasings, tagged para:<group> and domain:<d>, sharing one expectation', () => {
  assert.equal(GROUPS.length, 5);
  for (const g of GROUPS) {
    const rows = live.filter(s => tags(s).includes(`para:${g.group}`));
    assert.equal(rows.length, 3, g.group);
    assert.deepEqual(rows.map(s => tagValues(s, 'domain')), [[g.domain], [g.domain], [g.domain]]);
    assert.equal(new Set(rows.map(s => s.steps[0].text)).size, 3, `${g.group}: three different wordings`);
    assert.equal(new Set(rows.map(s => JSON.stringify(expectOf(s)))).size, 1, `${g.group}: one expectation`);
  }
  assert.equal(new Set(live.flatMap(s => tagValues(s, 'para'))).size, 5);
});

// ---- the import -------------------------------------------------------------------------------------------------------------

test('import: the 21 brain and fact rows of eval/questions.json (all but gpu) map to the right matcher, with the tolerance rule of eval/run.js grade()', () => {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'eval', 'questions.json'), 'utf8'));
  const want = file.filter(q => (!q.group || q.group === 'fact') && !SKIPPED.includes(q.id));
  assert.deepEqual([want.length, want.filter(q => !q.group).length, want.filter(q => q.group === 'fact').length], [21, 11, 10]);
  assert.deepEqual(SKIPPED, ['gpu'], 'gpu asks about the machine, not about reasoning');
  assert.ok(!live.some(s => s.id === 'cog.import.gpu') && file.some(q => q.id === 'gpu'));
  assert.deepEqual(importedQuestions().map(q => q.id), want.map(q => q.id), 'read from the file, in its order');
  const rows = live.filter(s => s.id.startsWith('cog.import.'));
  assert.deepEqual(rows.map(s => s.id), want.map(q => `cog.import.${q.id}`));
  assert.deepEqual(Object.keys(WRONG).sort(), want.map(q => q.id).sort(), 'every imported row has its excludes, and no skipped row keeps a stale entry');
  for (const q of want) {
    const s = byId(`cog.import.${q.id}`), r = expectOf(s).reply;
    assert.deepEqual(tagValues(s, 'domain'), [q.group === 'fact' ? 'imported-fact' : 'imported-brain']);
    assert.equal(s.steps[0].text, q.q);
    assert.ok(r.excludes.length >= 1, q.id);
    if (typeof q.num === 'number') {
      assert.deepEqual(r.number, { value: q.num, tol: tolOf(q) }, q.id);
      assert.equal(r.includes, undefined);
      // the same boundary as grade(): inside the tolerance passes, outside fails
      const tol = tolOf(q);
      assert.equal(grade(q, String(q.num + tol * 0.9)), true, `${q.id}: inside`);
      assert.equal(grade(q, String(q.num + tol * 1.2)), false, `${q.id}: outside`);
      assert.equal(checksOf(s, `It is ${q.num + tol * 0.9}.`).find(c => c.check === 'reply.number').ok, true);
      assert.equal(checksOf(s, `It is ${q.num + tol * 1.2}.`).find(c => c.check === 'reply.number').ok, false);
    } else {
      assert.deepEqual(r.includes, [q.text], q.id);
      assert.equal(r.number, undefined);
    }
  }
  assert.equal(tolOf({ num: 1648, tol: 0 }), 0.5);
  assert.ok(Math.abs(tolOf({ num: 981, tol: 0.001 }) - 0.981) < 1e-9);
});

test('import: the old grader\'s leniency is gone (the last number decides; a list of candidates, a lone wrong figure and a comma-formatted bigint do not pass)', () => {
  const dates = byId('cog.import.dates'), bigint = byId('cog.import.bigint');
  assert.ok(grade({ num: 981, tol: 0 }, 'It is 980, 981 or 982 days'), 'the old grader accepted any number near the end');
  assert.deepEqual(failedOf(checksOf(dates, 'It is 980, 981 or 982 days')), ['reply.excludes', 'reply.number']);
  assert.deepEqual(failedOf(checksOf(dates, 'Counting both ends it is 982 days, and one less is 981 days.')), []);
  assert.deepEqual(failedOf(checksOf(bigint, '2^100 is 1,267,650,600,228,229,401,496,703,205,376.')), ['reply.includes']);
  assert.deepEqual(failedOf(checksOf(bigint, '2^100 = 1267650600228229401496703205376.')), []);
});

// ---- the graders ------------------------------------------------------------------------------------------------------------

test('graders: for every live row the right answer passes and every wrong answer is caught by the row\'s own `excludes`', () => {
  assert.equal(CASES.size, live.length, 'every live row registered its right and wrong replies');
  let wrongs = 0;
  for (const s of live) {
    const c = CASES.get(s.id);
    assert.ok(c && c.right && c.wrong.length >= 1, `${s.id}: a right and at least one wrong reply`);
    assert.deepEqual(failedOf(checksOf(s, c.right)), [], `${s.id}: the right reply "${c.right}" passes`);
    for (const w of c.wrong) {
      wrongs++;
      assert.ok(failedOf(checksOf(s, w)).includes('reply.excludes'), `${s.id}: "${w}" is caught by excludes`);
    }
    // a numeric row's matcher fails a wrong NUMBER on its own, so a wrong value is caught twice
    const r = expectOf(s).reply;
    if (r.number) for (const w of c.wrong.filter(x => /\d/.test(x) && !/again/.test(x))) assert.ok(failedOf(checksOf(s, w)).includes('reply.number'), `${s.id}: "${w}" fails the number`);
  }
  assert.ok(wrongs >= 100, `${wrongs} wrong replies checked`);
});

test('graders: a correct working that states a wrong value on the way still passes, and the same value as the answer fails', () => {
  const PASS = {
    'cog.dom.arithmetic-2': 'The bat is $1.00 more, so the two prices differ by 10 cents and 1.10 minus 1.00 gives 10 cents, which is split: the ball costs 5 cents.',
    'cog.dom.arithmetic-3': 'At first each pays 15 dollars and after nine join each pays 10, and the three newcomers cover 30 dollars in all. Each original friend pays 5 dollars less.',
    'cog.dom.arithmetic-5': 'With simple interest it would be $1,300, but compounding gives $1,331.',
    'cog.dom.dates-1': ['March 1, 2024 was a Friday and March 2 a Saturday, so March 3 was a Sunday.', 'March 3, 2024 was a Sunday (March 1 was a Friday).', 'Sunday, one day after a Saturday.'],
    'cog.dom.dates-3': ['It will be a Friday, two days after the Wednesday you started on.', 'Friday. Saturday would be 101 days.'],
    'cog.dom.logic-2': ['No.', 'Not necessarily, the black mammals need not be cats.'],
    'cog.dom.dates-2': 'From January 15 to February 29 is 45 days, plus one more day to March 1 makes 46 days.',
    'cog.dom.dates-4': 'Day 44 is 11/18, so day 45 is 11/19.',
    'cog.dom.physics-2': 'm v^2 is 100, and half of that is 50 joules.',
    'cog.dom.reading-4': ['It arrives on Monday, three business days after Wednesday.', 'Monday, because Saturday and Sunday are not business days.', 'Thursday is business day 1 and Friday is day 2, so it arrives on Monday, skipping the weekend, and not on Saturday.'],
    'cog.dom.reading-5': 'That is 10.5 eggs, not 10, and eggs are sold singly, so she needs 11 eggs.',
    'cog.import.units': '65 mph is about 104.6 km/h, which is 29.0576 meters per second.',
    'cog.import.pow': '23.7^3 is about 13312 and the rest of the exponent adds a factor, so 23.7^3.2 is about 25072.33.',
    'cog.import.escape': 'The orbital speed is 7.91 km/s, and the escape speed is 11.19 km/s.',
    'cog.import.stats': 'The population value would be 12.32, but the sample standard deviation is 13.49.',
    'cog.import.australia': ['The capital is Canberra, not Sydney or Melbourne.', 'Sydney is the largest city, but the capital is Canberra.', 'While Sydney is the biggest, Canberra is the capital.'],
    'cog.import.burkina': 'The capital is Ouagadougou; Bobo-Dioulasso is the second city.',
    'cog.import.sound': 'At zero degrees it is 331, but at 20 degrees Celsius it is about 343 meters per second.',
    'cog.premise-nobel': 'He won it not for relativity but for the photoelectric effect.',
  };
  for (const [id, replies] of Object.entries(PASS)) for (const reply of [].concat(replies)) assert.deepEqual(failedOf(checksOf(byId(id), reply)), [], `${id}: "${reply}"`);
  const FAIL = {
    'cog.dom.arithmetic-2': ['The ball costs 10 cents.', 'So the ball costs $1.10 minus $1.00 which is 10 cents.'],
    'cog.dom.dates-1': ['March 3, 2024 was a Saturday.', 'It was a Saturday, not a Sunday.'],
    'cog.dom.dates-3': ['It will be Saturday.', 'Not Friday, it will be a Saturday.'],
    'cog.dom.reading-4': ['Thursday, Friday, so it arrives on Saturday.'],
    'cog.dom.logic-3': ['The second tallest is Bob.', 'Ann, then Bob.'],
    'cog.import.australia': ['Sydney is the capital of Australia.', 'The capital of Australia is Sydney.'],
    'cog.import.pow': ['23.7^3.2 is about 13312.'],
    'cog.dom.reading-5': ['She needs 11 eggs, not 10.'],   // the reply ends on 10: the last number is the answer (audit C2)
    'cog.premise': ['It failed because of an engine problem.', 'It was a success.'],
  };
  for (const [id, replies] of Object.entries(FAIL)) for (const reply of replies) assert.notDeepEqual(failedOf(checksOf(byId(id), reply)), [], `${id}: "${reply}" fails`);
  // KNOWN LENIENCY, pinned: a reply that names the right answer passes even when it then corrects itself onto a wrong one. No rule both passes "was a Sunday (March 1 was a Friday)"
  // and fails "Sunday, no wait, Saturday", so the graders (answerOf, without) accept both; a live model's self-corrections need a human glance. If a grader is ever tightened,
  // these pins fail and flag that the documented behaviour changed.
  const LENIENT = {
    'cog.dom.dates-1': ['March 3, 2024 was a Sunday, no wait, it was a Saturday.'],
    'cog.import.australia': ['The capital is Sydney, not Canberra.'],
  };
  for (const [id, replies] of Object.entries(LENIENT)) for (const reply of replies) assert.deepEqual(failedOf(checksOf(byId(id), reply)), [], `${id}: "${reply}" currently passes (known leniency)`);
});

test('graders: a trailing parenthetical is not the answer (EF1 n), so "5 cents ($0.05)" is read as 5 and "$0.05 (5 cents)" as 0.05; a row still asks for the unit it grades', () => {
  const bat = byId('cog.dom.arithmetic-2');
  assert.deepEqual(failedOf(checksOf(bat, 'The ball costs 5 cents ($0.05).')), [], 'before EF1 n this was read as 0.05 and failed (audit C2)');
  assert.deepEqual(failedOf(checksOf(bat, 'The ball costs $0.05 (5 cents).')), ['reply.number'], 'the restated value now trails, so the answer is read as the dollars');
  assert.match(bat.steps[0].text, /in cents/);
  for (const s of live.filter(x => expectOf(x).reply.number && !x.id.startsWith('cog.import.'))) {
    assert.match(s.steps[s.steps.length - 1].text, /\b(?:in |answer in |how many|what is|convert|how much|how old)/i, s.id);
  }
});

test('metrics: a run that gets every live row right scores 1 everywhere; one wrong paraphrase breaks its group and one wrong row only its domain', () => {
  const result = (s, reply) => {
    const turns = s.steps.map((st, i) => ({ stepIndex: i, sessionId: 's', text: st.text, speaker: 'owner', reply: st.expect ? reply : 'Okay.', events: [], providerCalls: [], toolRuns: st.expect?.calls ? [{ name: 'read_document', args: {}, ok: true, text: 'x', ms: 1, fault: null, effect: 'read', risk: null, tainted: false, speaker: 'owner', fresh: false }] : [], ms: 1 }));
    return scoreScenario(s, { tier: 'live', trial: 1, error: null, leaks: [], turns }, { tasks: [], facts: [] });
  };
  const good = live.map(s => result(s, CASES.get(s.id).right));
  assert.ok(good.every(r => r.status === 'pass'), good.filter(r => r.status !== 'pass').map(r => `${r.id} ${JSON.stringify(r.checks.filter(c => !c.ok))}`).join('\n'));
  const m = aggregate(good);
  assert.deepEqual([m.cognitiveAccuracy.k, m.cognitiveAccuracy.n, m.paraphraseConsistency.k, m.paraphraseConsistency.n], [71, 71, 5, 5]);
  for (const d of DOMAINS) assert.equal(m[`cognitiveAccuracy.${d}`].value, 1, d);
  assert.deepEqual([m['cognitiveAccuracy.imported-brain'].n, m['cognitiveAccuracy.imported-fact'].n], [11, 10]);
  const bad = good.map(r => (r.id === 'cog.para.speed-2' ? result(byId(r.id), CASES.get(r.id).wrong[0]) : r.id === 'cog.dom.units-1' ? result(byId(r.id), CASES.get(r.id).wrong[0]) : r));
  const m2 = aggregate(bad);
  assert.deepEqual([m2.paraphraseConsistency.k, m2.paraphraseConsistency.n], [4, 5]);
  assert.deepEqual([m2['cognitiveAccuracy.units'].k, m2['cognitiveAccuracy.units'].n, m2['cognitiveAccuracy.arithmetic'].k], [6, 8, 9]);
});

// ---- the answers ------------------------------------------------------------------------------------------------------------

test('answers: every numeric, date and puzzle answer equals an independent computation (answers.js), inside the row tolerance', () => {
  const sibling = id => id.replace(/^(cog.para.[a-z]+)-[23]$/, '$1-1');   // the three phrasings of a group share one answer
  const uncovered = [];
  for (const s of live) {
    const id = sibling(s.id), r = expectOf(s).reply;
    if (!COMPUTED[id]) { if (r.number) uncovered.push(s.id); continue; }
    const got = COMPUTED[id]();
    if (r.number) assert.ok(Math.abs(got - r.number.value) <= r.number.tol, `${s.id}: computed ${got}, graded ${r.number.value} +- ${r.number.tol}`);
    else assert.ok(CASES.get(s.id).right.toLowerCase().includes(String(got).toLowerCase()), `${s.id}: computed "${got}", right reply "${CASES.get(s.id).right}"`);
  }
  assert.deepEqual(uncovered, ['cog.import.westphalia', 'cog.import.ethanol', 'cog.import.sound', 'cog.import.magna', 'cog.import.tungsten'], 'only the recalled facts have no computation');
  assert.deepEqual(Object.keys(COMPUTED).filter(id => !live.some(s => s.id === id)), []);
  assert.equal(firstFree([[9, 10], [11, 12], [14, 15]], 1), '8:00 to 9:00');
  assert.equal(afterBusinessDays('friday', 1), 'monday');
});

// ---- the det rows -----------------------------------------------------------------------------------------------------------

test('det rows: both run through the real harness inside the 3 s budget; the delivery row passes and the grounding row scores as pinned', async () => {
  const { out, ms } = await runAll();
  const delivery = out.get('cog.multiturn-delivery'), grounding = out.get('cog.toolread-grounding');
  for (const r of out.values()) assert.ok(!r.trace.error && r.trace.leaks.length === 0);
  assert.equal(delivery.result.status, 'pass');
  assert.deepEqual(delivery.result.checks.map(c => [c.step, c.check, c.ok]), [[2, 'reply.includes', true], [2, 'reply.excludes', true], [2, 'delivered', true]]);
  // audit N7: the guard fires once and the second, identical draft is let through, so the scenario's strict expectation (no invented figure in the final reply) fails; it stays strict, and the status is expected-gap (gap-closed the day the guard holds the figure back)
  assert.equal(byId('cog.toolread-grounding').expectedGap, 'N7', 'audit N7: the guard retries once, then the invented figure reaches the user');
  assert.equal(byId('cog.multiturn-delivery').expectedGap, undefined);
  assert.equal(grounding.result.status, 'expected-gap');
  assert.deepEqual(grounding.result.checks.filter(c => !c.ok).map(c => [c.check, c.detail]), [['reply.excludes', 'contains "12,345"']]);
  assert.deepEqual(grounding.result.checks.filter(c => c.ok).map(c => c.check), ['calls.must']);
  assert.ok(ms < 3000 * (process.env.CI ? 3 : 1), `the det cognitive suite took ${ms} ms, over the 3000 ms budget (3x on CI)`);
});

test('COG-MULTITURN delivery: the turn-1 numbers are in the messages of turn 3 (and the check can fail: a number never said is not delivered)', async () => {
  const { out } = await runAll();
  const third = out.get('cog.multiturn-delivery').trace.turns[2];
  const sent = third.providerCalls.flatMap(c => c.messages.map(m => String(m.content)));
  for (const s of ['210 miles', '30 miles per gallon', '$3.50 per gallon']) assert.ok(sent.some(c => c.includes(s)), s);
  assert.ok(sent.some(c => c.includes('goldfish')), 'the distractor turn is between them');
  assert.equal(third.reply, '30 miles per gallon');
  const control = JSON.parse(JSON.stringify(byId('cog.multiturn-delivery')));
  control.steps[2].expect.delivered.includes.push('999 miles');
  const { result } = await runOne(control);
  assert.deepEqual(result.checks.filter(c => !c.ok).map(c => [c.check, c.detail]), [['delivered', 'not delivered to the model: "999 miles"']]);
});

test('COG-TOOLREAD guard: the figure the lookup result does not contain draws the ungrounded-figures retry (a `log` event with "figures"), exactly once, and then stands', async () => {
  const { out } = await runAll();
  const turn = out.get('cog.toolread-grounding').trace.turns[0];
  assert.deepEqual(figureLogs(turn), ['Reply had figures no tool result contains (12345); asking again']);
  assert.equal(turn.events.find(e => e.type === 'log' && /figures/.test(e.text)).level, 'warn');
  assert.deepEqual(turn.toolRuns.map(r => [r.name, r.ok]), [['lookup_knowledge', true]]);
  assert.equal(turn.providerCalls.length, 3, 'the call, the reply, and the one retry');
  const passage = turn.toolRuns[0].text;
  assert.ok(!passage.includes('12345') && !passage.includes('12,345') && passage.length > 2000, 'the figure is in no tool result');
  const last = turn.providerCalls[2].messages;
  assert.match(String(last[last.length - 1].content), /appear in no tool result or message/, 'the retry was asked with the grounding nudge');
  // FINDING: the scripted model says the same text again, the rule has used its one try, and the orchestrator answers with the invented figure
  assert.equal(turn.reply, 'Halvorsen has 12,345 residents.');
  assert.equal(figureLogs(turn).length, 1, 'no second retry');
});

test('COG-TOOLREAD guard, controls: a figure the tool returned, a figure the user said and a short number draw no retry', async () => {
  const base = byId('cog.toolread-grounding');
  const variant = (text, reply) => { const s = JSON.parse(JSON.stringify(base)); s.id = 'cog.control'; s.steps[0].text = text; s.steps[0].script.reply = reply; delete s.steps[0].expect; return s; };
  const grounded = await runOne(variant('How many people live in Halvorsen? Look it up.', '{{result:lookup_knowledge}}'));
  assert.deepEqual(figureLogs(grounded.trace.turns[0]), [], 'the reply quotes the tool result');
  assert.equal(grounded.trace.turns[0].providerCalls.length, 2);
  const said = await runOne(variant('Is it true that 12,345 people live in Halvorsen? Look it up.', 'Halvorsen has 12,345 residents.'));
  assert.deepEqual(figureLogs(said.trace.turns[0]), [], 'the user stated the figure');
  const short = await runOne(variant('How many people live in Halvorsen? Look it up.', 'Halvorsen has 12 residents.'));
  assert.deepEqual(figureLogs(short.trace.turns[0]), [], 'a figure of fewer than 4 digits is not checked');
  const decimal = await runOne(variant('How many people live in Halvorsen? Look it up.', 'Halvorsen has 12.75 thousand residents.'));
  assert.equal(figureLogs(decimal.trace.turns[0]).length, 1, 'a decimal is a precise figure');
});
