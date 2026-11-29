'use strict';
// Statistics for the reporter. wilson(k, n, z) is the Wilson score interval for k successes in n trials: unlike the plain normal
// interval it stays inside [0, 1] and is not degenerate at k = 0 or k = n, which is where a small eval sample usually sits.
// z defaults to 1.96 (95%). With no trials nothing is known, so the answer is the whole range.

function wilson(k, n, z = 1.96) {
  if (!(n > 0)) return [0, 1];
  const p = k / n, z2 = z * z, denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

module.exports = { wilson };
