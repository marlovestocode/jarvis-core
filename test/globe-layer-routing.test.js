// Plan 27: voice routing of globe_layer: GLOBE_LAYER (weight 5), with the traps.
const test = require('node:test');
const assert = require('node:assert/strict');
const router = require('../src/core/brain/router');
const { route, GLOBE_LAYER } = router;
const { loadGroups, buildCatalog, selectGroups } = require('../src/core/skills');
const { LAYERS, resolveLayer } = require('../src/core/tools/globe-layer');
const { toolDeps } = require('./helpers/tool-deps');

const cat = buildCatalog(loadGroups(toolDeps()));
const globeGroup = cat.groups.find(g => g.id === 'globe');

const LAYER = ['show the satellite view', 'Show the satellite view.', 'hide the clouds', 'turn on undersea cables', 'turn off the undersea cables', 'show me the data centers', 'hide the dams', 'show satellite imagery',
  'turn on the satellite view', 'switch to the satellite view', 'switch off the clouds', 'display the submarine cables', 'show the internet cables on the map', 'hide the data centres', 'turn the satellite view off',
  'turn off the weather radar', 'show the fire perimeters', 'show the GPS interference', 'hide the storm tracks', 'turn on the cloud layer', 'hide the wind layer', 'show the quakes on the map',
  'turn on the transit layer', 'show the ships layer', 'hide the planes on the globe', 'turn off the news layer', 'turn the wind layer off', 'can you hide the clouds please', 'jarvis show the satellite view',
  'enable the satellite imagery layer', 'disable the data centers', 'get rid of the clouds', 'show the dams on the globe', 'put up the undersea cables', 'show the radar layer', 'hide the labels layer'];
const NOT_LAYER = ['turn on the lights', 'turn off the lights', 'turn on the light', 'turn off the radio', 'turn on the radio', 'show me the news', 'hide the news', 'show me the satellite', 'show me satellites over Texas',
  'turn off the memory', 'show me the weather', 'hide the window', 'show the clouds over Texas', 'how many dams are in Texas', 'are the clouds on', 'is the satellite view on', 'show me the planes', 'show the wind',
  'turn off the wifi', 'turn on the TV', 'hide the taskbar', 'show the desktop', 'turn on the data saver', 'show the cables behind my desk', 'show me the earthquakes', 'turn on bluetooth', 'remove the last mark',
  'clear the map', 'show only military planes', 'play the orbital watch', 'the clouds are on', 'show the satellite view of my house', 'hide the clouds from my photo', 'turn on the satellite radio', 'switch to the next track'];

test('every layer sentence matches GLOBE_LAYER, is a tool turn and loads the globe group', () => {
  for (const q of LAYER) {
    assert.ok(GLOBE_LAYER.test(q), `LAYER: ${q}`);
    for (const selection of [false, true]) {
      assert.equal(route(q, { selection }).tools, true, `route (${selection}): ${q}`);
      assert.ok(selectGroups(q, { selection }, cat).includes('globe'), `group (${selection}): ${q}`);
    }
  }
});

test('the traps do not match GLOBE_LAYER', () => {
  for (const q of NOT_LAYER) assert.ok(!GLOBE_LAYER.test(q), q);
});

test('"turn on the lights" and the other traps do not load the globe group through this regex', () => {
  for (const q of ['turn on the lights', 'turn off the radio', 'show me the news', 'turn off the memory']) {
    assert.ok(!GLOBE_LAYER.test(q), q);
    const picked = selectGroups(q, { selection: false }, cat);
    if (picked.includes('globe')) assert.ok(['GLOBE_Q', 'GLOBE_VIEW', 'RADIO_Q'].some(k => router[k].test(q)), `${q} reaches the globe group some other way`);
  }
});

test('the layer sentences are disjoint from the other globe commands', () => {
  for (const q of LAYER) for (const k of ['GLOBE_ROUTE', 'GLOBE_TOUR', 'GLOBE_DISTANCE', 'GLOBE_PIN', 'GLOBE_CIRCLE', 'GLOBE_OUTLINE', 'GLOBE_CLEAR_MAP', 'GLOBE_FILTER', 'GLOBE_TRACK', 'RADIO_Q', 'LAUNCH_Q']) assert.ok(!router[k].test(q), `${k}: ${q}`);
});

test('the regex is built from the one alias table: every bare name resolves to a layer, and every alias with "layer" after it matches', () => {
  for (const [id, words] of Object.entries(LAYERS)) {
    for (const w of [id, ...words]) {
      assert.equal(resolveLayer(w), id, w);
      const plain = w.replace(/^the /i, '');
      assert.ok(GLOBE_LAYER.test(`hide the ${plain} layer`), `layer: ${w}`);
      assert.ok(GLOBE_LAYER.test(`show the ${plain} on the map`), `on the map: ${w}`);
    }
  }
});

test('the group carries the trigger at weight 5 and names examples for it', () => {
  assert.ok(globeGroup.triggers.some(t => t.re === GLOBE_LAYER && t.w === 5 && t.when === undefined));
  for (const e of ['show the satellite view', 'hide the clouds']) assert.ok(globeGroup.examples.includes(e), e);
});

test('the media fast path leaves the layer sentences alone', () => {
  const { parse } = require('../src/core/media/intent');
  for (const q of LAYER) assert.equal(parse(q), null, q);
});
