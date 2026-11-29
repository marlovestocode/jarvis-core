'use strict';
// Which scenarios a live run takes. 'smoke' = up to 10 per suite, and the plan's own rows come first:
//   1. the suite's HAND-WRITTEN live rows (every id that is not generator output: .sweep. (gen/memory.js), .malformed. (gen/tools.js), .chain. (gen/longrun.js)), sorted by id;
//      more than 10 of them: take index floor(i * len / 10) for i = 0..9 (spread over the id range, never dependent on the order a suite builds its list in)
//   2. fewer than 10: all of them, and the free slots are filled from the suite's generated rows by the same stride over the sorted generated ids (k slots: floor(i * len / k))
// So a suite with 10 or fewer live rows in all contributes them all. The longrun suite has only 7 live rows, so a smoke run is 37 scenarios (10 + 10 + 7 + 10), not 40: accepted.
// 'full' = every live scenario. A suite entry is a name under ../suites, or { name, scenarios({ tier, seed }) } (tests pass the second form).
const SUITE_NAMES = ['memory', 'tools', 'longrun', 'cognitive'];
const PER_SUITE = 10;

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const GENERATED = /\.(sweep|malformed|chain)\./;   // the id formats of eval/intel/gen
const stride = (sorted, k) => (sorted.length <= k ? sorted : Array.from({ length: k }, (_, i) => sorted[Math.floor(i * sorted.length / k)]));

function smokeOf(list, per = PER_SUITE) {
  const sorted = [...list].sort(byId);
  const hand = sorted.filter(s => !GENERATED.test(s.id));
  if (hand.length >= per) return stride(hand, per);
  return [...hand, ...stride(sorted.filter(s => GENERATED.test(s.id)), per - hand.length)].sort(byId);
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
