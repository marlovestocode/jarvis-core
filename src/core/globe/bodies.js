// What a selected body in the solar-system view is called: a name and a kind, nothing else. No sizes, no distances, no ephemeris: core does not
// compute positions, so it never says where a body is today. The ids are the wallpaper's (SPACE and SPACE_NAME in knowledge/globe.js; a test
// holds the two together). Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-entity-context-design.md §3.5.
//
//   bodyOf(id) -> { name, kind } | null      kind: 'star' | 'planet' | 'moon' | 'comet'

const moon = n => ({ name: n[0].toUpperCase() + n.slice(1), kind: 'moon' });
const TABLE = Object.freeze(Object.assign(Object.create(null), {
  sun: { name: 'the Sun', kind: 'star' },
  mercury: { name: 'Mercury', kind: 'planet' }, venus: { name: 'Venus', kind: 'planet' }, earth: { name: 'Earth', kind: 'planet' }, mars: { name: 'Mars', kind: 'planet' },
  jupiter: { name: 'Jupiter', kind: 'planet' }, saturn: { name: 'Saturn', kind: 'planet' }, uranus: { name: 'Uranus', kind: 'planet' }, neptune: { name: 'Neptune', kind: 'planet' },
  luna: { name: 'the Moon', kind: 'moon' }, moon: { name: 'the Moon', kind: 'moon' },
  ...Object.fromEntries(['io', 'europa', 'ganymede', 'callisto', 'mimas', 'enceladus', 'tethys', 'dione', 'rhea', 'titan', 'iapetus', 'miranda', 'ariel', 'umbriel', 'titania', 'oberon', 'triton', 'phobos', 'deimos'].map(n => [n, moon(n)])),
  halley: { name: "Halley's Comet", kind: 'comet' }, encke: { name: 'Comet Encke', kind: 'comet' }, c67p: { name: 'Comet 67P/Churyumov-Gerasimenko', kind: 'comet' },
  swifttuttle: { name: 'Comet Swift-Tuttle', kind: 'comet' }, halebopp: { name: 'Comet Hale-Bopp', kind: 'comet' },
}));
const BODY_IDS = Object.freeze(Object.keys(TABLE));

function bodyOf(id) {
  if (typeof id !== 'string') return null;
  const b = TABLE[id.toLowerCase()];
  return b ? { name: b.name, kind: b.kind } : null;
}

module.exports = { bodyOf, BODY_IDS };
