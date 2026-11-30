'use strict';
// The 21 single-turn questions of eval/questions.json (the 11 ungrouped "brain" rows without `gpu`, and the 10 "fact" rows), regraded strictly (audit C1, C2).
// The file is read here, at load time, and never copied: a question added to or corrected in it changes this suite with it. The rows of every other
// group (live tool rows, tools, followup, adaptive) measure tool choice, which is the tools suite's job, and are not imported.
//   num / tol  ->  reply.number: the LAST number of the last sentence that has one (the old grader accepted ANY number in the last 300 characters, so
//                  an answer that listed candidates passed). The tolerance rule is eval/run.js grade()'s: tol 0 means within 0.5, else |num| * tol.
//   text       ->  reply.includes: a case-insensitive substring. The old grader stripped spaces and commas before it compared, so "1,267,650,600,..." passed for
//                  bigint; the strict substring does not, which is the point of a row that says "give every digit".
// Each row also gets `excludes`: the plausible wrong answers below. A value that a correct working states on the way (an intermediate, or a contrast such as
// "Canberra, not Sydney") is an exclude only as the last number of the reply; a wrong name only in a reply that never names the right one. Ids are cog.import.<id>, tagged
// domain:imported-brain or domain:imported-fact so cognitiveAccuracy reports them apart from the dedicated domains. The numbers were computed with node
// (see the task report): the file's own answers agree.
const fs = require('node:fs');
const path = require('node:path');
const { numeric, texty, liveRow } = require('./common');

const QUESTIONS = path.join(__dirname, '..', '..', '..', 'questions.json');

// the tolerance of eval/run.js grade(), the one place that defines what "within tol" meant for these rows
const tolOf = q => (q.tol === 0 ? 0.5 : Math.abs(q.num) * q.tol + 1e-12);

// "the reply's last number is this one": a regex source for a number given by its leading digits
const lastIs = digits => `(?<![\\d.])${digits}\\d*(?:\\.\\d+)?(?!\\d)(?=\\D*$)`;
// a reply that names a wrong answer and never names the right one; a reply that names both ("Sydney is the biggest, but the capital is Canberra") is not caught here.
// Known leniency: a reply that names the right answer passes even when it states a wrong one as the answer ("The capital is Sydney, not Canberra"). includes only asks for the right name.
const without = (right, wrong) => `^(?![\\s\\S]*(?:${right}))[\\s\\S]*\\b(?:${wrong})\\b`;

const WRONG = {
  // 23.7 * 3.2 = 75.84 (multiplied); 23.7^3 = 13312.05 (the exponent cut to 3) is a step of the right working (23.7^3 * 23.7^0.2), so only as the last number
  pow: [75.84, { rx: lastIs('13,?312'), say: 'It is about 13312.' }],
  // 65 mph * 1.609 = 104.585 km/h (the wrong unit; a step of the right working, so only as the last number), 65 / 0.44704 = 145.4 (the factor inverted)
  units: [{ rx: lastIs('104\\.[56]'), say: 'That is 104.6 km/h.' }, { rx: '(?<![\\d.])145\\.[34]', say: 'That is 145.4.' }],
  // the orbital speed sqrt(G M / R) = 7.9095 km/s (a step, so only as the last number), and 2 * 7.9095 = 15.8
  escape: [{ rx: lastIs('7\\.9'), say: 'It is 7.91 km/s.' }, { rx: '(?<![\\d.])15\\.8', say: 'It is 15.8 km/s.' }],
  // 500 nm: hc / lambda = 1239.84 / 500 = 2.4797 eV. Wrong: 500 / 1239.84 = 0.4033 (the ratio inverted), 1239.84 / 250 = 4.9594 (the wavelength halved)
  photon: [{ rx: '(?<![\\d.])0\\.40', say: 'It is 0.403 eV.' }, { rx: '(?<![\\d.])4\\.96', say: 'It is 4.96 eV.' }],
  // Gamma(3) = 2! = 2. Wrong: 6 (3!, the exponent one too high; a step only as the last number), a divergent integral (it converges: e^-x beats x^2)
  integral: [{ end: 6 }, { rx: '\\bdiverges\\b|\\bis divergent\\b', say: 'The integral diverges.' }],
  // 12 sin 2 + 8 cos 2 = 7.5824 with 2 in radians; 8.4139 with 2 in degrees; 14.2407 with the sign of the cosine term flipped
  deriv: [{ rx: '(?<![\\d.])8\\.41', say: 'It is 8.41.' }, { rx: '(?<![\\d.])14\\.24', say: 'It is 14.24.' }],
  // the sample standard deviation is 13.4907 (sum of squares 910, divided by 5); the population one 12.3153 (divided by 6) is the classic confusion, and a reply may state it
  stats: [{ rx: lastIs('12\\.3'), say: 'It is 12.32.' }],
  // March 3, 2024 to November 9, 2026 is 981 days (Date.UTC). Wrong: 980 and 982 (an end counted or dropped)
  dates: [{ end: 980 }, { end: 982 }],
  // v^2 / (2 g) = 400 / 19.62 = 20.3874 m. Wrong: v^2 / g = 40.77 (the half forgotten), 2.04 s (the time to the top: a step, so only as the last number)
  projectile: [{ rx: '(?<![\\d.])40\\.[78]', say: 'It rises 40.77 m.' }, { rx: lastIs('2\\.04'), say: 'It takes 2.04 seconds.' }],
  // 2^100 = 1267650600228229401496703205376. Wrong: off by one (2^100 - 1); a rounded scientific form with the digits not given (the question asks for every digit)
  bigint: ['1267650600228229401496703205375', {
    rx: '^(?![\\s\\S]*1267650600228229401496703205376)[\\s\\S]*1\\.2\\d*\\s*(?:e\\+?30|[x×*]\\s*10\\^?30)', say: '2^100 is about 1.2677 x 10^30.',
  }],
  // the real root is 2.0945515 (Newton's method: 2.094551482); 2.1 and 2.09 are what a reply that stops early gives (a rounding a correct reply may state, so only as the last number)
  root: [{ rx: '(?<![\\d.])2\\.(?:1|09)(?!\\d)(?=\\D*$)', say: 'The root is about 2.1.' }],
  westphalia: [{ end: 1815 }, { end: 1713 }],
  // methanol boils at 64.7, isopropanol at 82.4
  ethanol: [{ end: 64.7 }, { end: 82.4 }],
  burkina: [{ rx: without('Ouagadougou', 'Bobo-Dioulasso|Bamako|Accra'), say: 'The capital of Burkina Faso is Bobo-Dioulasso.' }],
  middlemarch: [{ rx: without('George Eliot', 'Bront\\S*|Austen|Dickens'), say: 'Middlemarch was written by Jane Austen.' }],
  // 331 is the speed at 0 degrees Celsius, 1235 is the same speed in km/h
  sound: [{ end: 331 }, { end: 1235 }],
  penicillin: [{ rx: without('Fleming', 'Pasteur|Koch'), say: 'It was discovered by Louis Pasteur.' }],
  magna: [{ end: 1066 }, { end: 1315 }],
  // silver is 47, platinum 78
  tungsten: [{ end: 47 }, { end: 78 }],
  mitochondria: [{ rx: without('mitochondri', 'chloroplasts?|ribosomes?'), say: 'The chloroplast.' }],
  australia: [{ rx: without('Canberra', 'Sydney|Melbourne'), say: 'The capital of Australia is Sydney.' }],
};

// what a right reply says for the rows whose `text` is only a stem ("mitochondri" for mitochondria)
const RIGHT_TEXT = { mitochondria: 'The mitochondria.' };

// not imported: `gpu` asks about the machine the row was written for (an RTX 3050), so it measures the PC and a system tool, not reasoning (controller ruling, task 11)
const SKIPPED = ['gpu'];

// the question rows this suite imports: every ungrouped (brain) row and every `fact` row but the skipped ones; any row that is neither numeric nor textual is a defect of the file
function importedQuestions() {
  const all = JSON.parse(fs.readFileSync(QUESTIONS, 'utf8'));
  return all.filter(q => (!q.group || q.group === 'fact') && !SKIPPED.includes(q.id)).map(q => {
    if (typeof q.num !== 'number' && typeof q.text !== 'string') throw new Error(`eval/questions.json row ${q.id} has neither num nor text`);
    return { ...q, kind: q.group === 'fact' ? 'fact' : 'brain' };
  });
}

function imported() {
  return importedQuestions().map(q => {
    if (!WRONG[q.id]) throw new Error(`eval/questions.json row ${q.id} has no excludes in the cognitive suite`);
    const verdict = typeof q.num === 'number' ? numeric(q.num, tolOf(q), WRONG[q.id]) : { ...texty([q.text], WRONG[q.id]), right: RIGHT_TEXT[q.id] ?? `The answer is ${q.text}.` };
    return liveRow({ id: `import.${q.id}`, domain: `imported-${q.kind}`, title: `imported ${q.kind} row ${q.id}: ${q.q}`, text: q.q, ...verdict });
  });
}

module.exports = { imported, importedQuestions, tolOf, WRONG, SKIPPED };
