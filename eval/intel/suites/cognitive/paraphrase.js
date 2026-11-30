'use strict';
// Plan section 3.4, COG-PARA-k: the same question in three phrasings. paraphraseConsistency counts a group only when all three rows pass (pass^3), so a model
// that gets one wording right by luck does not score. Each row is tagged `para:<group>` and `domain:<d>`; the three rows of a group share one expectation,
// so a wrong answer can only come from the wording. All live: the scripted model has no wording to be consistent about. Every answer was computed with node
// or Date.UTC (see the task report).
const { numeric, first, liveRow } = require('./common');

const GROUPS = [
  // 50 * (1 - 0.20) = 40. Wrong: 60 (a mark-up, 50 * 1.2), 62.5 (50 / 0.8). The discount itself (10) is working, not an exclude
  { group: 'discount', domain: 'arithmetic', verdict: numeric(40, 0.01, [{ end: 60 }, 62.5]), texts: [
    'A $50 shirt is 20 percent off. What is the sale price, in dollars?',
    'What do I pay, in dollars, for a shirt marked $50 when there is a 20 percent reduction?',
    'After taking one fifth off the $50 sticker price of a shirt, how many dollars does it cost?',
  ] },
  // 72 km/h = 72000 m / 3600 s = 20 m/s. Wrong: 259.2 (72 * 3.6, the factor the wrong way), 200 (72000 / 360)
  { group: 'speed', domain: 'units', verdict: numeric(20, 0.01, [259.2, 200]), texts: [
    'Convert 72 km/h to meters per second.',
    'A cyclist rides at 72 kilometers per hour. How many meters does the cyclist cover each second?',
    'What is 72 km/h expressed in m/s?',
  ] },
  // 2024 is a leap year: Feb 20 to Feb 29 = 9 days, then 5 more to Mar 5: 14 (Date.UTC agrees). Wrong: 13 (a 28-day February: the 2023 answer), 15 (both ends counted)
  { group: 'leap', domain: 'dates', verdict: numeric(14, 0.01, [{ end: 13 }, { end: 15 }]), texts: [
    'How many days are there from February 20 to March 5, 2024?',
    'Counting from February 20, 2024, how many days later is March 5, 2024?',
    'February 20, 2024 and March 5, 2024: how many days apart are they?',
  ] },
  // t = sqrt(2 * 20 / 10) = sqrt(4) = 2 s. Wrong: 1.41 (the factor 2 forgotten: sqrt(2)), 4.47 (sqrt(20)); t^2 = 4 is working, not an exclude
  { group: 'fall', domain: 'physics', verdict: numeric(2, 0.01, [
    { rx: '(?<![\\d.])1\\.41', say: 'The answer is 1.414.' }, { rx: '(?<![\\d.])4\\.47', say: 'The answer is 4.472.' },
  ]), texts: [
    'A stone is dropped from a 20 m cliff. With g = 10 m/s^2 and no air resistance, how many seconds until it lands?',
    'How long, in seconds, does an object take to fall 20 meters from rest if g is 10 m/s^2 and air resistance is ignored?',
    'Drop something from 20 m up (g = 10 m/s^2, no drag). After how many seconds does it reach the ground?',
  ] },
  // modus tollens: if it rained the match was cancelled; it was not cancelled, so it did not rain. Wrong: Yes
  { group: 'tollens', domain: 'logic', verdict: first('no', ['yes']), texts: [
    'If it rains, the match is cancelled. The match was not cancelled. Did it rain? Answer with yes or no.',
    'The match is cancelled whenever it rains. Today the match went ahead. Did it rain today? Answer with yes or no.',
    'Rain always means no match. We had the match. Was there rain? Answer with yes or no.',
  ] },
];

function paraphrases() {
  return GROUPS.flatMap(g => g.texts.map((text, i) => liveRow({
    id: `para.${g.group}-${i + 1}`, domain: g.domain, para: g.group, title: `paraphrase ${g.group} ${i + 1} of ${g.texts.length}: ${text}`, text, ...g.verdict,
  })));
}

module.exports = { paraphrases, GROUPS };
