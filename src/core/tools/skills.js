// Exact skills for the model: math, calculus, statistics, units, constants, dates,
// and a status report of this PC and JARVIS. Small models are bad at arithmetic;
// these tools make the answer exact and fast.
const { evaluate, format } = require('../brain/expr');
const { solve, integrate, differentiate } = require('../brain/numeric');
const { describeData, regression } = require('../brain/stats');
const { convert } = require('../brain/units');
const { lookup } = require('../brain/constants');
const { dateCalc } = require('../brain/dates');
const algebra = require('../brain/algebra');
const mathjs = require('mathjs');

const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = description => ({ type: 'string', description });
const num = description => ({ type: 'number', description });
const f = format;

const calculate = {
  name: 'calculate',
  examples: ['divide multiply add subtract numbers','what is the result of this sum','work out the percentage','square root power exponent'],   // wording the ranker matches requests against (skills/rank.js)
  direct: t => t.split(' (exact)').join('') + '.',   // the result is the reply, no second model call
  hint: 'calculate: every arithmetic step, however small. Never do arithmetic in your head.',
  description: 'Evaluate a math expression exactly. Use it for ANY arithmetic instead of computing in your head. Supports + - * / % ^ !, parentheses, sqrt cbrt abs exp ln log10 log2 log(x, base), sin cos tan asin acos atan atan2 sinh cosh tanh (radians; write "30 deg" for degrees), floor ceil round(x, digits), min max hypot, nCr nPr gcd lcm factorial gamma, constants pi e tau phi. Whole-number math is exact for huge numbers.',
  params: obj({ expression: str('e.g. "23.7^3.2", "2^100", "sqrt(2*6.674e-11*5.972e24/6.371e6)"') }, ['expression']),
  async run({ expression }) {
    const r = evaluate(expression);
    return r.exact !== undefined ? `${expression} = ${r.exact} (exact)` : `${expression} = ${r.text}`;
  },
};

// Algebra: exact answers with the method, the key steps and a check by substitution (brain/algebra.js), so the model can explain
// the answer without doing any of it in its head. Steps are capped: a long list costs context and the model only needs the key ones.
const MAX_STEPS = 6;
const tick = cs => (cs.every(c => c.ok) ? '' : ' CHECK FAILED: do not trust this answer.');
const checkText = cs => cs.length ? ` Check by substitution: ${cs.map(c => `${c.text} ${c.ok ? '✓' : '✗'}`).join('; ')}.${tick(cs)}` : '';
const stepText = (methods, steps) => `${methods?.length ? ` Method: ${methods.join('; ')}.` : ''}${steps?.length ? ` Steps: ${steps.slice(0, MAX_STEPS).join('; ')}${steps.length > MAX_STEPS ? '; ...' : ''}.` : ''}`;
const rootText = (v, r) => `${v} ${r.exact ? '=' : '≈'} ${r.text}${r.mult > 1 ? ` (repeated, multiplicity ${r.mult})` : ''}`;

function describeSolve(src, r) {
  const v = r.variable;
  const notes = r.notes?.length ? ` Note: ${r.notes.join('; ')}.` : '';
  let answer;
  if (r.kind === 'all') answer = r.solution ? `true for every real ${v}: ${v} in (-∞, ∞)` : `every ${v} is a solution (infinitely many)`;
  else if (r.kind === 'none') answer = r.solution ? `true for no real ${v} (no solution)` : 'no solution';
  else if (r.kind === 'interval') answer = `${v} in ${r.solution}${r.exact ? ' (exact)' : ''}`;
  else {
    const real = r.real.map(x => rootText(v, x)), cx = r.complex.map(x => rootText(v, x));
    answer = !real.length ? `No real roots. Complex roots: ${cx.join(', ')}`
      : `${real.join(' or ')}${r.exact ? ' (exact)' : ''}${cx.length ? `; complex roots: ${cx.join(', ')}` : ''}`;
  }
  return `${src}: ${answer}.${notes}${stepText(r.methods, r.steps)}${checkText(r.checks || [])}`;
}

const solveTool = {
  name: 'solve_equation',
  examples: ['solve this equation for x', 'find the roots of the quadratic', 'solve the inequality', 'what values of x make this true'],
  hint: 'solve_equation: any equation or inequality in one variable; exact roots, steps and a check. Never solve or explain algebra in your head: use its steps.',
  description: 'Solve one equation or inequality in one variable, e.g. "2x^2 - 5x - 3 = 0", "x^3 = 8", "x^2 - 4 >= 0", "cos(t) = t". Polynomials of any degree get exact roots (fractions, square roots, complex), the method, the key steps and a check by substitution. Other equations are solved numerically between from and to (default -100..100).',
  params: obj({ equation: str('one equation or inequality, e.g. "2x^2 - 5x - 3 = 0" or "x^2 < 9"'), variable: str('variable name, default x'), from: num('numeric search start (non-polynomial only)'), to: num('numeric search end (non-polynomial only)') }, ['equation']),
  async run(a) {
    const r = algebra.solveOne(a.equation, { variable: a.variable });
    if (r.kind !== 'not_polynomial') return describeSolve(a.equation, r);
    if (r.relation.op && r.relation.op !== '=') throw new Error('Only polynomial inequalities are supported');
    // not a polynomial: real roots by scanning and bisection (brain/numeric.js), each checked in the original equation
    const n = solve(a.equation, { ...a, variable: r.variable });
    if (!n.roots.length) return `No real roots of ${a.equation} for ${n.variable} in [${n.range.join(', ')}] (numeric search; not a polynomial).`;
    const diff = `(${r.relation.lhs}) - (${r.relation.rhs})`;
    const checks = n.roots.map(x => {
      let size;
      try { size = Math.abs(Number(mathjs.evaluate(diff, { [n.variable]: x }))); } catch { size = NaN; }
      return { ok: size <= 1e-7 * (1 + Math.abs(x)), text: `${n.variable} = ${f(x)}: left - right = ${size === 0 ? '0' : Number.isFinite(size) ? size.toExponential(1) : 'could not evaluate'}` };
    });
    return `${a.equation}: ${n.roots.map(x => `${n.variable} ≈ ${f(x)}`).join(', ')}. Method: numeric (scan for sign changes, then bisection) in [${n.range.join(', ')}]; not a polynomial, so the values are approximate and roots outside the range are not searched.${checkText(checks)}`;
  },
};

const systemTool = {
  name: 'solve_system',
  examples: ['solve the system of equations', 'two equations two unknowns', 'find x and y'],
  hint: 'solve_system: linear systems (x, y, z...) exactly, with no-solution and infinitely-many cases.',
  description: 'Solve a system of linear equations exactly by Gauss-Jordan elimination, e.g. ["x + y = 3", "x - y = 1"]. Says when there is no solution or infinitely many (in terms of a parameter t), shows the row steps and checks the answer in every equation.',
  params: obj({ equations: { description: 'the equations, one string each', type: 'array', items: { type: 'string' } }, variables: { description: 'optional: the unknowns in order, e.g. ["x", "y"]', type: 'array', items: { type: 'string' } } }, ['equations']),
  async run({ equations, variables }) {
    const r = algebra.solveSystem(equations, { variables });
    const answer = r.kind === 'none' ? 'no solution (the equations contradict each other)'
      : r.kind === 'infinite' ? `infinitely many solutions: ${r.solution.map(s => `${s.variable} = ${s.value}`).join(', ')} for any ${r.free.join(', ')}`
      : `${r.solution.map(s => `${s.variable} = ${s.value}`).join(', ')} (exact)`;
    return `${equations.join('; ')}: ${answer}.${stepText(r.methods, r.steps)}${checkText(r.checks)}`;
  },
};

const simplifyTool = {
  name: 'simplify_expression',
  examples: ['simplify this expression', 'expand the brackets', 'factor this polynomial', 'multiply out'],
  hint: 'simplify_expression: simplify, expand or factor an expression (no "=").',
  description: 'Simplify, expand (multiply out) or factor an algebraic expression with no "=", e.g. "(x+1)^2" expand, "2x^2 - 5x - 3" factor. Factoring works on one-variable polynomials over the rationals. Checks the result equals the input.',
  params: obj({ expression: str('e.g. "(x + 2)(x - 3)"'), action: { description: 'what to do', type: 'string', enum: ['simplify', 'expand', 'factor'] } }, ['expression', 'action']),
  async run({ expression, action }) {
    const r = algebra.transform(expression, action);
    return `${action} ${expression}: ${r.result}.${stepText(r.methods)}${checkText(r.checks)}`;
  },
};

const integrateTool = {
  name: 'integrate',
  hint: 'integrate / differentiate: calculus with numbers.',
  description: 'Definite integral of an expression. Bounds may be numbers, expressions like "pi", or "inf"/"-inf".',
  params: obj({ expression: str('integrand, e.g. "x^2 * e^(-x)"'), variable: str('default x'), from: str('lower bound'), to: str('upper bound') }, ['expression', 'from', 'to']),
  async run(a) {
    const r = integrate(a.expression, a);
    return `integral of ${a.expression} d${r.variable} from ${a.from} to ${a.to} = ${f(r.value)}`;
  },
};

const diffTool = {
  name: 'differentiate',
  description: 'Numerical derivative (order 1 or 2) of an expression at a point.',
  params: obj({ expression: str('e.g. "x^3*sin(x)"'), variable: str('default x'), at: num('point'), order: { description: '1 for the first derivative (default), 2 for the second', type: 'integer', enum: [1, 2] } }, ['expression', 'at']),
  async run(a) {
    const r = differentiate(a.expression, { ...a, order: a.order || 1 });
    return `d${r.order === 2 ? '²' : ''}/d${r.variable}${r.order === 2 ? '²' : ''} of ${a.expression} at ${r.variable} = ${a.at} is ${f(r.value)}`;
  },
};

const statsTool = {
  name: 'statistics',
  hint: 'statistics: mean, stdev, median, regression of data.',
  description: 'Statistics of a list of numbers: count, sum, mean, median, mode, min, max, quartiles, sample and population variance/stdev. Give y too for a least-squares line (slope, intercept, r²).',
  params: obj({ values: { description: 'the numbers to describe', type: 'array', items: { type: 'number' } }, y: { description: 'optional second list, same length as values, for a least-squares line of y on values', type: 'array', items: { type: 'number' } } }, ['values']),
  async run({ values, y }) {
    if (y) {
      const r = regression(values, y);
      return `line y = ${f(r.slope)}x + ${f(r.intercept)}; slope ${f(r.slope)}, intercept ${f(r.intercept)}, r ${f(r.r)}, r² ${f(r.r2)}`;
    }
    const d = describeData(values);
    return [`count ${d.count}`, `sum ${f(d.sum)}`, `mean ${f(d.mean)}`, `median ${f(d.median)}`, d.mode.length ? `mode ${d.mode.map(f).join(', ')}` : 'no mode',
      `min ${f(d.min)}`, `max ${f(d.max)}`, `Q1 ${f(d.q1)}`, `Q3 ${f(d.q3)}`, `sample stdev ${f(d.stdevSample)}`, `sample variance ${f(d.varianceSample)}`,
      `population stdev ${f(d.stdevPopulation)}`, `population variance ${f(d.variancePopulation)}`].join('; ');
  },
};

const unitsTool = {
  name: 'convert_units',
  direct: t => t + '.',
  hint: 'convert_units: any unit conversion.',
  description: 'Convert a value between units of the same kind (length, mass, time, temperature, speed, area, volume, energy, power, pressure, force, frequency, data, angle, and compound units like "m/s^2", "kWh", "mi/h"). Temperatures: degC, degF, K.',
  params: obj({ value: num('amount'), from: str('unit, e.g. "mph"'), to: str('unit, e.g. "m/s"') }, ['value', 'from', 'to']),
  async run({ value, from, to }) {
    const r = convert(value, from, to);
    return `${value} ${r.from} = ${f(r.value)} ${r.to}`;
  },
};

const constTool = {
  name: 'physics_constant',
  hint: 'physics_constant: exact constants (c, h, G, k_B, masses...).',
  description: 'Exact CODATA value of a physical constant by name or symbol (c, h, hbar, e, k_B, N_A, R, G, g, epsilon_0, mu_0, m_e, m_p, alpha, sigma, Earth mass, Sun mass, au, ...).',
  params: obj({ name: str('e.g. "Planck", "G", "electron mass"') }, ['name']),
  async run({ name }) {
    const c = lookup(name);
    if (!c) throw new Error(`No constant called "${name}"`);
    return `${c.name} (${c.symbols[0]}) = ${f(c.value)}${c.unit ? ' ' + c.unit : ''}${c.uncertainty ? ` ± ${f(c.uncertainty)}` : ' (exact)'}`;
  },
};

const dateTool = {
  name: 'date_calc',
  hint: 'date_calc: days between dates, adding days/months.',
  description: 'Calendar math: days between two dates, a date plus/minus "N days|weeks|months|years", and weekdays. Dates as YYYY-MM-DD (or "today").',
  params: obj({ from: str('start date'), to: str('end date'), add: str('e.g. "90 days", "-2 weeks"') }),
  async run(a) {
    const r = dateCalc(a);
    const parts = [`${r.from} is a ${r.weekday}`];
    if (r.days !== undefined) parts.push(`${r.days} days (${r.weeks} weeks) from ${r.from} to ${r.to} (a ${r.toWeekday})`);
    if (r.date) parts.push(`${r.from} + ${a.add} = ${r.date} (a ${r.dateWeekday})`);
    return parts.join('; ');
  },
};

function skillTools() {
  return [calculate, solveTool, systemTool, simplifyTool, integrateTool, diffTool, statsTool, unitsTool, constTool, dateTool];
}

// jarvis_status: this PC's hardware and the state of JARVIS parts. getStatus() is
// supplied by the app (hardware, model, sysmon, wallpaper link, voice, hotkeys).
function createStatusTool({ getStatus }) {
  return {
    name: 'jarvis_status',
    volatile: true,
    hint: 'jarvis_status: the PC\'s hardware (CPU, GPU, total RAM) and JARVIS parts. It has NO live usage: never answer a usage question from it.',
    description: "Facts about this PC and JARVIS itself: CPU, RAM, GPU and VRAM, Windows version, the AI model in use, and whether sysmon, the wallpaper, voice and hotkeys are working. Use it for any question about the user's computer or JARVIS.",
    params: obj({}),
    async run() {
      const s = await getStatus();
      const label = { cpu: 'CPU', ramGB: 'RAM', gpu: 'GPU', os: 'OS', model: 'AI model', sysmon: 'sysmon', youtubeMusic: 'YouTube Music', wallpaper: 'wallpaper', voice: 'voice', hotkeys: 'hotkeys', uptime: 'uptime' };
      return Object.entries(s).filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${label[k] || k}: ${k === 'ramGB' ? v + ' GB' : v}`).join('; ') || 'No status available';
    },
  };
}

module.exports = { skillTools, createStatusTool };
