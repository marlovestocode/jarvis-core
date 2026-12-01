const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanText, titleCase, whyOf, staleClause, missingLine } = require('../src/core/globe/feed-words');

test('whyOf: every client reason maps to its class', () => {
  const cases = [[{ reason: 'online lookups are off' }, 'off'], [{ reason: 'not running' }, 'not-running'], [{ reason: 'not ours' }, 'not-running'], [{ reason: 'unknown bridge' }, 'not-running'],
    [{ reason: 'timed out' }, 'warming'], [{ reason: 'HTTP 502', status: 502 }, 'warming'], [{ reason: 'HTTP 503', status: 503 }, 'warming'],
    [{ reason: 'too large' }, 'bad'], [{ reason: 'not JSON' }, 'bad'], [{ reason: 'HTTP 500', status: 500 }, 'bad'], [{ reason: 'failed' }, 'bad'], [null, 'bad'], [undefined, 'bad']];
  for (const [res, why] of cases) assert.equal(whyOf(res), why, JSON.stringify(res));
});

test('staleClause: the age in words, or "may be out of date" when it is not known; never "could not refresh"', () => {
  assert.equal(staleClause(7 * 60000), ' (this is from 7 min ago)');
  assert.equal(staleClause(7 * 3600000), ' (this is from 7 h ago)');
  for (const x of [null, undefined, -5, NaN, 'x']) assert.equal(staleClause(x), ' (this may be out of date)');
});

test('cleanText strips control characters, quotes and backticks and cuts to the length; titleCase only touches all-caps', () => {
  assert.equal(cleanText('a"b`c\n\td  e'), 'abc d e');
  assert.equal(cleanText('x'.repeat(200)).length, 80);
  assert.equal(cleanText('abcdef', 3), 'abc');
  assert.equal(cleanText(null), '');
  assert.equal(titleCase('AMERICAN AIRLINES INC'), 'American Airlines Inc');
  assert.equal(titleCase('SOUTHERN OCEAN'), 'Southern Ocean');
  assert.equal(titleCase('Boeing 737-800'), 'Boeing 737-800');
});

test('missingLine: starts with "Could not" and uses the spec wording', () => {
  assert.equal(missingLine({ kind: 'ship', why: 'gone' }), 'Could not find that ship in the feed any more: it may have landed or left coverage.');
  assert.equal(missingLine({ kind: 'flight', why: 'off' }), 'Could not check: online lookups are off.');
  assert.equal(missingLine(null), 'Could not look that up.');
});
