const test = require('node:test');
const assert = require('node:assert');
const { instant } = require('../src/core/brain/instant');

const now = new Date(2026, 11, 7, 15, 5); // fixed: 2026-12-07
const reply = q => (instant(q, { now, locale: 'en-US' }) || {}).reply || '';

test('days between: dates without a year land in the same year, second on or after first', () => {
  assert.match(reply('how many days between march 1 and march 15'), /14 days/);
  assert.match(reply('how many days between december 25 and january 1'), /7 days/);
  assert.match(reply('how many days between jan 1 and march 1'), /59 days/);
  assert.match(reply('how many days between march 15 and march 1'), /351 days/);
});

test('days between: a named year is used as given', () => {
  assert.match(reply('days between march 1 2025 and march 1 2026'), /365 days/);
});

test('lower-case data abbreviations are bytes, capital-M forms stay bits', () => {
  assert.match(reply('1 mb to bytes'), /1,?000,?000 bytes/);
  assert.match(reply('2 mb to kb'), /2,?000 kb/);
  assert.match(reply('how many bytes in a kb'), /1,?000/);
  assert.match(reply('1 Mb to bits'), /1,?000,?000 bits/);
});
