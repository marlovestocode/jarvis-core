'use strict';
// Statistics for the reporter. wilson(k, n, z) is the Wilson score interval for k successes in n trials: unlike the plain normal
// interval it stays inside [0, 1] and is not degenerate at k = 0 or k = n, which is where a small eval sample usually sits.
// z defaults to 1.96 (95%). With no trials nothing is known, so the answer is the whole range.
// trialStats(results) is the live tier's per-scenario view (spec section 5): passes out of N trials, pass^N (passed every trial) and the flake list (0 < passes < N: a scenario the model
// gets right sometimes, which a pooled rate hides). An error trial is a miss; gap-closed is a pass, like everywhere else.
const { passed } = require('../scoring/metrics');

function wilson(k, n, z = 1.96) {
  if (!(n > 0)) return [0, 1];
  const p = k / n, z2 = z * z, denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

function trialStats(results) {
  const byId = new Map();
  for (const r of results) byId.set(r.id, [...(byId.get(r.id) || []), r]);
  const perScenario = [...byId.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, rs]) => {
    const passes = rs.filter(passed).length;
    return { id, suite: rs[0].suite, n: rs.length, passes, passAll: passes === rs.length };
  });
  return { perScenario, flaky: perScenario.filter(s => s.passes > 0 && !s.passAll).map(({ id, suite, passes, n }) => ({ id, suite, passes, n })) };
}

module.exports = { wilson, trialStats };
