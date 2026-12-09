// Asked "how long until 10 PM" at 6:31 PM Central, JARVIS said "1 hour and 29 minutes" (2026-12-08): the model did clock
// math in its head. Clock math is now code: an instant answer for the plain question, and get_time's until/add for the rest.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.TZ = 'America/Chicago';
const { instant } = require('../src/core/brain/instant');
const { timeUntil, timeAfter, timeTool, sayMinutes } = require('../src/core/tools/time');

const at = s => new Date(s);   // local (Chicago) wall clock
const NOW = at('2026-12-08T18:31:20');

test('how long until 10 PM at 6:31 PM is 3 hours and 29 minutes (the reported bug)', () => {
  for (const q of ['how long until 10 PM?', 'How long till 10pm tonight', 'how many hours until 10 pm', 'how much time do I have until 10 PM', 'Jarvis, how long until 10']) {
    const r = instant(q, { now: NOW });
    assert.ok(r, q);
    assert.equal(r.tool, 'clock');
    assert.match(r.reply, /^3 hours and 29 minutes until 10:00 PM today\. It's 6:31 PM now\.$/, q);
  }
});

test('clock math edges: midnight, past times roll to tomorrow, minutes only, DST night', () => {
  assert.equal(timeUntil('midnight', NOW).minutes, 329);
  assert.match(timeUntil('7 am', NOW).text, /^12 hours and 29 minutes until 7:00 AM tomorrow/);
  assert.match(timeUntil('7 pm', NOW).text, /^29 minutes until 7:00 PM today/);
  assert.equal(timeUntil('the game', NOW), null);
  // 2027-03-14 2 AM CST → 3 AM CDT: 1 AM to 4 AM is two real hours
  assert.equal(timeUntil('4 am', at('2027-03-14T01:00:00')).minutes, 120);
  assert.equal(sayMinutes(0), 'less than a minute');
  assert.equal(sayMinutes(60 * 26 + 1), '1 day, 2 hours and 1 minute');
});

test('what time will it be in 90 minutes', () => {
  assert.equal(instant('what time will it be in 90 minutes?', { now: NOW }).reply, 'In 1 hour and 30 minutes it will be 8:01 PM today.');
  assert.equal(timeAfter('2 hours 15 minutes', NOW).text, 'In 2 hours and 15 minutes it will be 8:46 PM today.');
});

test('questions that are not clock math still go to the model or the day counter', () => {
  assert.equal(instant('how long until the game starts', { now: NOW }), null);
  assert.match(instant('how long until christmas', { now: NOW }).reply, /days? until December 25/);
});

test('get_time does the math when the model passes until/add', async () => {
  const out = await timeTool.run({ until: '10 pm', add: '90 minutes' });
  assert.match(out, /\d+ (?:hours?|minutes?)[^\n]* until 10:00 PM/);
  assert.match(out, /In 1 hour and 30 minutes it will be/);
  assert.match(await timeTool.run({ until: 'whenever' }), /Could not read "whenever"/);
  assert.match(await timeTool.run(), /\((?:[A-Z][a-z]+ )+Time\)$/);
});
