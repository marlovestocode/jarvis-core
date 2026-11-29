'use strict';
// Which scenarios a live run takes. 'smoke' = up to 10 per suite: sort the suite's live list by id and take index floor(i * len / 10) for i = 0..9, so the pick is
// spread over the whole id range and never depends on the order a suite builds its list in. A suite with 10 or fewer live scenarios contributes all of them.
// 'full' = every live scenario. A suite entry is a name under ../suites, or { name, scenarios({ tier, seed }) } (tests pass the second form).
const SUITE_NAMES = ['memory', 'tools', 'longrun', 'cognitive'];
const PER_SUITE = 10;

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function smokeOf(list, per = PER_SUITE) {
  const sorted = [...list].sort(byId);
  return sorted.length <= per ? sorted : Array.from({ length: per }, (_, i) => sorted[Math.floor(i * sorted.length / per)]);
}

function loadSuite(entry) {
  if (typeof entry === 'string') return { name: entry, scenarios: require(`../suites/${entry}`).scenarios };
  if (entry && typeof entry.scenarios === 'function') return { name: entry.name || 'suite', scenarios: entry.scenarios };
  throw new TypeError('a suite is a name or { name, scenarios }');
}

// → { suite name: Scenario[] } in suite order, each sorted by id
function selectScenarios({ suites = SUITE_NAMES, subset = 'smoke', seed = 1 } = {}) {
  if (subset !== 'smoke' && subset !== 'full') throw new RangeError(`subset must be "smoke" or "full", not ${subset}`);
  const out = {};
  for (const entry of suites) {
    const { name, scenarios } = loadSuite(entry);
    const live = scenarios({ tier: 'live', seed }).filter(s => s.tiers.includes('live'));
    out[name] = subset === 'smoke' ? smokeOf(live) : [...live].sort(byId);
  }
  return out;
}

module.exports = { selectScenarios, smokeOf, SUITE_NAMES, PER_SUITE };
