// Plan 27: globe_layer (src/core/tools/globe-layer.js): voice control of every globe layer, and the claim guard.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLayerTools, resolveLayer, LAYERS } = require('../src/core/tools/globe-layer');
const { createGlobeTools } = require('../src/core/tools/globe');
const { LAYER_IDS } = require('../src/core/globe/view-state');
const { REMOTE_TOOL_NAMES } = require('../src/core/tools/registry');
const { checkArgs } = require('../src/core/tools/args');
const { createBus } = require('../src/core/bus');

// a page that answers a layer op the way the wallpaper does: it posts a newer state with the layer on or off (o.page false: it never answers; 'stale': it answers with the old layers)
function setup(o = {}) {
  const bus = createBus(), events = [];
  const st = { at: 1000, layers: [...(o.layers || ['flights', 'ships'])] };
  const viewState = { current: () => (o.noState ? null : { at: st.at, mode: 'explore', center: { lat: 1, lon: 2 }, spanDeg: 10, layers: [...st.layers], selection: null }) };
  bus.on('globe', ({ t, type, ...e }) => {
    events.push(e);
    if (o.page === false) return;
    st.at += 10;
    if (o.page === 'stale') return;
    if (e.op === 'layer') st.layers = e.on ? [...new Set([...st.layers, e.id])] : st.layers.filter(l => l !== e.id);
  });
  const tools = createLayerTools({ bus, wallpaperClients: () => (o.clients === undefined ? 1 : o.clients), viewState, sleep: async () => {} });
  return { tool: tools[0], events, st, run: (a, c) => tools[0].run(a, c) };
}

test('one trusted read tool: flat schema with the 36 ids as the enum, both keys required, examples, a one-line hint, not remote', () => {
  const { tool } = setup();
  assert.equal(tool.name, 'globe_layer');
  assert.equal(tool.effect, 'read'); assert.equal(tool.volatile, true); assert.equal(tool.untrusted, false);
  assert.deepEqual(tool.params.properties.layer.enum, [...LAYER_IDS]);
  assert.equal(tool.params.properties.on.type, 'boolean');
  assert.deepEqual(tool.params.required, ['layer', 'on']);
  assert.equal(tool.params.additionalProperties, false);
  assert.ok(tool.examples.length >= 5 && tool.examples.length <= 6);
  assert.ok(tool.hint.startsWith('globe_layer: ') && !tool.hint.includes('\n') && /never lookup_knowledge/.test(tool.hint));
  assert.ok(/satellite imagery = imagery/.test(tool.hint) && /undersea cables = cables/.test(tool.hint));
  assert.ok(!REMOTE_TOOL_NAMES.includes('globe_layer'));
});

test('the alias table is the view state\'s layer list exactly, and no spoken name belongs to two layers', () => {
  assert.deepEqual(Object.keys(LAYERS), [...LAYER_IDS].sort((a, b) => Object.keys(LAYERS).indexOf(a) - Object.keys(LAYERS).indexOf(b)));
  assert.deepEqual([...Object.keys(LAYERS)].sort(), [...LAYER_IDS].sort());
  const owner = new Map();
  for (const [id, words] of Object.entries(LAYERS)) {
    for (const w of [id, ...words]) {
      const k = w.toLowerCase().replace(/^the\s+/, '');
      if (owner.has(k) && owner.get(k) !== id) assert.fail(`"${k}" belongs to ${owner.get(k)} and ${id}`);
      owner.set(k, id);
    }
  }
});

test('plain spoken names resolve to the id; "satellites" is never the satellite view', () => {
  const want = {
    'satellite view': 'imagery', 'Satellite imagery': 'imagery', 'the satellite view layer': 'imagery', 'satellite pictures': 'imagery',
    'undersea cables': 'cables', 'submarine cables': 'cables', 'internet cables': 'cables',
    'data centers': 'datacenters', 'data centres': 'datacenters', datacenters: 'datacenters', 'the dams': 'dams', reservoirs: 'dams',
    clouds: 'clouds', 'cloud cover': 'clouds', 'weather radar': 'radar', 'rain radar': 'radar', 'public transport': 'transit',
    hurricanes: 'cyclones', 'storm tracks': 'cyclones', 'storm warnings': 'storms', 'gps jamming': 'gnss', 'GPS interference': 'gnss',
    'rocket launches': 'launches', 'fire perimeters': 'perimeters', wildfires: 'fires', 'northern lights': 'aurora', 'air quality': 'air',
    satellites: 'satellites', starlink: 'satellites', grid: 'graticule', links: 'arcs', 'sea temperature': 'ocean', planes: 'flights', news: 'news',
  };
  for (const [said, id] of Object.entries(want)) assert.equal(resolveLayer(said), id, said);
  for (const id of LAYER_IDS) assert.equal(resolveLayer(id), id);
  for (const bad of ['', '  ', 'the lights', 'hologram', 'constructor', '__proto__', 'toString', 5, null, {}]) assert.equal(resolveLayer(bad), null, String(bad));
});

test('every layer id is accepted by the registry gate; a spoken name is not an id and is refused with the list', () => {
  const { tool } = setup();
  for (const id of LAYER_IDS) assert.equal(checkArgs(tool, { layer: id, on: true }).ok, true, id);
  assert.equal(checkArgs(tool, { layer: 'satellite view', on: true }).ok, false);
  assert.equal(checkArgs(tool, { layer: 'clouds' }).ok, false, 'on is required');
});

test('turning a layer on: one op with the id and on, and a newer state that lists it is the only thing that lets it say so', async () => {
  const s = setup();
  const text = await s.run({ layer: 'imagery', on: true });
  assert.deepEqual(s.events, [{ op: 'layer', id: 'imagery', on: true }]);
  assert.equal(text, 'The satellite imagery layer is on.');
});

test('turning a layer off, with a spoken name given straight to run, also works', async () => {
  const s = setup({ layers: ['flights', 'clouds'] });
  assert.equal(await s.run({ layer: 'the clouds', on: false }), 'The clouds layer is off.');
  assert.deepEqual(s.events, [{ op: 'layer', id: 'clouds', on: false }]);
});

test('every one of the 36 layers goes through, on and off, with the right id in the op', async () => {
  for (const id of LAYER_IDS) {
    const s = setup({ layers: [] });
    const on = await s.run({ layer: id, on: true });
    assert.match(on, / layer is on\.$/, id);
    const off = await s.run({ layer: id, on: false });
    assert.match(off, / layer is off\.$/, id);
    assert.deepEqual(s.events, [{ op: 'layer', id, on: true }, { op: 'layer', id, on: false }], id);
  }
});

test('claim guard: a page that never answers, or answers with the old layers, gets "I can\'t see", never "is on"', async () => {
  for (const page of [false, 'stale']) {
    const s = setup({ page });
    const text = await s.run({ layer: 'cables', on: true });
    assert.match(text, /^I asked the globe to turn the undersea cables layer on, but I can't see from here that it did/, String(page));
    assert.ok(!/ is on\./.test(text));
    assert.equal(s.events.length, 1);
  }
});

test('claim guard: a state that is not newer than the one before the op never confirms, even if it already lists the layer', async () => {
  const s = setup({ page: false, layers: ['flights', 'cables'] });
  const text = await s.run({ layer: 'cables', on: true });
  assert.match(text, /^I asked the globe/);
});

test('claim guard: turning off while the page still lists it (a forced layer) is not claimed', async () => {
  const s = setup({ page: 'stale', layers: ['radar'] });
  assert.match(await s.run({ layer: 'radar', on: false }), /^I asked the globe to turn the weather radar layer off, but I can't see/);
});

test('wallpaper not connected: nothing is sent, and it says so plainly', async () => {
  const s = setup({ clients: 0 });
  const text = await s.run({ layer: 'dams', on: true });
  assert.equal(s.events.length, 0);
  assert.match(text, /not connected to me right now, so nothing was changed on the globe\. Tell the user plainly\.$/);
});

test('no view state at all (a wallpaper that is connected but silent): sent, but nothing is claimed', async () => {
  const s = setup({ noState: true });
  assert.match(await s.run({ layer: 'dams', on: true }), /^I asked the globe to turn the dams layer on, but I can't see/);
  assert.equal(s.events.length, 1);
});

test('bad arguments send nothing: unknown layer, missing or odd on, a stray key', async () => {
  const s = setup();
  assert.match(await s.run({ layer: 'the lights', on: true }), /^Could not change that layer: say which one/);
  assert.match(await s.run({ on: true }), /^Could not change that layer: say which one/);
  assert.match(await s.run({ layer: 'clouds' }), /^Could not change that layer: say whether/);
  assert.match(await s.run({ layer: 'clouds', on: 'maybe' }), /^Could not change that layer: say whether/);
  assert.match(await s.run({ layer: 'clouds', on: true, speed: 3 }), /^Could not change the layers: speed is not something/);
  assert.match(await s.run({ layer: 'clouds', on: true, 'x"; drop': 1 }), /^Could not change the layers: xdrop is not/);
  assert.match(await s.run('clouds'), /^Could not change that layer/);
  assert.equal(s.events.length, 0);
});

test('a text "true" or "false" for on is read as a boolean', async () => {
  const s = setup();
  await s.run({ layer: 'wind', on: 'true' });
  await s.run({ layer: 'wind', on: 'FALSE' });
  assert.deepEqual(s.events.map(e => e.on), [true, false]);
});

test('a result carries no coordinate and no text but the fixed sentence and the layer\'s own name', async () => {
  const s = setup();
  for (const id of LAYER_IDS) {
    const t = await s.run({ layer: id, on: true });
    assert.ok(!/-?\d{1,3}\.\d{2,}/.test(t) && !t.includes('\n'), t);
  }
});

test('createGlobeTools returns globe_layer after globe_tour, trusted, and shares the bus and view state', async () => {
  const bus = createBus(), events = [];
  bus.on('globe', ({ t, type, ...e }) => events.push(e));
  const tools = createGlobeTools({ localBridges: { get: async () => ({ ok: false, reason: 'x' }) }, fetcher: {}, getConfig: () => ({}), bus, wallpaperClients: () => 1, viewState: { current: () => null }, sleep: async () => {} });
  assert.deepEqual(tools.slice(-2).map(t => t.name), ['globe_tour', 'globe_layer']);
  const t = tools.find(x => x.name === 'globe_layer');
  assert.equal(t.untrusted, false);
  await t.run({ layer: 'dams', on: true });
  assert.deepEqual(events, [{ op: 'layer', id: 'dams', on: true }]);
});
