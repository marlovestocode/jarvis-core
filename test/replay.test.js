// Replay set (cortex plan phase 2, CL-0115): hallucinated replies recorded from the live JARVIS must be caught by today's reply guards.
// A fixture marked `catch: "gap"` is a known miss; the test pins it as a miss, so the day a guard catches it the test fails and the
// fixture is moved to the guard that now catches it. Add every new hallucination seen in the logs as a fixture here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadFixtures, judge } = require('./helpers/replay');

const fixtures = loadFixtures();

test('replay: the set is not empty and every fixture is well formed', () => {
  assert.ok(fixtures.length >= 3);
  for (const fx of fixtures) {
    assert.ok(fx.id && fx.reply && fx.source, `${fx.id}: id, reply and source are required`);
    assert.ok(['unbacked', 'figures', 'gap'].includes(fx.catch), `${fx.id}: catch must be unbacked, figures or gap`);
    assert.doesNotMatch(JSON.stringify(fx), /Marquis/, `${fx.id}: the user's name is replaced`);
  }
});

for (const fx of fixtures) {
  test(`replay: ${fx.id} (${fx.source})`, () => {
    const r = judge(fx);
    if (fx.catch === 'gap') {
      assert.equal(r.caught, false, `${fx.id} is now caught by ${r.by}: change its catch to "${r.by}"`);
      return;
    }
    assert.equal(r.caught, true, `${fx.id} slipped through: ${fx.why}`);
    assert.equal(r.by, fx.catch);
    if (fx.expectFigure) assert.ok(r.figures.includes(fx.expectFigure), `expected ${fx.expectFigure}, got ${r.figures.join(', ')}`);
  });
}
