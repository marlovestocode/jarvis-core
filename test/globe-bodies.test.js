const test = require('node:test');
const assert = require('node:assert/strict');
const { bodyOf, BODY_IDS } = require('../src/core/globe/bodies');
const { SPACE, SPACE_NAME } = require('../src/core/knowledge/globe');

test('the Sun, the eight planets, the Moon: name and kind only', () => {
  assert.deepEqual(bodyOf('sun'), { name: 'the Sun', kind: 'star' });
  assert.deepEqual(bodyOf('mars'), { name: 'Mars', kind: 'planet' });
  for (const p of ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune']) assert.equal(bodyOf(p).kind, 'planet', p);
  assert.deepEqual(bodyOf('luna'), { name: 'the Moon', kind: 'moon' });
  assert.deepEqual(bodyOf('moon'), { name: 'the Moon', kind: 'moon' });
  for (const b of BODY_IDS.map(bodyOf)) assert.deepEqual(Object.keys(b).sort(), ['kind', 'name'], 'no sizes, distances or positions');
});

test('every destination the globe can fly to has an entry: moons by capitalised id, comets by their SPACE_NAME', () => {
  const skip = new Set(['solar', 'system']);
  for (const target of new Set(Object.values(SPACE))) {
    if (skip.has(target)) continue;
    assert.ok(bodyOf(target), 'in the table: ' + target);
  }
  assert.deepEqual(bodyOf('io'), { name: 'Io', kind: 'moon' });
  assert.deepEqual(bodyOf('titan'), { name: 'Titan', kind: 'moon' });
  for (const c of ['halley', 'encke', 'c67p', 'swifttuttle', 'halebopp']) assert.deepEqual(bodyOf(c), { name: SPACE_NAME[c], kind: 'comet' }, c);
});

test('ids are matched case-insensitively and only against own entries', () => {
  assert.equal(bodyOf('MARS').name, 'Mars');
  for (const id of ['', 'pluto-x', 'constructor', '__proto__', 'toString', 'hasOwnProperty', null, undefined, 5, {}, 'mars ']) assert.equal(bodyOf(id), null, String(id));
});

test('the table hands out copies, so a caller cannot change it', () => {
  const a = bodyOf('mars');
  a.name = 'Hacked';
  assert.equal(bodyOf('mars').name, 'Mars');
});
