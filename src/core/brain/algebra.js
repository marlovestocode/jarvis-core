'use strict';
// Exact algebra on top of mathjs (parsing, polynomial form, exact fractions, cubic roots, simplify, derivative).
// The methods follow textbook algebra; each result says which method ran, the key steps, and a check by substitution.
//   Quadratics: factoring, completing the square, quadratic formula, discriminant (OpenStax College Algebra 2e, 2.5).
//   Polynomials: Rational Zero Theorem + synthetic division (OpenStax College Algebra 2e, 5.5); cubics left over: mathjs
//     polynomialRoot; degree 4+ left over: Durand-Kerner iteration (Kerner 1966, Numerische Mathematik 8), marked approximate.
//   Inequalities: critical points + a test point in each interval (OpenStax Intermediate Algebra 2e, 9.8).
//   Linear systems: Gauss-Jordan elimination on exact fractions (OpenStax College Algebra 2e, 7.6).
//   Simplify / expand: mathjs simplify and rationalize (mathjs.org/docs/expressions/algebra.html).
const math = require('mathjs');

const F = x => math.fraction(x);
const ZERO = F(0);
const isZero = f => f.n === 0n;
const fstr = f => f.toFraction();
const RELATIONS = { equal: '=', smaller: '<', smallerEq: '<=', larger: '>', largerEq: '>=' };
const CONSTANTS = new Set(['pi', 'e', 'i', 'tau', 'phi', 'Infinity', 'NaN']);
const MAX_INT = 1e6;           // the Rational Zero Theorem only tries divisors of coefficients up to this size
const INEXACT_DEN = 1000000n;  // a coefficient with a bigger denominator came from pi, sqrt(2)...: the roots are approximate

// ---- parsing -------------------------------------------------------------------------------------------------------
// "a = b", "a <= b", "a ≥ b": mathjs reads "=" as assignment, so a lone "=" becomes "==" before parsing.
function parseRelation(text) {
  const src = String(text ?? '').trim();
  if (!src) throw new Error('Empty input');
  // two spellings mathjs reads otherwise: "0x^2" (a hex number) and "x(x-2)" (a call of a function x): both mean a product
  const fixed = src.replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/(?<![<>=!])=(?!=)/g, '==')
    .replace(/\b0(?=[a-zA-Z])/g, '0*')
    .replace(/(^|[^a-zA-Z_.])([a-zA-Z])\s*\(/g, (m, pre, name) => (typeof math[name] === 'function' ? m : `${pre}${name}*(`));
  let node;
  try { node = math.parse(fixed); } catch (err) { throw new Error(`Could not read "${src}": ${err.message}`); }
  if (node.isRelationalNode) throw new Error(`Use one relation (=, <, <=, >, >=) in "${src}"; split a chain like "1 < x < 3" into two`);
  if (node.isOperatorNode && RELATIONS[node.fn] && node.args.length === 2) {
    if (node.args.some(a => a.isOperatorNode && RELATIONS[a.fn])) throw new Error(`Use one relation (=, <, <=, >, >=) in "${src}"`);
    return { src, op: RELATIONS[node.fn], lhs: node.args[0], rhs: node.args[1] };
  }
  if (node.isOperatorNode && node.fn === 'unequal') throw new Error('"≠" is not supported; use =, <, <=, > or >=');
  return { src, op: null, lhs: node, rhs: new math.ConstantNode(0) };
}

const symbolsOf = node => [...new Set(node.filter(n => n.isSymbolNode && !CONSTANTS.has(n.name) && !(n.name in math && typeof math[n.name] === 'function')).map(n => n.name))];
const differenceOf = r => new math.OperatorNode('-', 'subtract', [r.lhs, r.rhs]);

// The polynomial in `v` that lhs - rhs equals, as exact ascending coefficients; null when it is not a polynomial.
function polynomialOf(diff, v) {
  let detail;
  try { detail = math.rationalize(diff, {}, true); } catch { return null; }
  if (detail.denominator && symbolsOf(detail.denominator).includes(v)) return null;   // v in a denominator: a rational equation
  const den = detail.denominator ? Number(math.evaluate(detail.denominator.toString())) : 1;
  let raw = detail.coefficients;
  if (!raw?.length) {   // a constant: rationalize gives no coefficients
    const c = Number(math.evaluate(detail.numerator ? detail.numerator.toString() : diff.toString()));
    if (!Number.isFinite(c)) return null;
    raw = [c];
  }
  let exact = true;
  const coeffs = raw.map(c => { const f = F(Number(c) / den); if (f.d > INEXACT_DEN) exact = false; return f; });
  while (coeffs.length > 1 && isZero(coeffs.at(-1))) coeffs.pop();
  return { coeffs, exact };
}

// The highest power of v written in the input ("0x^2 + 2x" says 2 even though the x^2 term is zero).
function writtenDegree(node, v) {
  let d = 0;
  node.traverse(n => {
    if (n.isSymbolNode && n.name === v) d = Math.max(d, 1);
    if (n.isOperatorNode && n.fn === 'pow' && n.args[0].isSymbolNode && n.args[0].name === v && n.args[1].isConstantNode) d = Math.max(d, Number(n.args[1].value));
  });
  return d;
}

// ---- small exact helpers -------------------------------------------------------------------------------------------
const babs = x => (x < 0n ? -x : x);
const bgcd = (a, b) => { a = babs(a); b = babs(b); while (b) [a, b] = [b, a % b]; return a; };
const blcm = (a, b) => (a / bgcd(a, b)) * b;
const intOf = f => f.s * f.n;

// ascending fraction coefficients -> primitive integer coefficients (same roots)
function integerCoeffs(coeffs) {
  const L = coeffs.reduce((l, c) => blcm(l, c.d), 1n);
  let ints = coeffs.map(c => intOf(c.mul(F(L))));
  const g = ints.reduce((a, b) => bgcd(a, b), 0n) || 1n;
  ints = ints.map(x => x / g);
  if (ints.at(-1) < 0n) ints = ints.map(x => -x);
  return ints;
}

function divisors(n) {
  n = Number(babs(n));
  const out = [];
  for (let k = 1; k * k <= n; k++) if (n % k === 0) { out.push(k); if (k * k !== n) out.push(n / k); }
  return out;
}

// synthetic division by (x - r): { quotient, remainder }
function synth(coeffs, r) {
  const q = [];
  let acc = ZERO;
  for (let k = coeffs.length - 1; k >= 0; k--) { acc = acc.mul(r).add(coeffs[k]); q.unshift(acc); }
  const remainder = q.shift();
  return { quotient: q, remainder };
}

const polyText = (coeffs, v) => {
  const parts = [];
  for (let k = coeffs.length - 1; k >= 0; k--) {
    const c = coeffs[k];
    if (isZero(c) && coeffs.length > 1) continue;
    const mag = c.abs(), sign = c.compare(0) < 0 ? '-' : '+';
    const num = k > 0 && mag.equals(1) ? '' : fstr(mag);
    const pow = k === 0 ? '' : k === 1 ? v : `${v}^${k}`;
    parts.push({ sign, body: num + pow || '0' });
  }
  return parts.map((p, i) => (i === 0 ? (p.sign === '-' ? '-' : '') + p.body : ` ${p.sign} ${p.body}`)).join('');
};

// (qx - p) for each rational root p/q, repeated ones as a power, x itself for the root 0
function linearFactors(fracs, v) {
  const lin = fracs.map(f => (isZero(f) ? v : `(${f.d === 1n ? '' : f.d}${v} ${f.compare(0) < 0 ? '+' : '-'} ${f.abs().n})`));
  return [...new Set(lin)].map(t => { const k = lin.filter(x => x === t).length; return k > 1 ? `${t}^${k}` : t; });
}

// a square-free split of a non-negative integer: n = k^2 * m
function squareSplit(n) {
  let k = 1n, m = n;
  for (let p = 2n; p * p <= m; p++) while (m % (p * p) === 0n) { m /= p * p; k *= p; }
  return { k, m };
}

// ---- roots of a polynomial -----------------------------------------------------------------------------------------
// root: { text, value: number | {re, im}, mult, exact }
const rational = (f, mult = 1) => ({ text: fstr(f), value: f.valueOf(), mult, exact: true, frac: f });

// ax^2 + bx + c with exact coefficients: the quadratic formula, with the discriminant and completing the square as steps
function quadratic(c, b, a, steps, v = 'x') {
  const D = b.mul(b).sub(F(4).mul(a).mul(c));
  steps.push(`a = ${fstr(a)}, b = ${fstr(b)}, c = ${fstr(c)}`);
  steps.push(`discriminant b^2 - 4ac = ${fstr(D)}${D.compare(0) > 0 ? ' > 0: two real roots' : D.compare(0) === 0 ? ': one repeated real root' : ' < 0: no real roots, two complex roots'}`);
  const h = b.neg().div(a.mul(2));                       // vertex x = -b/2a
  const k = D.div(a.mul(a).mul(4));                      // (x + b/2a)^2 = D/4a^2
  steps.push(`completing the square: ${isZero(h) ? v : `(${v} ${h.compare(0) > 0 ? "-" : "+"} ${fstr(h.abs())})`}^2 = ${fstr(k)}`);
  steps.push(`quadratic formula: x = (-b ± √D) / 2a = (${fstr(b.neg())} ± √${fstr(D)}) / ${fstr(a.mul(2))}`);
  if (isZero(D)) return [rational(h, 2)];
  // √D exactly: D = p/q, √D = √(p q)/q = k√m/q
  const pq = babs(D.n * D.d);
  const { k: sk, m: sm } = squareSplit(pq);
  const rootD = F(sk).div(F(D.d));                       // √|D| = rootD * √sm
  if (sm === 1n && D.compare(0) > 0) {
    const r1 = h.sub(rootD.div(a.mul(2))), r2 = h.add(rootD.div(a.mul(2)));
    const [lo, hi] = r1.compare(r2) <= 0 ? [r1, r2] : [r2, r1];
    return [rational(lo), rational(hi)];
  }
  const coef = rootD.div(a.mul(2)).abs();                // x = h ± coef*√sm (times i when D < 0)
  const surd = sm === 1n ? (coef.equals(1) ? '' : fstr(coef)) : `${coef.equals(1) ? '' : fstr(coef)}√${sm}`.replace(/^(\d+)\/(\d+)√/, '($1/$2)√');
  const unit = D.compare(0) < 0 ? 'i' : '';
  const mag = coef.valueOf() * Math.sqrt(Number(sm));
  const base = isZero(h) ? '' : `${fstr(h)} `;
  const mk = sign => ({
    text: base ? `${base}${sign} ${surd}${unit}` : `${sign === '-' ? '-' : ''}${surd}${unit}`,
    value: unit ? { re: h.valueOf(), im: sign === '-' ? -mag : mag } : h.valueOf() + (sign === '-' ? -mag : mag),
    mult: 1, exact: true,
  });
  return [mk('-'), mk('+')];
}

// Durand-Kerner: all complex roots of a monic-normalised polynomial (numbers, ascending), for degree 4+ leftovers
function durandKerner(coeffs) {
  const n = coeffs.length - 1, lead = coeffs[n];
  const c = coeffs.map(x => math.complex(x / lead));
  const p = z => { let acc = math.complex(1, 0); for (let k = n - 1; k >= 0; k--) acc = math.add(math.multiply(acc, z), c[k]); return acc; };
  let z = Array.from({ length: n }, (_, k) => math.pow(math.complex(0.4, 0.9), k));
  for (let it = 0; it < 500; it++) {
    let moved = 0;
    z = z.map((zi, i) => {
      let den = math.complex(1, 0);
      z.forEach((zj, j) => { if (j !== i) den = math.multiply(den, math.subtract(zi, zj)); });
      const step = math.divide(p(zi), den);
      moved = Math.max(moved, math.abs(step));
      return math.subtract(zi, step);
    });
    if (moved < 1e-14) break;
  }
  return z;
}

const clean = x => (Math.abs(x) < 1e-12 ? 0 : x);
function numericRoots(coeffs) {
  const nums = coeffs.map(f => f.valueOf());
  const zs = nums.length <= 4 ? math.polynomialRoot(...nums) : durandKerner(nums);
  return zs.map(z => {
    const re = clean(typeof z === 'number' ? z : z.re), im = clean(typeof z === 'number' ? 0 : z.im);
    return im ? { text: `${fmt(re)} ${im < 0 ? '-' : '+'} ${fmt(Math.abs(im))}i`, value: { re, im }, mult: 1, exact: false }
      : { text: fmt(re), value: re, mult: 1, exact: false };
  });
}
const fmt = x => String(Number(x.toPrecision(12)));

// All roots of an exact polynomial (ascending coefficients, degree >= 1), with the method and steps.
function polyRoots(coeffs, v, exact) {
  const steps = [];
  const roots = [];
  let work = coeffs.slice();
  const methods = [];
  const deg = work.length - 1;
  if (!exact) {
    methods.push('numeric root finding (the coefficients are not exact fractions)');
    return { roots: numericRoots(work), methods, steps };
  }
  if (deg === 1) {
    methods.push('linear: isolate the variable');
    const r = work[0].neg().div(work[1]);
    steps.push(`${fstr(work[1])}${v} = ${fstr(work[0].neg())}, so ${v} = ${fstr(work[0].neg())} / ${fstr(work[1])}`);
    return { roots: [rational(r)], methods, steps };
  }
  if (deg === 2) {
    methods.push('quadratic formula with the discriminant (also completing the square)');
    const rs = quadratic(work[0], work[1], work[2], steps, v);
    if (rs.every(r => r.frac)) {
      const ints = integerCoeffs(work);
      const fracs = rs.flatMap(r => Array(r.mult).fill(r.frac));
      const lead = F(ints[2]).div(F(fracs.reduce((p, f) => p * f.d, 1n)));
      steps.push(`factored: ${lead.equals(1) ? '' : fstr(lead)}${linearFactors(fracs, v).join('')} = 0`);
      methods.push('factoring');
    }
    return { roots: rs, methods, steps };
  }
  // zero roots first
  let zeroMult = 0;
  while (work.length > 1 && isZero(work[0])) { work.shift(); zeroMult++; }
  if (zeroMult) { roots.push(rational(ZERO, zeroMult)); steps.push(`factor out ${v}${zeroMult > 1 ? '^' + zeroMult : ''}: root ${v} = 0${zeroMult > 1 ? ` (multiplicity ${zeroMult})` : ''}`); }
  // Rational Zero Theorem: candidates ±p/q, p | constant term, q | leading coefficient
  if (work.length > 3) {
    const ints = integerCoeffs(work);
    if (babs(ints[0]) <= BigInt(MAX_INT) && babs(ints.at(-1)) <= BigInt(MAX_INT)) {
      methods.push('Rational Zero Theorem with synthetic division');
      const cands = [];
      for (const p of divisors(ints[0])) for (const q of divisors(ints.at(-1))) for (const s of [1, -1]) {
        const f = F(s * p).div(F(q));
        if (!cands.some(c => c.equals(f))) cands.push(f);
      }
      cands.sort((a, b) => a.abs().compare(b.abs()) || a.compare(b));
      steps.push(`candidates ±p/q: ${cands.length} to try`);
      for (const r of cands) {
        let mult = 0;
        while (work.length > 1) { const { quotient, remainder } = synth(work, r); if (!isZero(remainder)) break; work = quotient; mult++; }
        if (mult) { roots.push(rational(r, mult)); steps.push(`synthetic division: ${v} = ${fstr(r)} is a root${mult > 1 ? ` (multiplicity ${mult})` : ''}; left ${polyText(work, v)}`); }
        if (work.length <= 3) break;
      }
    }
  }
  const left = work.length - 1;
  if (left === 1) roots.push(rational(work[0].neg().div(work[1])));
  else if (left === 2) { methods.push('quadratic formula on what is left'); roots.push(...quadratic(work[0], work[1], work[2], steps, v)); }
  else if (left >= 3) {
    methods.push(left === 3 ? 'cubic formula on what is left (mathjs polynomialRoot), approximate' : 'Durand-Kerner iteration on what is left, approximate');
    steps.push(`no rational root of ${polyText(work, v)}: solved numerically`);
    roots.push(...numericRoots(work));
  }
  return { roots, methods, steps };
}

// ---- verification by substitution ------------------------------------------------------------------------------
const valueNode = root => (typeof root.value === 'number' ? root.value : math.complex(root.value.re, root.value.im));
function checkRoot(r, rel, v, scale) {
  if (r.frac) {   // a rational root: both sides as exact fractions
    const put = n => n.transform(x => (x.isSymbolNode && x.name === v ? new math.ParenthesisNode(math.parse(r.text)) : x)).toString().replace(/ \/ /g, '/');
    const lv = evalFraction(rel.lhs, v, r.frac), rv = evalFraction(rel.rhs, v, r.frac);
    if (lv && rv) return { ok: lv.equals(rv), exact: true, text: `${v} = ${r.text}: ${put(rel.lhs)} = ${fstr(lv)}${rel.rhs.isConstantNode ? '' : `, right side ${put(rel.rhs)} = ${fstr(rv)}`}` };
  }
  // a surd, complex or approximate root: left minus right, numerically
  const size = math.abs(math.evaluate(differenceOf(rel).toString(), { [v]: valueNode(r) }));
  return { ok: size <= 1e-9 * scale, exact: false, text: `${v} = ${r.text}: left - right = ${size === 0 ? '0' : size.toExponential(1)}` };
}
// exact value of a polynomial expression at a fraction (Horner on its own coefficients), or null
function evalFraction(diff, v, f) {
  const poly = polynomialOf(diff, v);
  if (!poly?.exact) return null;
  return poly.coeffs.reduceRight((acc, c) => acc.mul(f).add(c), ZERO);
}

// ---- solve one equation or inequality in one variable ----------------------------------------------------------------
function pickVariable(node, variable) {
  const syms = symbolsOf(node);
  if (variable) {
    const extra = syms.filter(s => s !== variable);
    if (extra.length) throw new Error(`Unknown name "${extra[0]}" (only ${variable} may vary); for several unknowns use solve_system`);
    return variable;
  }
  if (syms.length > 1) throw new Error(`More than one unknown (${syms.join(', ')}): give the variable, or use solve_system`);
  return syms[0] || 'x';
}

function solveOne(text, { variable } = {}) {
  const r = parseRelation(text);
  const diff = differenceOf(r);
  const v = pickVariable(diff, variable);
  const poly = polynomialOf(diff, v);
  if (!poly) return { kind: 'not_polynomial', variable: v, relation: r };
  const deg = poly.coeffs.length - 1;
  const notes = [];
  const wd = writtenDegree(diff, v);
  if (wd > deg && poly.exact) notes.push(`the ${wd > 1 ? `${v}^${wd}` : v} terms cancel (leading coefficient 0), so this is degree ${deg}${deg === 1 ? ' (linear)' : deg === 0 ? ' (no variable left)' : ''}`);
  const form = `${polyText(poly.coeffs, v)} ${r.op || '='} 0`;
  if (r.op && r.op !== '=') return { ...inequality(poly, r.op, v, diff, r), form, notes };
  if (!r.op) notes.push('no "=" given: solved as = 0');
  if (deg === 0) {
    const always = isZero(poly.coeffs[0]);
    return { kind: always ? 'all' : 'none', variable: v, form, notes, methods: ['simplify both sides'], steps: [`both sides simplify to ${always ? 'the same thing' : `${fstr(poly.coeffs[0])} = 0, which is false`}`],
      checks: [{ ok: true, exact: true, text: always ? `${v} = 0 and ${v} = 1 both satisfy it` : 'no value can make it true' }] };
  }
  const { roots, methods, steps } = polyRoots(poly.coeffs, v, poly.exact);
  const scale = 1 + poly.coeffs.reduce((s, c) => s + Math.abs(c.valueOf()), 0) * Math.max(1, ...roots.map(x => (typeof x.value === 'number' ? Math.abs(x.value) : Math.hypot(x.value.re, x.value.im)))) ** deg;
  const checks = roots.map(x => checkRoot(x, r, v, scale));
  const real = roots.filter(x => typeof x.value === 'number');
  return { kind: 'roots', variable: v, form, degree: deg, roots, real, complex: roots.filter(x => typeof x.value !== 'number'), methods, steps, checks, notes, exact: roots.every(x => x.exact) };
}

// ---- inequalities: critical points and a sign chart -----------------------------------------------------------------
function inequality(poly, op, v, diff, rel) {
  const holds = x => Boolean(math.evaluate(rel.src.replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/(?<![<>=!])=(?!=)/g, '=='), { [v]: x }));
  const sign = x => poly.coeffs.reduceRight((acc, c) => acc * x + c.valueOf(), 0);
  const strict = op === '<' || op === '>';
  const steps = [`move everything to one side: ${polyText(poly.coeffs, v)} ${op} 0`];
  const deg = poly.coeffs.length - 1;
  let crit = [];
  if (deg >= 1) {
    const pr = polyRoots(poly.coeffs, v, poly.exact);
    crit = pr.roots.filter(x => typeof x.value === 'number').sort((a, b) => a.value - b.value);
  }
  steps.push(crit.length ? `critical points (where it equals 0): ${crit.map(c => c.text).join(', ')}` : 'no real critical points: the sign never changes');
  // test points: left of the first point, between points, right of the last
  const pts = crit.map(c => c.value);
  const tests = pts.length ? [pts[0] - 1, ...pts.slice(1).map((p, i) => (p + pts[i]) / 2), pts.at(-1) + 1] : [0];
  const inside = tests.map(t => holds(t));
  steps.push('sign chart: ' + tests.map((t, i) => `${v} = ${fmt(t)} → ${fmt(sign(t))} (${inside[i] ? 'true' : 'false'})`).join('; '));
  // build the solution set from intervals and included endpoints
  const pieces = [];
  const ends = pts.map(() => !strict);
  for (let i = 0; i < tests.length; i++) {
    if (!inside[i]) continue;
    const lo = i === 0 ? null : i - 1, hi = i === tests.length - 1 ? null : i;
    pieces.push({ lo, hi, loIn: lo !== null && ends[lo], hiIn: hi !== null && ends[hi] });
  }
  // merge intervals that touch at an included point, and add included points that sit alone
  const merged = [];
  for (const p of pieces) {
    const last = merged.at(-1);
    if (last && last.hi !== null && last.hi === p.lo && ends[p.lo]) { last.hi = p.hi; last.hiIn = p.hiIn; } else merged.push({ ...p });
  }
  if (!strict) pts.forEach((_, i) => { if (!merged.some(m => (m.lo === i && m.loIn) || (m.hi === i && m.hiIn) || ((m.lo === null || m.lo < i) && (m.hi === null || m.hi > i)))) merged.push({ point: i }); });
  merged.sort((a, b) => (a.point ?? a.lo ?? -1) - (b.point ?? b.lo ?? -1));
  const txt = merged.map(m => (m.point !== undefined ? `{${crit[m.point].text}}`
    : `${m.lo === null ? '(-∞' : (m.loIn ? '[' : '(') + crit[m.lo].text}, ${m.hi === null ? '∞)' : crit[m.hi].text + (m.hiIn ? ']' : ')')}`));
  const all = merged.length === 1 && merged[0].lo === null && merged[0].hi === null;
  const checks = tests.map((t, i) => ({ ok: holds(t) === inside[i], exact: false, text: `${v} = ${fmt(t)}: ${inside[i] ? 'true' : 'false'}` }));
  const scale = 1 + poly.coeffs.reduce((t, c) => t + Math.abs(c.valueOf()), 0) * Math.max(1, ...pts.map(Math.abs)) ** deg;
  crit.forEach(c => checks.push({ ok: Math.abs(sign(c.value)) <= 1e-9 * scale, exact: false, text: `${v} = ${c.text}: equals 0, so ${strict ? 'excluded' : 'included'}` }));
  return { kind: merged.length ? (all ? 'all' : 'interval') : 'none', variable: v, solution: all ? '(-∞, ∞)' : merged.length ? txt.join(' ∪ ') : '∅',
    methods: ['critical points and a sign chart (one test point in each interval)'], steps, checks, exact: crit.every(c => c.exact) };
}

// ---- linear systems -------------------------------------------------------------------------------------------------
function solveSystem(equations, { variables } = {}) {
  if (!Array.isArray(equations) || !equations.length) throw new Error('Give at least one equation');
  const rels = equations.map(e => parseRelation(e));
  const bad = rels.find(r => r.op && r.op !== '=');
  if (bad) throw new Error(`"${bad.src}" is not an equation; systems take "=" only`);
  const diffs = rels.map(differenceOf);
  const vars = variables?.length ? variables : [...new Set(diffs.flatMap(symbolsOf))].sort();
  if (!vars.length) throw new Error('No unknowns found');
  const extra = [...new Set(diffs.flatMap(symbolsOf))].filter(s => !vars.includes(s));
  if (extra.length) throw new Error(`Unknown name "${extra[0]}" (not in the variables ${vars.join(', ')})`);
  // A[i][j] = d(diff_i)/d(var_j), which must be a constant; b[i] = -diff_i at all zeros
  const zeros = Object.fromEntries(vars.map(x => [x, 0]));
  const rows = diffs.map((d, i) => {
    const row = vars.map(x => {
      const der = math.simplify(math.derivative(d, x));
      if (symbolsOf(der).length) throw new Error(`"${rels[i].src}" is not linear in ${x} (its rate of change still depends on ${symbolsOf(der).join(', ')})`);
      return F(Number(der.evaluate()));
    });
    row.push(F(Number(d.evaluate(zeros))).neg());
    return row;
  });
  const steps = [`augmented matrix [A | b]: ${rows.map(r => '[' + r.map(fstr).join(' ') + ']').join(' ')}`];
  // Gauss-Jordan elimination on exact fractions
  const n = vars.length, m = rows.length, pivots = [];
  let r = 0;
  for (let c = 0; c < n && r < m; c++) {
    const p = rows.findIndex((row, i) => i >= r && !isZero(row[c]));
    if (p < 0) continue;
    if (p !== r) { [rows[p], rows[r]] = [rows[r], rows[p]]; steps.push(`swap R${r + 1} and R${p + 1}`); }
    const piv = rows[r][c];
    if (!piv.equals(1)) { rows[r] = rows[r].map(x => x.div(piv)); steps.push(`R${r + 1} = R${r + 1} / ${fstr(piv)}`); }
    for (let i = 0; i < m; i++) {
      if (i === r || isZero(rows[i][c])) continue;
      const k = rows[i][c];
      rows[i] = rows[i].map((x, j) => x.sub(k.mul(rows[r][j])));
      steps.push(`R${i + 1} = R${i + 1} ${k.compare(0) < 0 ? '+' : '-'} ${k.abs().equals(1) ? "" : fstr(k.abs()) + "·"}R${r + 1}`);
    }
    pivots.push(c); r++;
  }
  const methods = ['Gauss-Jordan elimination on exact fractions'];
  const contradiction = rows.find(row => row.slice(0, n).every(isZero) && !isZero(row[n]));
  if (contradiction) {
    steps.push(`a row reads 0 = ${fstr(contradiction[n])}: a contradiction`);
    return { kind: 'none', variables: vars, methods, steps, checks: [{ ok: true, exact: true, text: `0 = ${fstr(contradiction[n])} is false, so no values work` }] };
  }
  const free = vars.filter((_, j) => !pivots.includes(j));
  const params = free.map((_, k) => (free.length === 1 ? 't' : `t${k + 1}`));
  const exprOf = j => {
    const fi = free.indexOf(vars[j]);
    if (fi >= 0) return { text: params[fi], at: ps => ps[fi] };
    const row = rows[pivots.indexOf(j)];
    const terms = free.map((fv, k) => ({ c: row[vars.indexOf(fv)].neg(), p: params[k] })).filter(t => !isZero(t.c));
    const text = [fstr(row[n]), ...terms.map(t => `${t.c.compare(0) < 0 ? '- ' : '+ '}${t.c.abs().equals(1) ? "" : t.c.d === 1n ? fstr(t.c.abs()) : `(${fstr(t.c.abs())})`}${t.p}`)].join(' ').replace(/^0 \+ /, '').replace(/^0 - /, '-');
    return { text: terms.length ? text : fstr(row[n]), at: ps => terms.reduce((s, t) => s.add(t.c.mul(ps[params.indexOf(t.p)])), row[n]) };
  };
  const sol = vars.map((x, j) => ({ variable: x, ...exprOf(j) }));
  // check: substitute into every original equation (free parameters at 0 and 1)
  const trials = free.length ? [params.map(() => F(0)), params.map(() => F(1))] : [[]];
  const checks = [];
  for (const ps of trials) {
    const at = Object.fromEntries(sol.map(s => [s.variable, s.at(ps)]));
    rels.forEach((rel, i) => {
      const val = evalLinear(diffs[i], vars, at);
      checks.push({ ok: isZero(val), exact: true, text: `${rel.src} with ${vars.map(x => `${x} = ${fstr(at[x])}`).join(', ')}: ${isZero(val) ? "holds" : `off by ${fstr(val)}`}` });
    });
  }
  return { kind: free.length ? 'infinite' : 'unique', variables: vars, free: params, solution: sol.map(s => ({ variable: s.variable, value: s.text })), methods, steps, checks };
}
// diff_i at the point, exactly: its constant plus each coefficient times the value
function evalLinear(diff, vars, at) {
  const zeros = Object.fromEntries(vars.map(x => [x, 0]));
  let acc = F(Number(diff.evaluate(zeros)));
  for (const x of vars) acc = acc.add(F(Number(math.simplify(math.derivative(diff, x)).evaluate())).mul(at[x]));
  return acc;
}

// ---- simplify / expand / factor -------------------------------------------------------------------------------------
function transform(expression, action = 'simplify') {
  const r = parseRelation(expression);
  if (r.op) throw new Error('Give an expression without "=" or an inequality; to solve it use solve_equation');
  const node = r.lhs;
  let out, method;
  if (action === 'simplify') { out = math.simplify(node).toString(); method = 'mathjs simplify (combines like terms, cancels, folds constants)'; }
  else if (action === 'expand') {
    try { out = math.simplify(math.rationalize(node)).toString(); } catch (err) { throw new Error(`Cannot expand "${r.src}": ${err.message}`); }
    method = 'mathjs rationalize (multiplies out into a polynomial or one fraction), then simplify';
  } else if (action === 'factor') { ({ out, method } = factor(node)); }
  else throw new Error(`Unknown action "${action}" (simplify, expand or factor)`);
  // check: the result equals the input at a few points
  const vars = symbolsOf(node);
  const checks = [0.7, -1.3, 2.9].map(t => {
    const scope = Object.fromEntries(vars.map((x, k) => [x, t + k / 7]));
    const a = math.evaluate(node.toString(), scope), b = math.evaluate(out, scope);
    const ok = Math.abs(a - b) <= 1e-9 * (1 + Math.abs(a));
    return { ok, exact: false, text: `${vars.map(x => `${x} = ${fmt(scope[x])}`).join(', ') || 'value'}: ${fmt(a)} vs ${fmt(b)}` };
  });
  return { kind: action, input: r.src, result: out, methods: [method], checks };
}

function factor(node) {
  const vars = symbolsOf(node);
  if (vars.length !== 1) throw new Error('factor works on one-variable polynomials');
  const v = vars[0];
  const poly = polynomialOf(node, v);
  if (!poly || !poly.exact) throw new Error('factor works on polynomials with exact (fraction) coefficients');
  let work = poly.coeffs.slice();
  const linear = [];
  if (work.length > 2) {
    const sol = polyRoots(work, v, true);
    for (const root of sol.roots.filter(x => x.frac)) for (let k = 0; k < root.mult; k++) { work = synth(work, root.frac).quotient; linear.push(root.frac); }
  }
  // P = work * prod(x - p/q) = (work / prod q) * prod(qx - p)
  const denom = linear.reduce((p, f) => p * f.d, 1n);
  work = work.map(c => c.div(F(denom)));
  const content = work.length > 1 ? (() => { const ints = integerCoeffs(work); const c = work.at(-1).div(F(ints.at(-1))); return c; })() : work[0];
  const rest = work.length > 1 ? work.map(c => c.div(content)) : null;
  const grouped = linearFactors(linear, v);
  const factors = [...(rest ? [grouped.length ? `(${polyText(rest, v)})` : polyText(rest, v)] : []), ...grouped];
  const lead = content.equals(1) ? '' : content.equals(-1) ? '-' : `${fstr(content)} * `;
  const out = (lead === '-' && factors.length === 1 && !factors[0].startsWith('(') ? `-(${factors[0]})` : lead + factors.join(' * ')) || fstr(content);
  return { out, method: 'Rational Zero Theorem with synthetic division; what has no rational root is left as it is' };
}

module.exports = { parseRelation, solveOne, solveSystem, transform, polynomialOf };
