// The physics core shared by the space simulations: constants, orbits, an N-body integrator and clock-rate (relativity) maths.
// Pure, no DOM (UMD: window.PhysicsCore in the page, require() in test/physics-core.test.js). SI units unless a name says otherwise.
// Constants: CODATA 2018 and IAU 2015 nominal values (GM of the Sun and planets from JPL DE440 headers).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PhysicsCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const G = 6.67430e-11, C = 299792458, AU = 1.495978707e11, LY = 9.4607304725808e15, PC = 3.0856775814913673e16, YR = 365.25 * 86400, DAY = 86400;
  // GM (m³/s²), mean radius (m), surface gravity follows. Sources: JPL DE440 (GM), IAU/NASA fact sheets (radii).
  const BODY = {
    sun: { GM: 1.32712440041e20, R: 6.957e8 }, mercury: { GM: 2.2031868551e13, R: 2.4397e6 }, venus: { GM: 3.24858592e14, R: 6.0518e6 },
    earth: { GM: 3.986004418e14, R: 6.371e6 }, moon: { GM: 4.9028e12, R: 1.7374e6 }, mars: { GM: 4.282837362e13, R: 3.3895e6 },
    jupiter: { GM: 1.26686534e17, R: 6.9911e7 }, saturn: { GM: 3.7931187e16, R: 5.8232e7 }, uranus: { GM: 5.793939e15, R: 2.5362e7 },
    neptune: { GM: 6.836529e15, R: 2.4622e7 }, pluto: { GM: 8.696e11, R: 1.1883e6 }, ceres: { GM: 6.26325e10, R: 4.697e5 },
    titan: { GM: 8.978e12, R: 2.57473e6 }, europa: { GM: 3.2027e12, R: 1.5608e6 }, io: { GM: 5.9599e12, R: 1.8216e6 }, ganymede: { GM: 9.8878e12, R: 2.6341e6 },
  };
  for (const k in BODY) { BODY[k].mass = BODY[k].GM / G; BODY[k].g = BODY[k].GM / (BODY[k].R * BODY[k].R); }

  // ---- vectors (plain arrays) ----
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len = a => Math.hypot(a[0], a[1], a[2]);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

  // ---- two-body orbits ----
  function keplerE(M, e) { let E = e < 0.8 ? M : Math.PI; for (let i = 0; i < 30; i++) { const d = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E)); E -= d; if (Math.abs(d) < 1e-14) break; } return E; }
  // classical elements { a, e, i, raan, argp, M } (m, rad) -> state { r, v } around a body of gravitational parameter mu (elliptic only)
  function elementsToState(el, mu) {
    const E = keplerE(el.M, el.e), cE = Math.cos(E), sE = Math.sin(E), b = Math.sqrt(1 - el.e * el.e), n = Math.sqrt(mu / el.a ** 3);
    const xp = el.a * (cE - el.e), yp = el.a * b * sE, vxp = -el.a * n * sE / (1 - el.e * cE), vyp = el.a * n * b * cE / (1 - el.e * cE);
    const cO = Math.cos(el.raan), sO = Math.sin(el.raan), cw = Math.cos(el.argp), sw = Math.sin(el.argp), ci = Math.cos(el.i), si = Math.sin(el.i);
    const P = [cO * cw - sO * sw * ci, sO * cw + cO * sw * ci, sw * si], Q = [-cO * sw - sO * cw * ci, -sO * sw + cO * cw * ci, cw * si];
    return { r: add(mul(P, xp), mul(Q, yp)), v: add(mul(P, vxp), mul(Q, vyp)) };
  }
  // state -> elements (and the energy and period); works for any conic, a < 0 for hyperbolic
  function stateToElements(r, v, mu) {
    const h = cross(r, v), rn = len(r), vn = len(v), eVec = sub(mul(cross(v, h), 1 / mu), mul(r, 1 / rn)), e = len(eVec);
    const energy = vn * vn / 2 - mu / rn, a = -mu / (2 * energy), i = Math.acos(Math.max(-1, Math.min(1, h[2] / len(h))));
    const nVec = [-h[1], h[0], 0], nn = len(nVec);
    const raan = nn ? Math.atan2(nVec[1], nVec[0]) : 0;
    const argp = nn && e > 1e-10 ? Math.atan2(dot(cross(nVec, eVec), h) / len(h), dot(nVec, eVec)) : 0;
    return { a, e, i, raan, argp, energy, period: e < 1 ? 2 * Math.PI * Math.sqrt(a ** 3 / mu) : Infinity, periapsis: a * (1 - e), apoapsis: e < 1 ? a * (1 + e) : Infinity };
  }
  const circularSpeed = (mu, r) => Math.sqrt(mu / r);
  const escapeSpeed = (mu, r) => Math.sqrt(2 * mu / r);
  const visViva = (mu, r, a) => Math.sqrt(mu * (2 / r - 1 / a));
  const hohmann = (mu, r1, r2) => { const a = (r1 + r2) / 2; return { dv1: visViva(mu, r1, a) - circularSpeed(mu, r1), dv2: circularSpeed(mu, r2) - visViva(mu, r2, a), time: Math.PI * Math.sqrt(a ** 3 / mu) }; };

  // ---- N-body: kick-drift-kick leapfrog (symplectic: energy stays bounded over millions of steps) ----
  // bodies: [{ m (kg), r: [x,y,z] (m), v: [..] (m/s) }]; soft (m) softens close passes for galaxy-style sims (0 for planets)
  function createSystem(bodies, opts = {}) {
    const n = bodies.length, m = new Float64Array(n), r = new Float64Array(n * 3), v = new Float64Array(n * 3), a = new Float64Array(n * 3);
    bodies.forEach((b, i) => { m[i] = b.m; r.set(b.r, i * 3); v.set(b.v, i * 3); });
    const soft2 = (opts.soft || 0) ** 2, g = opts.G == null ? G : opts.G;
    function accel() {
      a.fill(0);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const dx = r[j * 3] - r[i * 3], dy = r[j * 3 + 1] - r[i * 3 + 1], dz = r[j * 3 + 2] - r[i * 3 + 2], d2 = dx * dx + dy * dy + dz * dz + soft2, inv = 1 / (d2 * Math.sqrt(d2));
        const fi = g * m[j] * inv, fj = g * m[i] * inv;
        a[i * 3] += dx * fi; a[i * 3 + 1] += dy * fi; a[i * 3 + 2] += dz * fi; a[j * 3] -= dx * fj; a[j * 3 + 1] -= dy * fj; a[j * 3 + 2] -= dz * fj;
      }
    }
    accel();
    let t = 0;
    function step(dt) {
      for (let k = 0; k < n * 3; k++) v[k] += a[k] * dt / 2;
      for (let k = 0; k < n * 3; k++) r[k] += v[k] * dt;
      accel();
      for (let k = 0; k < n * 3; k++) v[k] += a[k] * dt / 2;
      t += dt;
    }
    function energy() {
      let K = 0, U = 0;
      for (let i = 0; i < n; i++) { K += m[i] * (v[i * 3] ** 2 + v[i * 3 + 1] ** 2 + v[i * 3 + 2] ** 2) / 2; for (let j = i + 1; j < n; j++) U -= g * m[i] * m[j] / Math.sqrt((r[j * 3] - r[i * 3]) ** 2 + (r[j * 3 + 1] - r[i * 3 + 1]) ** 2 + (r[j * 3 + 2] - r[i * 3 + 2]) ** 2 + soft2); }
      return K + U;
    }
    // close encounters: the pairs nearer than their combined radii (for the impact and sandbox views)
    function collisions(radii) {
      const hits = [];
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const d = Math.hypot(r[j * 3] - r[i * 3], r[j * 3 + 1] - r[i * 3 + 1], r[j * 3 + 2] - r[i * 3 + 2]); if (d < radii[i] + radii[j]) hits.push([i, j, d]); }
      return hits;
    }
    return { n, m, r, v, a, step, energy, collisions, get t() { return t; }, pos: i => [r[i * 3], r[i * 3 + 1], r[i * 3 + 2]], vel: i => [v[i * 3], v[i * 3 + 1], v[i * 3 + 2]] };
  }

  // ---- clocks: how fast time runs here compared with a clock far from all mass and at rest (weak field, first order) ----
  // rate = 1 − GM/(r c²) − v²/(2c²). Returns the fractional rate offset (negative = runs slow).
  const clockOffset = (sumGMoverR, v) => -sumGMoverR / (C * C) - v * v / (2 * C * C);
  // a clock on the Earth's surface at latitude lat (rad) and height h (m) vs the geoid: gravity (≈ g h / c²) and the spin are folded into W0
  const W0 = 62636856.0;                                       // geoid potential, m²/s² (IERS 2010); defines TT's rate
  const surfaceOffsetVsGeoid = h => 9.80665 * h / (C * C);     // higher clocks run faster
  // a clock in a circular orbit of radius r around the Earth vs one on the geoid: gravitational blueshift minus orbital speed
  const orbitOffsetVsGeoid = r => { const mu = BODY.earth.GM; return (W0 - mu / r - (mu / r) / 2) / (C * C); };
  const perDay = frac => frac * DAY;                           // seconds gained (+) or lost (−) per day

  return { G, C, AU, LY, PC, YR, DAY, BODY, W0, add, sub, mul, dot, len, cross, keplerE, elementsToState, stateToElements, circularSpeed, escapeSpeed, visViva, hohmann,
    createSystem, clockOffset, surfaceOffsetVsGeoid, orbitOffsetVsGeoid, perDay };
});
