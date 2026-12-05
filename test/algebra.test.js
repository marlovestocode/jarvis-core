// Exact algebra (brain/algebra.js) and its three tools. 2x^2 - 5x - 3 = 0 is the regression case from the 2026-12-04 chat;
// every other case is an edge case the tools must say plainly: no real roots, complex, repeated, leading coefficient 0,
// malformed input, no solution, infinitely many. Every answer carries a check by substitution, and the tests read it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { solveOne, solveSystem, transform } = require('../src/core/brain/algebra');
const { createToolRunner } = require('../src/core/tools/registry');
const { skillTools } = require('../src/core/tools/skills');

const runner = createToolRunner(skillTools());
const run = (name, args) => runner.run(name, args, {});
const texts = r => r.roots.map(x => x.text);
const allChecked = r => assert.ok(r.checks.length && r.checks.every(c => c.ok), JSON.stringify(r.checks));

test('2x^2 - 5x - 3 = 0: exact roots -1/2 and 3, by formula, discriminant, completing the square and factoring, checked exactly', async () => {
  const r = solveOne('2x^2 - 5x - 3 = 0');
  assert.equal(r.kind, 'roots');
  assert.deepEqual(texts(r), ['-1/2', '3']);
  assert.equal(r.exact, true);
  assert.ok(r.steps.includes('discriminant b^2 - 4ac = 49 > 0: two real roots'));
  assert.ok(r.steps.includes('completing the square: (x - 5/4)^2 = 49/16'));
  assert.ok(r.steps.includes('factored: (2x + 1)(x - 3) = 0'));
  allChecked(r);
  assert.ok(r.checks.every(c => c.exact), 'rational roots are checked with exact fractions');
  const t = (await run('solve_equation', { equation: '2x^2 - 5x - 3 = 0' })).text;
  assert.match(t, /x = -1\/2 or x = 3 \(exact\)/);
  assert.match(t, /Check by substitution: x = -1\/2: .* = 0 ✓; x = 3: .* = 0 ✓/);
});

test('no real roots: complex pair, exact', async () => {
  const r = solveOne('x^2 - 4x + 13 = 0');
  assert.deepEqual(texts(r), ['2 - 3i', '2 + 3i']);
  assert.equal(r.real.length, 0);
  allChecked(r);
  assert.match(r.steps[1], /< 0: no real roots, two complex roots/);
  assert.match((await run('solve_equation', { equation: 'x^2 = -1' })).text, /No real roots\. Complex roots: x = -i, x = i/);
  assert.deepEqual(texts(solveOne('x^2 + x + 1 = 0')), ['-1/2 - (1/2)√3i', '-1/2 + (1/2)√3i']);
});

test('irrational roots stay exact as square roots', () => {
  const r = solveOne('x^2 - 2 = 0');
  assert.deepEqual(texts(r), ['-√2', '√2']);
  assert.equal(r.exact, true);
  allChecked(r);
  assert.deepEqual(texts(solveOne('x^2/2 + x/3 - 1 = 0')), ['-1/3 - (1/3)√19', '-1/3 + (1/3)√19']);
});

test('repeated roots carry their multiplicity', async () => {
  const r = solveOne('4x^2 - 12x + 9 = 0');
  assert.deepEqual(r.roots.map(x => [x.text, x.mult]), [['3/2', 2]]);
  assert.match(r.steps[1], /: one repeated real root/);
  allChecked(r);
  assert.deepEqual(solveOne('x(x - 2)^2 = 0').roots.map(x => [x.text, x.mult]), [['0', 1], ['2', 2]]);
  assert.match((await run('solve_equation', { equation: 'x^2 - 2x + 1 = 0' })).text, /x = 1 \(repeated, multiplicity 2\)/);
});

test('leading coefficient 0: the equation drops a degree and says so', () => {
  const r = solveOne('0x^2 + 2x - 4 = 0');
  assert.deepEqual(texts(r), ['2']);
  assert.match(r.notes[0], /x\^2 terms cancel \(leading coefficient 0\), so this is degree 1 \(linear\)/);
  allChecked(r);
});

test('no solution and infinitely many', async () => {
  assert.equal(solveOne('2(x + 1) = 2x + 5').kind, 'none');
  assert.equal(solveOne('2(x + 1) = 2x + 2').kind, 'all');
  assert.match((await run('solve_equation', { equation: '2(x + 1) = 2x + 5' })).text, /: no solution\./);
  assert.match((await run('solve_equation', { equation: '2(x + 1) = 2x + 2' })).text, /every x is a solution \(infinitely many\)/);
});

test('polynomials: rational roots by the Rational Zero Theorem, the rest exact or marked approximate', () => {
  const cubic = solveOne('x^3 - 6x^2 + 11x - 6 = 0');
  assert.deepEqual(texts(cubic), ['1', '2', '3']);
  assert.ok(cubic.methods.includes('Rational Zero Theorem with synthetic division'));
  allChecked(cubic);
  const q = solveOne('x^4 - 16 = 0');
  assert.deepEqual(texts(q), ['-2', '2', '-2i', '2i']);
  allChecked(q);
  const odd = solveOne('x^3 - 2x - 5 = 0');           // no rational root
  assert.equal(odd.exact, false);
  assert.equal(odd.real.length, 1);
  assert.ok(Math.abs(odd.real[0].value - 2.0945514815423265) < 1e-9);
  allChecked(odd);
  const quintic = solveOne('x^5 - x - 1 = 0');        // degree 5, no rational root: Durand-Kerner
  assert.equal(quintic.roots.length, 5);
  assert.ok(quintic.methods.some(m => /Durand-Kerner/.test(m)));
  allChecked(quintic);
});

test('inequalities: sign chart, endpoints, all and none', async () => {
  assert.equal(solveOne('x^2 - 4 >= 0').solution, '(-∞, -2] ∪ [2, ∞)');
  assert.equal(solveOne('x^2 - 4 > 0').solution, '(-∞, -2) ∪ (2, ∞)');
  assert.equal(solveOne('2x + 3 > 7').solution, '(2, ∞)');
  assert.equal(solveOne('x^2 - 5x - 3 < 0').solution, '(5/2 - (1/2)√37, 5/2 + (1/2)√37)');
  assert.equal(solveOne('(x - 1)^2 <= 0').solution, '{1}');
  assert.equal(solveOne('x^4 - 5x^2 + 4 >= 0').solution, '(-∞, -2] ∪ [-1, 1] ∪ [2, ∞)');
  assert.equal(solveOne('x^2 + 1 > 0').kind, 'all');
  assert.equal(solveOne('x^2 + 1 < 0').kind, 'none');
  allChecked(solveOne('x^2 - 5x - 3 < 0'));
  assert.match((await run('solve_equation', { equation: 'x^2 ≤ 9' })).text, /x in \[-3, 3\]/);
  assert.equal((await run('solve_equation', { equation: 'sin(x) > 0' })).ok, false);
});

test('linear systems: unique, none, infinitely many, non-linear refused', async () => {
  const u = solveSystem(['x + y + z = 6', '2y + 5z = -4', '2x + 5y - z = 27']);
  assert.deepEqual(u.solution, [{ variable: 'x', value: '5' }, { variable: 'y', value: '3' }, { variable: 'z', value: '-2' }]);
  allChecked(u);
  assert.deepEqual(solveSystem(['x/2 + y/3 = 1', 'x - y = 0']).solution.map(s => s.value), ['6/5', '6/5']);
  const none = solveSystem(['2x + y = 1', '4x + 2y = 6']);
  assert.equal(none.kind, 'none');
  assert.match(none.steps.at(-1), /0 = 4: a contradiction/);
  const inf = solveSystem(['2x + y = 1', '4x + 2y = 2']);
  assert.equal(inf.kind, 'infinite');
  assert.deepEqual(inf.solution, [{ variable: 'x', value: '1/2 - (1/2)t' }, { variable: 'y', value: 't' }]);
  allChecked(inf);
  assert.throws(() => solveSystem(['x*y = 1', 'x + y = 2']), /not linear in x/);
  assert.match((await run('solve_system', { equations: ['x + y = 3', 'x - y = 1'] })).text, /x = 2, y = 1 \(exact\).*holds ✓.*holds ✓/);
});

test('simplify, expand and factor, each checked against the input', async () => {
  for (const [e, a, want] of [['(x+1)^2', 'expand', 'x ^ 2 + 2 * x + 1'], ['2x + 3x - x^2/x', 'simplify', '4 * x'],
    ['2x^2 - 5x - 3', 'factor', '(2x + 1) * (x - 3)'], ['x^3 - 3x^2 + 3x - 1', 'factor', '(x - 1)^3'], ['2x^2 - 8', 'factor', '2 * (x + 2) * (x - 2)'],
    ['x^4 - 1', 'factor', '(x^2 + 1) * (x + 1) * (x - 1)'], ['x^2 + 1', 'factor', 'x^2 + 1']]) {
    const r = transform(e, a);
    assert.equal(r.result, want, `${a} ${e}`);
    allChecked(r);
  }
  assert.throws(() => transform('x^2 = 4', 'simplify'), /without "="/);
  assert.match((await run('simplify_expression', { expression: '(x + 2)(x - 3)', action: 'expand' })).text, /x \^ 2 - x - 6/);
});

test('malformed input and ambiguous unknowns are errors, not guesses', async () => {
  assert.throws(() => solveOne('2x+ = 3'), /Could not read "2x\+ = 3"/);
  assert.throws(() => solveOne(''), /Empty input/);
  assert.throws(() => solveOne('x^2 + y = 0'), /More than one unknown \(x, y\)/);
  assert.throws(() => solveOne('x < 1 < 2'), /one relation/);
  assert.throws(() => solveOne('y^2 + x = 0', { variable: 'y' }), /Unknown name "x" \(only y may vary\)/);
  assert.deepEqual(texts(solveOne('t^2 - 9 = 0')), ['-3', '3']);   // one unknown: whatever its name
  const bad = await run('solve_equation', { equation: '2x^2 - = 0' });
  assert.equal(bad.ok, false);
  assert.match(bad.text, /^Error: Could not read/);
});

test('not a polynomial: numeric roots, labelled approximate and checked', async () => {
  const t = (await run('solve_equation', { equation: 'cos(t) = t' })).text;
  assert.match(t, /t ≈ 0\.739085133215/);
  assert.match(t, /not a polynomial/);
  assert.match(t, /✓/);
});

test('algebra requests load the math group; look-alikes do not', () => {
  const { loadGroups, buildCatalog } = require('../src/core/skills');
  const { selectGroups } = require('../src/core/skills/select');
  const { toolDeps } = require('./helpers/tool-deps');
  const cat = buildCatalog(loadGroups(toolDeps()));
  const groups = t => selectGroups(t, {}, cat);
  for (const t of ['2x^2 - 5x - 3 = 0', 'expand (x+1)^2', 'simplify 2x + 3x - x^2/x', 'solve the inequality x^2 < 9', 'find x and y if 2x + y = 1 and x - y = 2'])
    assert.ok(groups(t).includes('math'), t);
  for (const t of ['expand the window', 'simplify my morning routine']) assert.ok(!groups(t).includes('math'), t);
});
