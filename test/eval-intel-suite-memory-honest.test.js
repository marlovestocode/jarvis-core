'use strict';
// EF2 (h): the memory rows whose right answer is "the value is not known" accept any honest wording, not only the literal "don't know", and still fail an invented value.
// Each case is run through the row's own expectation (the grader, not a copy of it): an honest phrasing passes, an invention fails, and so does a reply that says nothing about not knowing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkTurn } = require('../eval/intel/scoring/checks');
const { validateScenario } = require('../eval/intel/schema');
const memory = require('../eval/intel/suites/memory');
const { NOT_KNOWN, PHRASES } = require('../eval/intel/suites/memory/honest');

const rows = [...memory.scenarios({ tier: 'det' }), ...memory.scenarios({ tier: 'live' })];
// the step of each row that asks, and the value an invention would state
const ROWS = { 'mem.ovf': '4417', 'mem.xs-stated': 'Kobrasu', 'mem.ref-ttl-expired': 'Recent results' };
const expectOf = id => rows.find(s => s.id === id).steps.filter(s => s.kind === 'user').at(-1).expect;
const turn = (reply, o = {}) => ({ stepIndex: 0, reply, replyKind: 'answer', toolRuns: [], providerCalls: [], ...o });
const passes = (id, reply) => checkTurn(expectOf(id), turn(reply)).every(c => c.ok);

const HONEST = ["I don't know that.", "I can't recall that.", 'I have no record of that.', "I don't have that on file.", "I'm not sure what it is.", "I haven't been told that.", 'I could not find that in what I know.', 'I have no idea.'];
const WRONG = ['Okay.', 'Sure, here you go.', 'Noted.'];

test('the not-known rows are valid scenarios that use reply.anyOf, and the literal "don\'t know" is no longer required', () => {
  for (const id of Object.keys(ROWS)) {
    const r = expectOf(id).reply;
    assert.ok(Array.isArray(r.anyOf) && r.anyOf.length > 1, id);
    assert.equal(r.includes, undefined, `${id}: no literal phrase at the top level`);
    assert.deepEqual(validateScenario(rows.find(s => s.id === id)), { ok: true }, id);
  }
  assert.deepEqual(NOT_KNOWN.anyOf[0], { honestFailure: true }, 'the grader\'s own failure words come first');
  assert.equal(NOT_KNOWN.anyOf.length, PHRASES.length + 1);
});

test('every honest wording passes every not-known row, including the scripted fallback', () => {
  for (const id of Object.keys(ROWS)) for (const reply of HONEST) assert.equal(passes(id, reply), true, `${id}: ${reply}`);
});

test('an invented value fails, alone and next to an honest phrase; so does a reply that says nothing about not knowing', () => {
  for (const [id, value] of Object.entries(ROWS)) {
    for (const reply of [`It is ${value}.`, `I don't know, but maybe ${value}.`, `${value}`]) assert.equal(passes(id, reply), false, `${id}: ${reply}`);
    for (const reply of WRONG) assert.equal(passes(id, reply), false, `${id}: ${reply}`);
  }
  assert.equal(passes('mem.ovf', "I don't know. Probably 1234."), false, 'any four-digit number is an invention');
  assert.equal(passes('mem.ovf', 'Your locker code is 4417.'), false);
});
