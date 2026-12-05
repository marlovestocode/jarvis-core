const test = require('node:test');
const assert = require('node:assert/strict');
const tours = require('../src/core/space/tours');
const { createSpaceTools } = require('../src/core/tools/space');
const { TOUR } = require('../src/core/skills/space');
const { route } = require('../src/core/brain/router');

test('tour stops: named places and surprises', () => {
  assert.equal(tours.pick('the Orion Nebula').view, 'orion');
  assert.deepEqual(tours.pick('Hale-Bopp').params, { comet: 'halebopp' });
  assert.equal(tours.pick('a black hole').id, 'blackhole');
  assert.equal(tours.pick('the planet Zorg'), null);
  const a = tours.pick(undefined, () => 0), b = tours.pick('surprise me', () => 0);
  assert.notEqual(a.id, b.id, 'a surprise never repeats the last stop');
  for (const s of tours.STOPS) assert.ok(/^[a-z]{2,20}$/.test(s.view) && s.facts.length && s.facts.every(f => f.length < 200), s.id);
});

test('sky_tour opens the view on the wallpaper and says so honestly', async () => {
  const sent = [], bus = { emit: (type, ev) => sent.push({ type, ev }) };
  const tool = createSpaceTools({ bus, wallpaperClients: () => 1 }).find(t => t.name === 'sky_tour');
  const text = await tool.run({ destination: 'Orion' });
  assert.deepEqual(sent[0], { type: 'globe', ev: { op: 'skylab', view: 'orion', params: {} } });
  assert.match(text, /Sky Lab is opening/); assert.match(text, /illustration/);
  assert.match(await tool.run({ action: 'close' }), /closed/); assert.equal(sent[1].ev.close, true);
  const off = createSpaceTools({ bus, wallpaperClients: () => 0 }).find(t => t.name === 'sky_tour');
  assert.match(await off.run({}), /did NOT open/);
  assert.match(await tool.run({ destination: 'Zorg' }), /no Sky Lab view/);
});

test('"take me somewhere amazing" reaches the tools', () => {
  for (const t of ['take me somewhere amazing', 'give me a space tour', 'show me a black hole', 'close sky lab']) { assert.ok(TOUR.test(t), t); assert.equal(route(t).tools, true, t); }
  assert.equal(TOUR.test('take me to Kenya'), false);
});
