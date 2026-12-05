// Voice control of the globe's layers (plan 27): globe_layer { layer, on } turns one of the wallpaper's data layers on or off ("show the satellite view", "hide the clouds", "turn on undersea cables").
// Spec: jarvis-desktop docs/jarvis-core-globe-link-routes.md §3 (the `layer` op) and §2 (the view state's `layers`). createGlobeTools (tools/globe.js) returns it after the route tools; the MCP surface does not list it.
//
// Rules this file keeps:
//   - the tool definition is the single source of the layer ids, the spoken names and the aliases: the schema enum, the hint, the examples and the spoken label all come from LAYERS below. A test pins the ids to
//     the view state's LAYER_IDS (the list the wallpaper's buttons use), and that no alias belongs to two layers.
//   - TRUSTED (untrusted: false): a result is a fixed sentence built from the id this file validated and its own label. Never a bridge field, never user text.
//   - nothing is claimed that the wallpaper did not report: the layer is said to be on (or off) only when a view state NEWER than the one before the op lists it (or no longer lists it) within 3 s.
//     With no wallpaper connected nothing is sent at all and that is said plainly.
const { LAYER_IDS } = require('../globe/view-state');

const WAIT_MS = 3000;
const POLL_MS = 100;
const NOT_CONNECTED = 'The wallpaper is not connected to me right now, so nothing was changed on the globe. Tell the user plainly.';

// id -> [spoken label, ...aliases]: the plain names a person says. Every alias is lower case and belongs to one layer only.
const LAYERS = Object.freeze({
  borders: ['country borders', 'borders', 'national borders'],
  states: ['state lines', 'states', 'state borders', 'provinces'],
  cities: ['cities', 'city lights', 'towns'],
  clouds: ['clouds', 'cloud', 'cloud cover'],
  graticule: ['grid', 'graticule', 'gridlines', 'latitude lines'],
  labels: ['labels', 'place names', 'country names'],
  arcs: ['links', 'link lines', 'arcs', 'connections'],
  flights: ['planes', 'flights', 'aircraft', 'air traffic'],
  ships: ['ships', 'boats', 'vessels', 'shipping'],
  storms: ['storm warnings', 'storms', 'severe weather', 'weather warnings'],
  radar: ['weather radar', 'radar', 'rain radar', 'precipitation'],
  quakes: ['earthquakes', 'quakes', 'seismic activity'],
  volcanoes: ['volcanoes', 'volcanos'],
  fires: ['wildfires', 'fires', 'fire hotspots', 'forest fires'],
  smoke: ['smoke', 'wildfire smoke'],
  air: ['air quality', 'air pollution', 'pollution'],
  iss: ['the space station', 'space station', 'iss', 'international space station'],
  aurora: ['the aurora', 'aurora', 'northern lights', 'southern lights'],
  eclipse: ['eclipse paths', 'eclipse', 'eclipses'],
  satellites: ['satellites', 'starlink', 'orbiting satellites'],
  lightning: ['lightning', 'lightning strikes', 'thunderstorms'],
  wind: ['wind', 'winds', 'wind map'],
  ocean: ['sea temperature', 'ocean', 'ocean temperature', 'sea surface', 'tides'],
  memory: ['memory', 'the memory layer', 'my memory'],
  military: ['military planes', 'military', 'military aircraft'],
  radio: ['radio stations', 'radio', 'radio dots'],
  imagery: ['satellite imagery', 'satellite view', 'satellite images', 'satellite pictures', 'satellite photos', 'real imagery'],
  cables: ['undersea cables', 'submarine cables', 'internet cables', 'sea cables', 'subsea cables', 'cables'],
  datacenters: ['data centers', 'data centres', 'datacenters', 'server farms'],
  dams: ['dams', 'reservoirs'],
  transit: ['transit', 'public transport', 'public transit', 'buses and trains'],
  cyclones: ['cyclones', 'hurricanes', 'typhoons', 'storm tracks', 'tropical storms'],
  gnss: ['GPS interference', 'gps jamming', 'gnss', 'jamming'],
  launches: ['rocket launches', 'launches', 'launch sites', 'rockets'],
  news: ['news', 'news map', 'headlines'],
  perimeters: ['fire perimeters', 'perimeters', 'burn areas', 'wildfire perimeters'],
});
const IDS = Object.keys(LAYERS);
const label = id => LAYERS[id][0];

// "satellite view" -> imagery; an id passes as itself. null when nothing matches. Whole phrase only, lower case, "the" and "layer" dropped: "satellites" is the satellites layer, never imagery.
function resolveLayer(spoken) {
  const t = typeof spoken === 'string' ? spoken.trim().toLowerCase().replace(/^(?:the|my)\s+/, '').replace(/\s+layer$/, '').replace(/\s+/g, ' ') : '';
  if (!t) return null;
  if (Object.hasOwn(LAYERS, t)) return t;
  for (const id of IDS) if (LAYERS[id].some(w => w.toLowerCase().replace(/^the\s+/, '') === t)) return id;
  return null;
}

// the model-facing lines, built from the table: only the names whose words are not the id itself ("satellite view = imagery")
const HINT_KEYS = ['imagery', 'cables', 'datacenters', 'cyclones', 'gnss', 'perimeters', 'radar', 'graticule', 'ocean', 'air'];   // the ones whose spoken name is not the id
const hintPairs = () => HINT_KEYS.map(id => `${label(id).toLowerCase()} = ${id}`).join(', ');

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const keyName = k => String(k).replace(/[^A-Za-z0-9_]/g, '').slice(0, 30) || 'that key';

function createLayerTools({ bus, wallpaperClients = () => null, viewState = null, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const read = () => { try { return viewState ? viewState.current() : null; } catch { return null; } };
  const snapshot = () => { const v = read(); return isObj(v) && finite(v.at) ? v.at : -Infinity; };
  // a state counts only when it is newer than the one before the op and says the layer is where we asked it to be
  async function confirm(since, id, on, signal) {
    if (!viewState) return false;                         // nothing to check against (a harness with no wallpaper link): never a claim, and no wait
    for (let waited = 0; ; waited += POLL_MS) {
      const v = read();
      if (isObj(v) && finite(v.at) && v.at > since && Array.isArray(v.layers) && v.layers.includes(id) === on) return true;
      if (waited >= WAIT_MS || signal?.aborted) return false;
      await sleep(POLL_MS);
    }
  }

  async function layer(rawArgs, ctx) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) if (k !== 'layer' && k !== 'on') return `Could not change the layers: ${keyName(k)} is not something I can use here.`;
    const id = typeof args.layer === 'string' ? resolveLayer(args.layer) : null;
    if (!id) return 'Could not change that layer: say which one (for example satellite imagery, clouds, cables, data centers, dams or transit).';
    const on = typeof args.on === 'string' ? ({ true: true, false: false })[args.on.trim().toLowerCase()] : args.on;
    if (typeof on !== 'boolean') return 'Could not change that layer: say whether to turn it on or off.';
    if (wallpaperClients() === 0) return NOT_CONNECTED;
    const since = snapshot();
    bus?.emit('globe', { op: 'layer', id, on });
    const seen = await confirm(since, id, on, ctx?.signal);
    const name = label(id), state = on ? 'on' : 'off';
    if (seen) return `The ${name} layer is ${state}.`;
    return `I asked the globe to turn the ${name} layer ${state}, but I can't see from here that it did (the layer may have no data right now, or the wallpaper may be an older version).`;
  }

  const base = { effect: 'read', volatile: true, untrusted: false, timeoutMs: 15000 };
  return [{
    ...base, name: 'globe_layer',
    examples: ['show the satellite view', 'hide the clouds', 'turn on undersea cables', 'show the data centers', 'turn off the radar', 'show the dams'],
    hint: `globe_layer: show or hide a globe layer, e.g. 'show the satellite view', 'hide the clouds', 'turn on undersea cables' (${hintPairs()}); use it, never lookup_knowledge`,
    description: 'Turn one layer of the globe on or off: satellite imagery, cables, data centers, dams, transit, clouds, radar, planes, ships, quakes, fires and the rest. on true shows it, false hides it.',
    params: { type: 'object', properties: { layer: { type: 'string', enum: [...LAYER_IDS], description: 'the layer id' }, on: { type: 'boolean', description: 'true to show, false to hide' } }, required: ['layer', 'on'], additionalProperties: false },
    run: (a, c) => layer(a, c),
  }];
}

module.exports = { createLayerTools, resolveLayer, LAYERS };
