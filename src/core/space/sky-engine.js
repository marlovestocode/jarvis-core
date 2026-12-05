// The sky engine: the real sky from one place at any time, from about 13,000 BC to 17,000 AD and, with honest labels, beyond.
// Pure maths, no DOM, no network (UMD: window.SkyEngine in the page, require() in test/sky-engine.test.js).
//
// Sources, and how far each one can be trusted:
//   Time      ΔT (TT − UT) from Espenak & Meeus (NASA, 2006) to 2005, measured values (IERS) 2005-2026, then their long-term parabola
//             (Morrison & Stephenson 2004). Far from today ΔT is uncertain by hours, so the clock time of a deep-time sky is too,
//             but where the stars and planets stand is not.
//   Axis      Long-term precession of the equator and the ecliptic: Vondrák, Capitaine & Wallace 2011 (A&A 534 A22, corrigendum 541 C1),
//             coefficients as in ERFA's eraLtpequ/eraLtpecl (BSD licence, derived from IAU SOFA). Valid ±200,000 years.
//             Nutation (≤ 17″) and annual aberration (≤ 20″) are left out: far smaller than a pixel of sky.
//   Spin      Earth rotation angle (IAU 2000) about the precessing pole, measured from the Celestial Intermediate Origin, which this file
//             tracks by stepping the pole a year at a time (the CIO only ever moves at right angles to the equator).
//   Planets   JPL "Keplerian elements for approximate positions of the major planets", Table 2a/2b, 3000 BC to 3000 AD
//             (Standish & Williams 1992). Outside that span the same elements are carried on and labelled an estimate.
//   Moon      Meeus, Astronomical Algorithms ch. 47: mean elements with their T², T³, T⁴ terms and the main periodic terms (a few ′).
//   Stars     Catalogue position, proper motion, parallax and radial velocity moved in a straight line through space (the rigorous
//             space-motion method), so brightness changes with distance too. Straight lines are fine for a few hundred thousand years;
//             past ~1 million years the Galaxy's pull bends them, so those skies are labelled a simulation.
// Units: angles in radians inside, degrees in results that say so; time as a Julian Date (UT) so years far outside JavaScript's Date work.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkyEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const D = Math.PI / 180, AS = D / 3600, TAU = Math.PI * 2, J2000 = 2451545.0, DAY_MS = 864e5;
  const AU_KM = 149597870.7, PC_AU = 206264.806, KMS_TO_AUYR = 365.25 * 86400 / AU_KM, C_AU_DAY = 173.1446327;
  const wrap = a => ((a % TAU) + TAU) % TAU;
  const wrapDeg = a => ((a % 360) + 360) % 360;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

  // ================= time =================
  const jdFromMs = ms => ms / DAY_MS + J2000 - 10957.5;            // 1970-01-01T00:00Z = JD 2440587.5
  const msFromJd = jd => (jd - 2440587.5) * DAY_MS;
  // calendar date (astronomical year: 1 BC = 0, 2 BC = -1) -> JD at 0h UT. Julian calendar before 1582-10-15, Gregorian after (Meeus ch. 7).
  function jdFromCal(y, m, d) {
    let Y = y, M = m; if (M <= 2) { Y -= 1; M += 12; }
    const greg = y > 1582 || (y === 1582 && (m > 10 || (m === 10 && d >= 15)));
    const A = Math.floor(Y / 100), B = greg ? 2 - A + Math.floor(A / 4) : 0;
    return Math.floor(365.25 * (Y + 4716)) + Math.floor(30.6001 * (M + 1)) + d + B - 1524.5;
  }
  function calFromJd(jd) {
    const Z = Math.floor(jd + 0.5), F = jd + 0.5 - Z;
    let A = Z; if (Z >= 2299161) { const al = Math.floor((Z - 1867216.25) / 36524.25); A = Z + 1 + al - Math.floor(al / 4); }
    const B = A + 1524, C = Math.floor((B - 122.1) / 365.25), Dd = Math.floor(365.25 * C), E = Math.floor((B - Dd) / 30.6001);
    const day = B - Dd - Math.floor(30.6001 * E) + F, month = E < 14 ? E - 1 : E - 13, year = month > 2 ? C - 4716 : C - 4715;
    return { year, month, day: Math.floor(day), hours: (day % 1) * 24 };
  }
  const yearOfJd = jd => 2000 + (jd - J2000) / 365.25;
  const jdOfYear = y => J2000 + (y - 2000) * 365.25;
  // "13,000 BC" style label for an astronomical year
  const yearLabel = y => { const r = Math.round(y); return r <= 0 ? `${(1 - r).toLocaleString('en-US')} BC` : r < 1000 ? `AD ${r}` : r.toLocaleString('en-US').replace(/,/g, r < 10000 ? '' : ','); };

  // ΔT = TT − UT in seconds for a decimal year
  const MEASURED = [[2005, 64.69], [2010, 66.07], [2015, 67.64], [2020, 69.36], [2023, 69.20], [2026, 69.10]];
  const longTerm = y => { const u = (y - 1820) / 100; return -20 + 32 * u * u; };
  function deltaT(y) {
    let t, u;
    if (y < -500) return longTerm(y);
    if (y < 500) { u = y / 100; return 10583.6 - 1014.41 * u + 33.78311 * u * u - 5.952053 * u ** 3 - 0.1798452 * u ** 4 + 0.022174192 * u ** 5 + 0.0090316521 * u ** 6; }
    if (y < 1600) { u = (y - 1000) / 100; return 1574.2 - 556.01 * u + 71.23472 * u * u + 0.319781 * u ** 3 - 0.8503463 * u ** 4 - 0.005050998 * u ** 5 + 0.0083572073 * u ** 6; }
    if (y < 1700) { t = y - 1600; return 120 - 0.9808 * t - 0.01532 * t * t + t ** 3 / 7129; }
    if (y < 1800) { t = y - 1700; return 8.83 + 0.1603 * t - 0.0059285 * t * t + 0.00013336 * t ** 3 - t ** 4 / 1174000; }
    if (y < 1860) { t = y - 1800; return 13.72 - 0.332447 * t + 0.0068612 * t * t + 0.0041116 * t ** 3 - 0.00037436 * t ** 4 + 0.0000121272 * t ** 5 - 0.0000001699 * t ** 6 + 0.000000000875 * t ** 7; }
    if (y < 1900) { t = y - 1860; return 7.62 + 0.5737 * t - 0.251754 * t * t + 0.01680668 * t ** 3 - 0.0004473624 * t ** 4 + t ** 5 / 233174; }
    if (y < 1920) { t = y - 1900; return -2.79 + 1.494119 * t - 0.0598939 * t * t + 0.0061966 * t ** 3 - 0.000197 * t ** 4; }
    if (y < 1941) { t = y - 1920; return 21.20 + 0.84493 * t - 0.076100 * t * t + 0.0020936 * t ** 3; }
    if (y < 1961) { t = y - 1950; return 29.07 + 0.407 * t - t * t / 233 + t ** 3 / 2547; }
    if (y < 1986) { t = y - 1975; return 45.45 + 1.067 * t - t * t / 260 - t ** 3 / 718; }
    if (y < 2005) { t = y - 2000; return 63.86 + 0.3345 * t - 0.060374 * t * t + 0.0017275 * t ** 3 + 0.000651814 * t ** 4 + 0.00002373599 * t ** 5; }
    if (y < 2026) { for (let i = 1; i < MEASURED.length; i++) if (y < MEASURED[i][0]) { const [y0, v0] = MEASURED[i - 1], [y1, v1] = MEASURED[i]; return v0 + (v1 - v0) * (y - y0) / (y1 - y0); } }
    const bridge = yy => longTerm(yy) - 0.5628 * (2150 - yy);       // Espenak & Meeus 2050-2150
    if (y < 2050) return 69.10 + (bridge(2050) - 69.10) * (y - 2026) / 24;
    if (y < 2150) return bridge(y);
    return longTerm(y);
  }
  const ttOfUt = jdUt => jdUt + deltaT(yearOfJd(jdUt)) / 86400;

  // how much to trust a sky at this year: 'measured' | 'accurate' | 'estimate' | 'simulation'
  function confidence(year) {
    if (year >= -3000 && year <= 3000) return { level: 'accurate', note: 'JPL planet elements and long-term precession; star motions from the catalogue' };
    if (year >= -13000 && year <= 17000) return { level: 'estimate', note: 'stars and the Earth\'s axis are reliable here; planet places are an estimate (outside JPL\'s 3000 BC-3000 AD fit) and clock times can be off by hours (ΔT)' };
    if (year >= -200000 && year <= 200000) return { level: 'estimate', note: 'stars moved in straight lines from their measured motion; the Earth\'s axis is reliable to ±200,000 years; planets are not placed' };
    if (Math.abs(year) <= 1.2e6) return { level: 'estimate', note: 'straight-line star motion from the catalogue; the Earth\'s axis is unknown this far out, so the sky is shown from the solar system, not from the ground' };
    return { level: 'simulation', note: 'a galactic simulation, not a prediction: real orbits around the Galaxy have bent every star\'s path by now' };
  }

  // ================= the Earth's axis =================
  // Vondrák et al. 2011 periodic and polynomial terms (arc-seconds); t in Julian centuries from J2000
  const PQPOL = [[5851.607687, -0.1189000, -0.00028913, 0.000000101], [-1600.886300, 1.1689818, -0.00000020, -0.000000437]];
  const PQPER = [[708.15, -5486.751211, -684.661560, 667.666730, -5523.863691], [2309.00, -17.127623, 2446.283880, -2354.886252, -549.747450],
    [1620.00, -617.517403, 399.671049, -428.152441, -310.998056], [492.20, 413.442940, -356.652376, 376.202861, 421.535876],
    [1183.00, 78.614193, -186.387003, 184.778874, -36.776172], [622.00, -180.732815, -316.800070, 335.321713, -145.278396],
    [882.00, -87.676083, 198.296701, -185.138669, -34.744450], [547.00, 46.140315, 101.135679, -120.972830, 22.885731]];
  const XYPOL = [[5453.282155, 0.4252841, -0.00037173, -0.000000152], [-73750.930350, -0.7675452, -0.00018725, 0.000000231]];
  const XYPER = [[256.75, -819.940624, 75004.344875, 81491.287984, 1558.515853], [708.15, -8444.676815, 624.033993, 787.163481, 7774.939698],
    [274.20, 2600.009459, 1251.136893, 1251.296102, -2219.534038], [241.45, 2755.175630, -1102.212834, -1257.950837, -2523.969396],
    [2309.00, -167.659835, -2660.664980, -2966.799730, 247.850422], [492.20, 871.855056, 699.291817, 639.744522, -846.485643],
    [396.10, 44.769698, 153.167220, 131.600209, -1393.124055], [288.90, -512.313065, -950.865637, -445.040117, 368.526116],
    [231.10, -819.415595, 499.754645, 584.522874, 749.045012], [1610.00, -538.071099, -145.188210, -89.756563, 444.704518],
    [620.00, -189.793622, 558.116553, 524.429630, 235.934465], [157.87, -402.922932, -23.923029, -13.549067, 374.049623],
    [220.30, 179.516345, -165.405086, -210.157124, -171.330180], [1200.00, -9.814756, 9.344131, -44.919798, -22.899655]];
  const EPS0 = 84381.406 * AS;
  function series(t, per, pol) {
    let a = 0, b = 0; const w = TAU * t;
    for (const r of per) { const x = w / r[0], s = Math.sin(x), c = Math.cos(x); a += c * r[1] + s * r[3]; b += c * r[2] + s * r[4]; }
    let p = 1; for (let i = 0; i < 4; i++) { a += pol[0][i] * p; b += pol[1][i] * p; p *= t; }
    return [a * AS, b * AS];
  }
  // the poles as unit vectors in the J2000 (GCRS) frame. year = decimal year (TT)
  function eclipticPole(year) {
    const [p, q] = series((year - 2000) / 100, PQPER, PQPOL), w = Math.sqrt(Math.max(0, 1 - p * p - q * q)), s = Math.sin(EPS0), c = Math.cos(EPS0);
    return [p, -q * c - w * s, -q * s + w * c];
  }
  function equatorPole(year) {
    const [x, y] = series((year - 2000) / 100, XYPER, XYPOL);
    return [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))];
  }
  // the mean equator and equinox of the date: rows [equinox, 90° east along the equator, pole]
  function precessionFrame(year) {
    const n = equatorPole(year), k = eclipticPole(year), q = norm(cross(n, k));
    return { q, m: cross(n, q), n, k, obliquity: Math.acos(Math.max(-1, Math.min(1, dot(n, k)))) };
  }
  const PREC_LIMIT = 200000;                                       // years either side of 2000 that the precession series is fitted for

  // The Celestial Intermediate Origin, stepped one year at a time and cached every year (it never turns about the pole).
  const cio = { fwd: [], back: [] };
  function cioStep(sig, year) { const n = equatorPole(year), d = dot(sig, n); return norm([sig[0] - d * n[0], sig[1] - d * n[1], sig[2] - d * n[2]]); }
  function cioAt(year) {
    if (!cio.fwd.length) { const n = equatorPole(2000), x = [1, 0, 0], d = dot(x, n); const s0 = norm([1 - d * n[0], -d * n[1], -d * n[2]]); cio.fwd.push(s0); cio.back.push(s0); }
    const off = year - 2000, list = off >= 0 ? cio.fwd : cio.back, dir = off >= 0 ? 1 : -1, k = Math.min(Math.floor(Math.abs(off)), PREC_LIMIT);
    while (list.length <= k + 1) list.push(cioStep(list[list.length - 1], 2000 + dir * list.length));
    const f = Math.abs(off) - k, a = list[k], b = list[k + 1];
    return cioStep(norm([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]), year);   // land it on this instant's equator
  }
  // Earth rotation angle (IAU 2000), from UT1 (taken as UT)
  const era = jdUt => wrap(TAU * (0.7790572732640 + 0.00273781191135448 * (jdUt - J2000) + (jdUt - J2000) % 1));

  // ================= the planets (JPL Table 2a/2b, 3000 BC - 3000 AD) =================
  // [a AU, e, I°, L°, ϖ°, Ω°] then their rates per Julian century; then b, c, s, f for M
  const EL = {
    mercury: [[0.38709843, 0.20563661, 7.00559432, 252.25166724, 77.45771895, 48.33961819], [0, 0.00002123, -0.00590158, 149472.67486623, 0.15940013, -0.12214182]],
    venus: [[0.72332102, 0.00676399, 3.39777545, 181.97970850, 131.76755713, 76.67261496], [-0.00000026, -0.00005107, 0.00043494, 58517.81560260, 0.05679648, -0.27274174]],
    earth: [[1.00000018, 0.01673163, -0.00054346, 100.46691572, 102.93005885, -5.11260389], [-0.00000003, -0.00003661, -0.01337178, 35999.37306329, 0.31795260, -0.24123856]],
    mars: [[1.52371243, 0.09336511, 1.85181869, -4.56813164, -23.91744784, 49.71320984], [0.00000097, 0.00009149, -0.00724757, 19140.29934243, 0.45223625, -0.26852431]],
    jupiter: [[5.20248019, 0.04853590, 1.29861416, 34.33479152, 14.27495244, 100.29282654], [-0.00002864, 0.00018026, -0.00322699, 3034.90371757, 0.18199196, 0.13024619], [-0.00012452, 0.06064060, -0.35635438, 38.35125000]],
    saturn: [[9.54149883, 0.05550825, 2.49424102, 50.07571329, 92.86136063, 113.63998702], [-0.00003065, -0.00032044, 0.00451969, 1222.11494724, 0.54179478, -0.25015002], [0.00025899, -0.13434469, 0.87320147, 38.35125000]],
    uranus: [[19.18797948, 0.04685740, 0.77298127, 314.20276625, 172.43404441, 73.96250215], [-0.00020455, -0.00001550, -0.00180155, 428.49512595, 0.09266985, 0.05739699], [0.00058331, -0.97731848, 0.17689245, 7.67025000]],
    neptune: [[30.06952752, 0.00895439, 1.77005520, 304.22289287, 46.68158724, 131.78635853], [0.00006447, 0.00000818, 0.00022400, 218.46515314, 0.01009938, -0.00606302], [-0.00041348, 0.68346318, -0.10162547, 7.67025000]],
  };
  const PLANETS = ['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'];
  const NAMES = { sun: 'Sun', moon: 'Moon', mercury: 'Mercury', venus: 'Venus', earth: 'Earth', mars: 'Mars', jupiter: 'Jupiter', saturn: 'Saturn', uranus: 'Uranus', neptune: 'Neptune' };
  function kepler(M, e) { let E = M + e * Math.sin(M); for (let i = 0; i < 8; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E)); return E; }
  // heliocentric position (AU) in the J2000 ecliptic. jdTT
  function heliocentricEcl(id, jdTT) {
    const T = (jdTT - J2000) / 36525, [e0, r, x] = EL[id];
    const a = e0[0] + r[0] * T, e = e0[1] + r[1] * T, I = (e0[2] + r[2] * T) * D, L = e0[3] + r[3] * T, w = e0[4] + r[4] * T, O = e0[5] + r[5] * T;
    let M = L - w; if (x) M += x[0] * T * T + x[1] * Math.cos(x[3] * T * D) + x[2] * Math.sin(x[3] * T * D);
    const E = kepler(((wrapDeg(M) + 180) % 360 - 180) * D, e), om = (w - O) * D, Om = O * D;
    const xp = a * (Math.cos(E) - e), yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
    const co = Math.cos(om), so = Math.sin(om), cO = Math.cos(Om), sO = Math.sin(Om), cI = Math.cos(I), sI = Math.sin(I);
    return [(co * cO - so * sO * cI) * xp + (-so * cO - co * sO * cI) * yp, (co * sO + so * cO * cI) * xp + (-so * sO + co * cO * cI) * yp, so * sI * xp + co * sI * yp];
  }
  const ce = Math.cos(EPS0), se = Math.sin(EPS0);
  const eclToGcrs = v => [v[0], v[1] * ce - v[2] * se, v[1] * se + v[2] * ce];
  const gcrsToEcl = v => [v[0], v[1] * ce + v[2] * se, -v[1] * se + v[2] * ce];
  // heliocentric position (AU) in GCRS axes
  const helio = (id, jdTT) => id === 'sun' ? [0, 0, 0] : eclToGcrs(heliocentricEcl(id, jdTT));

  // ================= the Moon (Meeus ch. 47, main terms) =================
  function moonEclOfDate(jdTT) {
    const T = (jdTT - J2000) / 36525, s = x => Math.sin(x * D), c = x => Math.cos(x * D);
    const Lp = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T + T ** 3 / 538841 - T ** 4 / 65194000;
    const Dm = 297.8501921 + 445267.1114034 * T - 0.0018819 * T * T + T ** 3 / 545868 - T ** 4 / 113065000;
    const M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T * T + T ** 3 / 24490000;
    const Mp = 134.9633964 + 477198.8675055 * T + 0.0087414 * T * T + T ** 3 / 69699 - T ** 4 / 14712000;
    const F = 93.2720950 + 483202.0175233 * T - 0.0036539 * T * T - T ** 3 / 3526000 + T ** 4 / 863310000;
    const E = 1 - 0.002516 * T - 0.0000074 * T * T;
    const lon = Lp + 6.288774 * s(Mp) + 1.274027 * s(2 * Dm - Mp) + 0.658314 * s(2 * Dm) + 0.213618 * s(2 * Mp) - 0.185116 * E * s(M) - 0.114332 * s(2 * F)
      + 0.058793 * s(2 * Dm - 2 * Mp) + 0.057066 * E * s(2 * Dm - M - Mp) + 0.053322 * s(2 * Dm + Mp) + 0.045758 * E * s(2 * Dm - M) - 0.040923 * E * s(M - Mp)
      - 0.034720 * s(Dm) - 0.030383 * E * s(M + Mp) + 0.015327 * s(2 * Dm - 2 * F) - 0.012528 * s(Mp + 2 * F) + 0.010980 * s(Mp - 2 * F) + 0.010675 * s(4 * Dm - Mp)
      + 0.010034 * s(3 * Mp) + 0.008548 * s(4 * Dm - 2 * Mp);
    const lat = 5.128122 * s(F) + 0.280602 * s(Mp + F) + 0.277693 * s(Mp - F) + 0.173237 * s(2 * Dm - F) + 0.055413 * s(2 * Dm - Mp + F) + 0.046271 * s(2 * Dm - Mp - F)
      + 0.032573 * s(2 * Dm + F) + 0.017198 * s(2 * Mp + F) + 0.009266 * s(2 * Dm + Mp - F) + 0.008822 * s(2 * Mp - F);
    const km = 385000.56 - 20905.355 * c(Mp) - 3699.111 * c(2 * Dm - Mp) - 2955.968 * c(2 * Dm) - 569.925 * c(2 * Mp) + 48.888 * E * c(M) - 3.149 * c(2 * F)
      + 246.158 * c(2 * Dm - 2 * Mp) - 152.138 * E * c(2 * Dm - M - Mp) - 170.733 * c(2 * Dm + Mp) - 204.586 * E * c(2 * Dm - M) - 129.620 * E * c(M - Mp) + 108.743 * c(Dm);
    return { lon: wrapDeg(lon) * D, lat: lat * D, km };
  }

  // ================= stars: straight-line space motion =================
  // s = { ra, dec (rad, J2000), pmra (″/yr, μα·cos δ), pmdec (″/yr), plx (″, may be 0), rv (km/s), mag }
  // returns the star at decimal year `year`: { dir (unit, GCRS), dist (pc or null), mag }
  function starAt(s, year) {
    const dt = year - 2000, ca = Math.cos(s.ra), sa = Math.sin(s.ra), cd = Math.cos(s.dec), sd = Math.sin(s.dec);
    const u = [cd * ca, cd * sa, sd], ea = [-sa, ca, 0], ed = [-sd * ca, -sd * sa, cd];
    if (!(s.plx > 0.0005)) {                                       // no usable distance: move it across the sky only
      const ma = (s.pmra || 0) * AS * dt, md = (s.pmdec || 0) * AS * dt;
      return { dir: norm([u[0] + ea[0] * ma + ed[0] * md, u[1] + ea[1] * ma + ed[1] * md, u[2] + ea[2] * ma + ed[2] * md]), dist: null, mag: s.mag };
    }
    const r = PC_AU / s.plx;                                       // AU
    const vt = 4.740470446 / s.plx;                                // km/s per ″/yr of proper motion at this distance
    const v = [0, 1, 2].map(i => ((s.pmra || 0) * vt * ea[i] + (s.pmdec || 0) * vt * ed[i] + (s.rv || 0) * u[i]) * KMS_TO_AUYR);
    const p = [u[0] * r + v[0] * dt, u[1] * r + v[1] * dt, u[2] * r + v[2] * dt], d = Math.hypot(p[0], p[1], p[2]);
    return { dir: [p[0] / d, p[1] / d, p[2] / d], dist: d / PC_AU, mag: s.mag + 5 * Math.log10(d / r) };
  }
  // when a star is (or was) closest to the Sun: { year, distPc, mag }
  function closestApproach(s) {
    if (!(s.plx > 0.0005)) return null;
    const r = PC_AU / s.plx, vt = 4.740470446 / s.plx, vtan = Math.hypot(s.pmra || 0, s.pmdec || 0) * vt, vr = s.rv || 0, v2 = vtan * vtan + vr * vr;
    if (!v2) return null;
    const tSec = -(r * AU_KM) * vr / v2, year = 2000 + tSec / (365.25 * 86400);
    const at = starAt(s, year); return { year, distPc: at.dist, mag: at.mag };
  }

  // ================= one observer =================
  // place = { lat, lon (degrees, east +), elevM }; returns a context that turns GCRS directions into the local sky
  function observer(place, jdUt) {
    const jdTT = ttOfUt(jdUt), year = yearOfJd(jdTT), valid = Math.abs(year - 2000) <= PREC_LIMIT;
    const F = valid ? precessionFrame(year) : precessionFrame(Math.sign(year - 2000) * PREC_LIMIT + 2000);
    const sig = valid ? cioAt(year) : null, eps2 = sig ? cross(F.n, sig) : null, th = era(jdUt);
    const lat = place.lat * D, lon = (place.lon || 0) * D, sl = Math.sin(lat), cl = Math.cos(lat);
    // apparent altitude: Bennett's refraction for the standard atmosphere
    const refract = h => { const hd = h / D; return hd < -1.5 ? 0 : (1.02 / Math.tan((hd + 10.3 / (hd + 5.11)) * D)) / 60 * D; };
    function local(v) {                                            // v: unit vector GCRS (from the observer)
      if (!sig) return null;
      const x = dot(v, sig), y = dot(v, eps2), z = dot(v, F.n), dec = Math.asin(Math.max(-1, Math.min(1, z))), H = th + lon - Math.atan2(y, x);
      const sh = sl * Math.sin(dec) + cl * Math.cos(dec) * Math.cos(H), h = Math.asin(Math.max(-1, Math.min(1, sh)));
      const az = wrap(Math.atan2(-Math.cos(dec) * Math.sin(H), Math.sin(dec) * cl - Math.cos(dec) * sl * Math.cos(H)));
      const ra = wrap(Math.atan2(dot(v, F.m), dot(v, F.q)));
      return { alt: (h + refract(h)) / D, altGeo: h / D, az: az / D, ra: ra / D, dec: dec / D, ha: wrap(H) / D };
    }
    return { jdUt, jdTT, year, valid, frame: F, local, eclToDate: (lam, bet) => {
      const cb = Math.cos(bet), ekq = cross(F.k, F.q);
      return [cb * Math.cos(lam) * F.q[0] + cb * Math.sin(lam) * ekq[0] + Math.sin(bet) * F.k[0], cb * Math.cos(lam) * F.q[1] + cb * Math.sin(lam) * ekq[1] + Math.sin(bet) * F.k[1],
        cb * Math.cos(lam) * F.q[2] + cb * Math.sin(lam) * ekq[2] + Math.sin(bet) * F.k[2]];
    } };
  }

  // a body seen from the Earth: { dir (GCRS unit), distAU, phaseDeg, illum, mag }
  function geocentric(id, jdTT) {
    if (id === 'moon') return null;
    const E = helio('earth', jdTT);
    let P = helio(id, jdTT), d = Math.hypot(P[0] - E[0], P[1] - E[1], P[2] - E[2]);
    if (id !== 'sun') { P = helio(id, jdTT - d / C_AU_DAY); d = Math.hypot(P[0] - E[0], P[1] - E[1], P[2] - E[2]); }
    const v = [P[0] - E[0], P[1] - E[1], P[2] - E[2]], dir = [v[0] / d, v[1] / d, v[2] / d];
    if (id === 'sun') return { dir, distAU: d, mag: -26.74, phaseDeg: 0, illum: 1 };
    const r = Math.hypot(P[0], P[1], P[2]), R = Math.hypot(E[0], E[1], E[2]);
    const i = Math.acos(Math.max(-1, Math.min(1, (r * r + d * d - R * R) / (2 * r * d)))) / D;
    return { dir, distAU: d, helioAU: r, phaseDeg: i, illum: (1 + Math.cos(i * D)) / 2, mag: magOf(id, r, d, i, dir) };
  }
  // apparent magnitude of a planet r AU from the Sun, d AU from the viewer, at phase angle i (deg); Mallama & Hilton 2018 (as in
  // the Astronomical Almanac). dir = viewer-to-planet unit vector, used for Saturn's rings. Moons: H from JPL, a plain 0.02 mag/deg phase law.
  const H_MOON = { earth: -3.99, moon: 0.21, phobos: 11.8, deimos: 12.89, io: -1.68, europa: -1.41, ganymede: -2.09, callisto: -1.05, titan: -1.28 };
  function magOf(id, r, d, i, dir) {
    const l = 5 * Math.log10(r * d);
    let mag;
    switch (id) {
      case 'mercury': mag = -0.42 + l + 0.0380 * i - 0.000273 * i * i + 0.000002 * i ** 3; break;
      case 'venus': mag = -4.40 + l + 0.0009 * i + 0.000239 * i * i - 0.00000065 * i ** 3; break;
      case 'mars': mag = -1.52 + l + 0.016 * i; break;
      case 'jupiter': mag = -9.40 + l + 0.005 * i; break;
      case 'saturn': {                                             // the rings: B = the Earth's height above the ring plane (IAU pole 40.589°, 83.537°)
        const pr = 40.589 * D, pd = 83.537 * D, pole = [Math.cos(pd) * Math.cos(pr), Math.cos(pd) * Math.sin(pr), Math.sin(pd)];
        const sinB = Math.abs(dot(dir, pole)); mag = -8.88 + l + 0.044 * i - 2.60 * sinB + 1.25 * sinB * sinB; break;
      }
      case 'uranus': mag = -7.19 + l; break;
      case 'neptune': mag = -6.87 + l; break;
      default: mag = (H_MOON[id] ?? 5) + l + 0.02 * i;
    }
    return mag;
  }

  // ================= standing on another world =================
  // Each world's spin axis and prime meridian from the IAU Working Group on Cartographic Coordinates and Rotational Elements
  // (Archinal et al. 2011), main terms only: pole [α0, dα/century, δ0, dδ/century] (deg), W = [W0, deg/day] from J2000 TT.
  // Moons locked to their planet keep longitude 0 facing it, so a moon's place in its orbit comes from its own W: good to about
  // a degree, which is why skies from moons are labelled an estimate. R = mean radius (km), a = mean orbit radius (km).
  const WORLDS = {
    mercury: { pole: [281.0097, -0.0328, 61.4143, -0.0049], W: [329.5469, 6.1385025], R: 2439.7 },
    venus: { pole: [272.76, 0, 67.16, 0], W: [160.20, -1.4813688], R: 6051.8 },
    earth: { pole: [0, -0.641, 90, -0.557], W: [190.147, 360.9856235], R: 6371.0 },
    moon: { parent: 'earth', pole: [269.9949, 0.0031, 66.5392, 0.0130], W: [38.3213, 13.17635815], R: 1737.4, a: 384400 },
    mars: { pole: [317.68143, -0.1061, 52.88650, -0.0609], W: [176.630, 350.89198226], R: 3389.5, air: 'mars' },
    phobos: { parent: 'mars', pole: [317.68, -0.108, 52.90, -0.061], W: [35.06, 1128.8445850], R: 11.1, a: 9376 },
    deimos: { parent: 'mars', pole: [316.65, -0.108, 53.52, -0.061], W: [79.41, 285.1618970], R: 6.2, a: 23463 },
    jupiter: { pole: [268.056595, -0.006499, 64.495303, 0.002413], W: [284.95, 870.5360000], R: 69911, rings: false },
    io: { parent: 'jupiter', pole: [268.05, -0.009, 64.50, 0.003], W: [200.39, 203.4889538], R: 1821.6, a: 421700 },
    europa: { parent: 'jupiter', pole: [268.08, -0.009, 64.51, 0.003], W: [36.022, 101.3747235], R: 1560.8, a: 671100 },
    ganymede: { parent: 'jupiter', pole: [268.20, -0.009, 64.57, 0.003], W: [44.064, 50.3176081], R: 2634.1, a: 1070400 },
    callisto: { parent: 'jupiter', pole: [268.72, -0.009, 64.83, 0.003], W: [259.51, 21.5710715], R: 2410.3, a: 1882700 },
    saturn: { pole: [40.589, -0.036, 83.537, -0.004], W: [38.90, 810.7939024], R: 58232, rings: [74500, 136780] },
    titan: { parent: 'saturn', pole: [39.4827, 0, 83.4279, 0], W: [186.5855, 22.5769768], R: 2574.7, a: 1221870, air: 'titan' },
    uranus: { pole: [257.311, 0, -15.175, 0], W: [203.81, -501.1600928], R: 25362 },
    neptune: { pole: [299.36, 0, 43.46, 0], W: [253.18, 536.3128492], R: 24622 },
    sun: { R: 695700 },
  };
  const FAMILY = { earth: ['moon'], mars: ['phobos', 'deimos'], jupiter: ['io', 'europa', 'ganymede', 'callisto'], saturn: ['titan'] };
  // the body's axes at jdTT: P = north pole, Q = node of its equator on the Earth's, PQ = P × Q, w = prime meridian angle from Q (rad)
  function bodyFrame(id, jdTT) {
    const b = WORLDS[id], d = jdTT - J2000, T = d / 36525, a0 = (b.pole[0] + b.pole[1] * T) * D, d0 = (b.pole[2] + b.pole[3] * T) * D;
    const P = [Math.cos(d0) * Math.cos(a0), Math.cos(d0) * Math.sin(a0), Math.sin(d0)], Q = [-Math.sin(a0), Math.cos(a0), 0];
    return { P, Q, PQ: cross(P, Q), w: wrap((b.W[0] + b.W[1] * d) * D) };
  }
  // unit vector (GCRS) from the body's centre to latitude, east longitude (deg) on it
  function surface(f, lat, lon) {
    const a = f.w + lon * D, cl = Math.cos(lat * D), s = Math.sin(lat * D);
    return [0, 1, 2].map(i => cl * (Math.cos(a) * f.Q[i] + Math.sin(a) * f.PQ[i]) + s * f.P[i]);
  }
  // the Moon's geocentric position (GCRS, AU)
  function moonGcrs(jdTT) {
    const y = Math.max(2000 - PREC_LIMIT, Math.min(2000 + PREC_LIMIT, yearOfJd(jdTT))), F = precessionFrame(y), m = moonEclOfDate(jdTT);
    const ekq = cross(F.k, F.q), cb = Math.cos(m.lat), r = m.km / AU_KM;
    return [0, 1, 2].map(i => r * (cb * Math.cos(m.lon) * F.q[i] + cb * Math.sin(m.lon) * ekq[i] + Math.sin(m.lat) * F.k[i]));
  }
  // heliocentric position (GCRS, AU) of any body in WORLDS
  function worldPos(id, jdTT) {
    if (id === 'sun' || EL[id]) return helio(id, jdTT);
    const b = WORLDS[id], P = helio(b.parent, jdTT);
    if (id === 'moon') { const m = moonGcrs(jdTT); return [P[0] + m[0], P[1] + m[1], P[2] + m[2]]; }
    const u = surface(bodyFrame(id, jdTT), 0, 0), k = b.a / AU_KM;                  // the planet lies at the moon's longitude 0
    return [P[0] - u[0] * k, P[1] - u[1] * k, P[2] - u[2] * k];
  }
  // length of the day (sunrise to sunrise) on a world, in Earth days
  function solarDay(id) {
    const b = WORLDS[id], sid = 360 / b.W[1], host = b.parent || id, yr = id === 'moon' ? 365.25636 : 365.25636 * Math.pow(EL[host][0][0], 1.5);
    return 1 / (1 / sid - 1 / yr);
  }
  // The sky from a place on another world. place = { lat, lon (east +) }. Returns the local axes (GCRS unit vectors), a local()
  // converter like observer()'s, the local solar time, and every body that can be placed: Sun, planets, Earth and the moons of
  // the observer's own planet, with angular radius (deg), lit fraction and magnitude.
  function worldSky(id, place, jdUt) {
    const jdTT = ttOfUt(jdUt), year = yearOfJd(jdTT), b = WORLDS[id], f = bodyFrame(id, jdTT);
    const up = surface(f, place.lat, place.lon), east = norm(cross(f.P, up)), north = cross(up, east);
    const C = worldPos(id, jdTT), O = [0, 1, 2].map(i => C[i] + up[i] * b.R / AU_KM);
    const local = v => ({ alt: Math.asin(Math.max(-1, Math.min(1, dot(v, up)))) / D, az: wrapDeg(Math.atan2(dot(v, east), dot(v, north)) / D) });
    const host = b.parent || id, ids = ['sun', 'mercury', 'venus', 'earth', 'moon', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', ...(FAMILY[host] || [])];
    const bodies = [];
    for (const k of new Set(ids)) {
      if (k === id) continue;
      const P = worldPos(k, jdTT), v = [P[0] - O[0], P[1] - O[1], P[2] - O[2]], d = Math.hypot(v[0], v[1], v[2]), dir = [v[0] / d, v[1] / d, v[2] / d];
      const radius = Math.asin(Math.min(1, WORLDS[k].R / (d * AU_KM))) / D, r = Math.hypot(P[0], P[1], P[2]), l = local(dir);
      if (k === 'sun') { bodies.push({ id: k, ...l, dir, distAU: d, radius, mag: -26.74 + 5 * Math.log10(d), illum: 1 }); continue; }
      const i = Math.acos(Math.max(-1, Math.min(1, -dot(P, [-v[0], -v[1], -v[2]]) / (r * d)))) / D;
      bodies.push({ id: k, ...l, dir, distAU: d, radius, phaseDeg: i, illum: (1 + Math.cos(i * D)) / 2, mag: magOf(k, r, d, i, dir) });
    }
    const sun = bodies[0], m = surface(f, 0, place.lon), e = cross(f.P, m);
    const ha = Math.atan2(-dot(sun.dir, e), dot(sun.dir, m)) / D, solarHours = ((12 + ha / 15) % 24 + 24) % 24;
    return { id, jdUt, jdTT, year, up, east, north, pole: f.P, local, bodies, sunAlt: sun.alt, solarHours, solarDay: solarDay(id), helioAU: Math.hypot(C[0], C[1], C[2]) };
  }

  // Everything in one sky: the Sun, the Moon, the planets (where they can be placed) and any stars passed in.
  // opts: { stars: [catalogue entries], minAlt (deg, default -90) }
  function sky(place, jdUt, opts = {}) {
    const o = observer(place, jdUt), conf = confidence(o.year), out = { jdUt, year: o.year, deltaT: deltaT(o.year), confidence: conf, valid: o.valid, bodies: [], stars: [] };
    const minAlt = opts.minAlt == null ? -90 : opts.minAlt, planetsOk = Math.abs(o.year - 2000) <= 15000;
    if (o.valid) {
      const sun = geocentric('sun', o.jdTT), ls = o.local(sun.dir);
      out.bodies.push({ id: 'sun', name: 'Sun', ...ls, mag: -26.74, distAU: sun.distAU, dir: sun.dir });
      out.sunAlt = ls.alt;
      const m = moonEclOfDate(o.jdTT), mv = o.eclToDate(m.lon, m.lat), lm = o.local(mv);
      const par = Math.asin(6378.14 / m.km) * Math.cos(lm.altGeo * D) / D;   // seen from the ground, not the Earth's centre: up to ~1° lower
      lm.altGeo -= par; lm.alt -= par;
      const elong = Math.acos(Math.max(-1, Math.min(1, dot(mv, sun.dir)))), illum = (1 - Math.cos(elong)) / 2, psi = 180 - elong / D;
      const sunLon = Math.atan2(dot(sun.dir, cross(o.frame.k, o.frame.q)), dot(sun.dir, o.frame.q));
      out.bodies.push({ id: 'moon', name: 'Moon', ...lm, km: m.km, dir: mv, illum, waxing: wrap(m.lon - sunLon) < Math.PI, mag: -12.73 + 0.026 * psi + 4e-9 * psi ** 4 });
      if (planetsOk) for (const id of PLANETS) {
        const g = geocentric(id, o.jdTT), l = o.local(g.dir);
        out.bodies.push({ id, name: NAMES[id], ...l, mag: g.mag, distAU: g.distAU, phaseDeg: g.phaseDeg, illum: g.illum, dir: g.dir });
      }
    }
    if (opts.stars) for (const s of opts.stars) {
      const st = starAt(s, o.year), l = o.local(st.dir);
      if (l && l.alt < minAlt) continue;
      out.stars.push({ ...s, ...l, dir: st.dir, distPc: st.dist, magNow: st.mag });
    }
    out.bodies = out.bodies.filter(b => b.alt >= minAlt);
    return out;
  }

  // rise, transit and set of one body (by id or a star entry) over the 24 h after jdUt; times are JD (UT). h0 = horizon in degrees.
  function riseSet(place, jdUt, target, h0) {
    const altAt = jd => {
      const o = observer(place, jd);
      if (typeof target === 'object') return o.local(starAt(target, o.year).dir).alt;
      if (target === 'moon') { const m = moonEclOfDate(o.jdTT); return o.local(o.eclToDate(m.lon, m.lat)).alt; }
      return o.local(geocentric(target, o.jdTT).dir).alt;
    };
    const lvl = h0 != null ? h0 : target === 'sun' ? -0.833 : target === 'moon' ? 0.125 : -0.5667;
    const step = 1 / 48, res = { rise: null, set: null, transit: null, transitAlt: -90 };
    let prev = altAt(jdUt);
    for (let k = 1; k <= 48; k++) {
      const t = jdUt + k * step, a = altAt(t);
      if ((prev - lvl) * (a - lvl) < 0) {
        let lo = t - step, hi = t, flo = prev - lvl;
        for (let j = 0; j < 20; j++) { const mid = (lo + hi) / 2, fm = altAt(mid) - lvl; if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid; }
        if (a > prev) { if (res.rise == null) res.rise = (lo + hi) / 2; } else if (res.set == null) res.set = (lo + hi) / 2;
      }
      if (a > res.transitAlt) { res.transitAlt = a; res.transit = t; }
      prev = a;
    }
    return res;
  }

  // angle between two unit vectors, degrees
  const sepDeg = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) / D;
  // compass word for an azimuth
  const compass = az => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(wrapDeg(az) / 45) % 8];

  return { D, J2000, AU_KM, PC_AU, PREC_LIMIT, PLANETS, NAMES, jdFromMs, msFromJd, jdFromCal, calFromJd, yearOfJd, jdOfYear, yearLabel, deltaT, ttOfUt, confidence,
    eclipticPole, equatorPole, precessionFrame, cioAt, era, heliocentricEcl, helio, eclToGcrs, gcrsToEcl, moonEclOfDate, starAt, closestApproach,
    observer, geocentric, magOf, sky, riseSet, sepDeg, compass, dot, cross, norm, WORLDS, FAMILY, bodyFrame, surface, worldPos, solarDay, worldSky };
});
