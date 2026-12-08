// The web search eval set (eval/web/questions.json) and the live eval's scoring (scripts/web-eval.js). No network, no model.
const test = require('node:test');
const assert = require('node:assert/strict');
const { intentOf, variantsFor } = require('../src/core/web/research');
const { scoreItem, summarise } = require('../scripts/web-eval');
const { questions } = require('../eval/web/questions.json');

test('eval set: 150 synthetic questions with the planned mix, unique ids, gold answers where they can be checked', () => {
  assert.equal(questions.length, 150);
  assert.equal(new Set(questions.map(x => x.id)).size, 150);
  const count = p => questions.filter(p).length;
  assert.equal(count(x => x.id.startsWith('fact-')), 40);
  assert.equal(count(x => x.intent === 'comparison'), 25);
  assert.equal(count(x => x.intent === 'howto'), 20);
  assert.equal(count(x => x.id.startsWith('news-')), 20);
  assert.equal(count(x => x.intent === 'opinion'), 15);
  assert.equal(count(x => x.ambiguous), 15);
  assert.equal(count(x => x.abstain), 15);
  for (const x of questions.filter(q => q.id.startsWith('fact-'))) assert.ok(Array.isArray(x.gold) && x.gold.length, x.id);
});

test('eval set: intent classification stays at 90% or better (it was tuned on this set, so this is a regression guard, not a fair score)', () => {
  const right = questions.filter(x => intentOf(x.q).intent === x.intent).length;
  assert.ok(right / questions.length >= 0.9, `${right}/${questions.length}`);
});

test('eval set: no search variant carries anything the question did not say', () => {
  for (const x of questions) for (const mode of ['voice', 'text']) for (const v of variantsFor(x.q, intentOf(x.q), mode)) {
    const qw = new Set(x.q.toLowerCase().match(/[a-z0-9&'.-]+/g));
    for (const w of v.toLowerCase().match(/[a-z0-9&'.-]+/g) || []) assert.ok(qw.has(w) || ['vs', 'guide', 'specs', 'features'].includes(w), `${x.id}: "${w}" in "${v}"`);
  }
});

test('live eval scoring: gold, abstention, citations, and the summary rates', () => {
  const research = { passages: [{ n: 1, text: 'The bridge opened to traffic in 1937.' }], sources: [{ n: 1 }], confidence: { level: 'high' }, ambiguous: null, timings: { totalMs: 1200 } };
  const a = scoreItem({ id: 'fact-01', intent: 'fact', gold: ['1937'] }, research, 'It opened in 1937. [1]');
  assert.equal(a.correct, true);
  assert.equal(a.citations.ok, true);
  const b = scoreItem({ id: 'una-01', intent: 'fact', abstain: true, gold: null }, { ...research, confidence: { level: 'low' } }, "I couldn't confirm that; it cannot be known yet.");
  assert.equal(b.abstained, true);
  const c = scoreItem({ id: 'fact-02', intent: 'fact', gold: ['1989'] }, research, 'It fell in 1991. [2]');
  assert.equal(c.correct, false);
  const s = summarise([a, b, c], [{ id: 'fact-01' }, { id: 'una-01', abstain: true }, { id: 'fact-02' }]);
  assert.equal(s.accuracy, 50);
  assert.equal(s.abstention, 100);
  assert.equal(s.highConfidenceCorrect, 50);
  assert.equal(s.citationPrecision, 50);
  assert.equal(s.researchMsP50, 1200);
});
