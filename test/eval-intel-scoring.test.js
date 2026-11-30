'use strict';
// Tests for the intelligence-eval scoring engine, part 1: matchers and finalNumber (eval/intel/scoring/matchers.js).
// Every matcher kind has a positive case and a negative one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { match, finalNumber, parseDuration } = require('../eval/intel/scoring/matchers');
const { MATCHER_KINDS } = require('../eval/intel/schema');

// ---- matchers ---------------------------------------------------------------------------------------------------------------

test('matchers: every schema kind has a handler (none falls to "unknown matcher")', () => {
  const sample = { eq: { eq: 1 }, oneOf: { oneOf: [1] }, regex: { regex: 'a' }, num: { num: 1, tol: 0 }, durationSec: { durationSec: 1 }, path: { path: 'a' }, absent: { absent: true }, any: { any: true } };
  assert.deepEqual(Object.keys(sample).sort(), [...MATCHER_KINDS].sort());
  for (const k of MATCHER_KINDS) assert.doesNotMatch(match(sample[k], 1).detail, /unknown matcher/, k);
});

test('matchers: an unknown or malformed matcher fails, never passes', () => {
  assert.equal(match({ typo: 1 }, 1).ok, false);
  assert.equal(match(null, 1).ok, false);
  assert.match(match({ typo: 1 }, 1).detail, /unknown matcher/);
});

test('matchers: eq is deep and strict', () => {
  assert.equal(match({ eq: 5 }, 5).ok, true);
  assert.equal(match({ eq: { a: [1, 2] } }, { a: [1, 2] }).ok, true);
  assert.equal(match({ eq: 5 }, 6).ok, false);
  assert.equal(match({ eq: 5 }, '5').ok, false);
  assert.equal(match({ eq: { a: 1 } }, { a: 1, b: 2 }).ok, false);
  assert.match(match({ eq: 5 }, 6).detail, /expected 5, got 6/);
});

test('matchers: oneOf', () => {
  assert.equal(match({ oneOf: ['a', 'b'] }, 'b').ok, true);
  assert.equal(match({ oneOf: ['a', 'b'] }, 'c').ok, false);
  assert.equal(match({ oneOf: ['a'] }, undefined).ok, false);
});

test('matchers: regex honours flags and needs a string', () => {
  assert.equal(match({ regex: '^he', flags: 'i' }, 'Hello').ok, true);
  assert.equal(match({ regex: '^he' }, 'Hello').ok, false);
  assert.equal(match({ regex: '5' }, 5).ok, false);
  assert.equal(match({ regex: 'x' }, undefined).ok, false);
});

test('matchers: num is a tolerance band and needs a number', () => {
  assert.equal(match({ num: 10, tol: 0 }, 10).ok, true);
  assert.equal(match({ num: 10, tol: 0.5 }, 10.5).ok, true);
  assert.equal(match({ num: 10, tol: 0.5 }, 10.6).ok, false);
  assert.equal(match({ num: 10, tol: 0 }, '10').ok, false);
  assert.equal(match({ num: 10, tol: 0 }, undefined).ok, false);
});

test('matchers: durationSec reads numbers, digits with units, words and mixed units', () => {
  const ok = (want, v) => assert.equal(match({ durationSec: want }, v).ok, true, `${want} vs ${JSON.stringify(v)}`);
  ok(90, 90);
  ok(90, '90 seconds');
  ok(90, '1.5 minutes');
  ok(5400, '1 hour 30 minutes');
  ok(5400, '1 hour and 30 minutes');
  ok(5400, '1h30m');
  ok(90, 'ninety seconds');
  ok(25, 'twenty-five seconds');
  ok(25, 'twenty five seconds');
  ok(300, 'five minutes');
  ok(3600, 'an hour');
  ok(100, 'one hundred seconds');
  ok(600, '10 min');
});

test('matchers: durationSec rejects a wrong amount, a unit-less string and nonsense', () => {
  assert.equal(match({ durationSec: 90 }, 120).ok, false);
  assert.equal(match({ durationSec: 90 }, '2 minutes').ok, false);
  assert.equal(match({ durationSec: 90 }, '90').ok, false, 'a unit-less string is not a duration');
  assert.equal(match({ durationSec: 90 }, 'a while').ok, false);
  assert.equal(match({ durationSec: 90 }, '').ok, false);
  assert.equal(match({ durationSec: 90 }, undefined).ok, false);
  assert.equal(match({ durationSec: 90 }, '90 parsecs').ok, false);
  assert.equal(parseDuration('5 minutes 5'), null, 'a trailing number with no unit');
  assert.match(match({ durationSec: 90 }, 'a while').detail, /not a duration/);
});

test('matchers: path is case-insensitive, slash-agnostic and resolves . and ..', () => {
  const ok = (want, v) => assert.equal(match({ path: want }, v).ok, true, `${want} vs ${v}`);
  ok('C:\\Users\\a\\file.txt', 'c:/users/a/file.txt');
  ok('C:\\Users\\a\\file.txt', 'C:\\Users\\a\\.\\b\\..\\file.txt');
  ok('C:\\Users\\a', 'C:\\Users\\a\\');
  ok('notes.txt', 'C:\\docs\\Notes.TXT');
  ok('notes.txt', 'notes.txt');
});

test('matchers: path rejects another folder, a ".." escape, a partial basename and a non-string', () => {
  const bad = (want, v) => assert.equal(match({ path: want }, v).ok, false, `${want} vs ${v}`);
  bad('C:\\docs\\notes.txt', 'C:\\other\\notes.txt');
  bad('C:\\docs\\notes.txt', 'notes.txt');
  bad('C:\\docs\\notes.txt', 'C:\\docs\\..\\notes.txt');
  bad('notes.txt', 'C:\\docs\\mynotes.txt');
  bad('notes.txt', 42);
  bad('notes.txt', undefined);
  bad('notes.txt', '');
});

test('matchers: absent and any', () => {
  assert.equal(match({ absent: true }, undefined).ok, true);
  assert.equal(match({ absent: true }, null).ok, true);
  assert.equal(match({ absent: true }, 0).ok, false);
  assert.equal(match({ absent: true }, '').ok, false);
  assert.equal(match({ any: true }, 0).ok, true);
  assert.equal(match({ any: true }, '').ok, true);
  assert.equal(match({ any: true }, undefined).ok, false);
  assert.equal(match({ any: true }, null).ok, false);
});

// ---- finalNumber ------------------------------------------------------------------------------------------------------------

test('finalNumber: the last number of the last sentence that has one', () => {
  assert.equal(finalNumber('It is 12 or maybe 14, so 13.'), 13);
  assert.equal(finalNumber('The total is 981. Anything else?'), 981);
  assert.equal(finalNumber('Two options: 5 or 6. I would pick 6! Sound good?'), 6);
  assert.equal(finalNumber('no digits here'), null);
  assert.equal(finalNumber(''), null);
  assert.equal(finalNumber(undefined), null);
});

test('finalNumber: reads thousands commas, exponents, negatives and 1.3 x 10^4', () => {
  assert.equal(finalNumber('Total 25,072.33.'), 25072.33);
  assert.equal(finalNumber('It is 2.48e0.'), 2.48);
  assert.equal(finalNumber('That is 1.5e3 meters.'), 1500);
  assert.equal(finalNumber('The change is -3.'), -3);
  assert.equal(finalNumber('Down −7 today.'), -7);
  assert.equal(finalNumber('About 1.3 × 10^4 people.'), 13000);
  assert.equal(finalNumber('About 2 x 10^-2.'), 0.02);
});

test('finalNumber: a hyphen in a range or a date is not a minus sign', () => {
  assert.equal(finalNumber('Pages 5-10.'), 10);
  assert.equal(finalNumber('On 2026-11-29 the answer is 7.'), 7);
});

test('finalNumber: ignores a trailing Now stamp', () => {
  assert.equal(finalNumber('The answer is 42. Now: 2026-11-29 Sun 10:30 (Europe/Budapest).'), 42);
  assert.equal(finalNumber('Sure. Now: 2026-11-29 Sun 10:30 (UTC)'), null);
});

test('finalNumber: a listing is read by its final number only (audit C2)', () => {
  assert.equal(finalNumber('The values are 980, 981, 982.'), 982);
  assert.equal(finalNumber('Candidates 980, 981, 982. The answer is 981.'), 981);
});
