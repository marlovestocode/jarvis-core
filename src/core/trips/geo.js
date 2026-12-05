'use strict';
// Pure geometry for the trip planner: distance, bearing, cumulative length, sampling along a line, Google polyline encoding,
// simplification and bounding box. A point is { lat, lon } in degrees; distances are kilometres. No I/O.

const R_KM = 6371;
const rad = d => d * Math.PI / 180;
const deg = r => r * 180 / Math.PI;

/** Great-circle distance in km (haversine). */
function distKm(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, 0 (north) to 360, clockwise. */
function bearingDeg(a, b) {
  const p1 = rad(a.lat), p2 = rad(b.lat), dLon = rad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dLon);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Running length in km at each point; cum[0] is 0. */
function cumulative(points) {
  const cum = new Array(points.length);
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    if (i) total += distKm(points[i - 1], points[i]);
    cum[i] = total;
  }
  return cum;
}

/** The point km along the line (cum from cumulative()); clamps to the ends. Interpolates linearly inside a segment. */
function pointAt(points, cum, km) {
  if (!points.length) return null;
  if (km <= 0 || points.length === 1) return { lat: points[0].lat, lon: points[0].lon };
  const last = points.length - 1;
  if (km >= cum[last]) return { lat: points[last].lat, lon: points[last].lon };
  let lo = 0, hi = last;   // largest i with cum[i] <= km
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= km) lo = mid; else hi = mid; }
  const span = cum[hi] - cum[lo];
  const f = span > 0 ? (km - cum[lo]) / span : 0;
  return { lat: points[lo].lat + (points[hi].lat - points[lo].lat) * f, lon: points[lo].lon + (points[hi].lon - points[lo].lon) * f };
}

/** Points every everyKm along the line, both ends included, each tagged with its km from the start. */
function sample(points, everyKm) {
  if (!points.length) return [];
  const cum = cumulative(points), total = cum[cum.length - 1];
  const out = [{ ...pointAt(points, cum, 0), km: 0 }];
  if (points.length === 1) return out;
  if (everyKm > 0) for (let km = everyKm; km < total - 1e-9; km += everyKm) out.push({ ...pointAt(points, cum, km), km });
  out.push({ lat: points[points.length - 1].lat, lon: points[points.length - 1].lon, km: total });
  return out;
}

function encodeValue(v) {
  let n = v < 0 ? ~(v << 1) : v << 1, s = '';
  while (n >= 0x20) { s += String.fromCharCode((0x20 | (n & 0x1f)) + 63); n >>= 5; }
  return s + String.fromCharCode(n + 63);
}

/** Google's encoded polyline algorithm. precision is the number of decimal digits kept (5 for Google, 6 for some providers). */
function encodePolyline(points, precision = 5) {
  const f = 10 ** precision;
  let out = '', pLat = 0, pLon = 0;
  for (const p of points) {
    const lat = Math.round(p.lat * f), lon = Math.round(p.lon * f);
    out += encodeValue(lat - pLat) + encodeValue(lon - pLon);
    pLat = lat; pLon = lon;
  }
  return out;
}

// Distance from p to segment a-b on a local flat projection (x scaled by cos of the mean latitude), in degrees. Only used to rank points.
function segDev(p, a, b) {
  const k = Math.cos(rad((a.lat + b.lat) / 2));
  const ax = a.lon * k, ay = a.lat, bx = b.lon * k, by = b.lat, px = p.lon * k, py = p.lat;
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * At most maxPoints points, both ends kept. Douglas-Peucker order: the point farthest from the current chord is added first, so the
 * kept points are always the ones that matter most to the shape. Returns a copy of the input when it already fits.
 */
function simplify(points, maxPoints) {
  const n = points.length;
  if (n <= 2 || n <= maxPoints) return points.slice();
  const cap = Math.max(2, Math.floor(maxPoints));
  const keep = new Set([0, n - 1]);
  const far = (i, j) => {   // farthest interior point of the span i..j
    let best = -1, dev = -1;
    for (let k = i + 1; k < j; k++) { const d = segDev(points[k], points[i], points[j]); if (d > dev) { dev = d; best = k; } }
    return best < 0 ? null : { i, j, k: best, dev };
  };
  const spans = [far(0, n - 1)].filter(Boolean);
  while (keep.size < cap && spans.length) {
    let bi = 0;
    for (let s = 1; s < spans.length; s++) if (spans[s].dev > spans[bi].dev) bi = s;
    const { i, j, k } = spans.splice(bi, 1)[0];
    keep.add(k);
    for (const sp of [far(i, k), far(k, j)]) if (sp) spans.push(sp);
  }
  return [...keep].sort((a, b) => a - b).map(i => points[i]);
}

/** Bounding box { s, w, n, e }. Not antimeridian-aware: a trip route does not need it. */
function bbox(points) {
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const p of points) {
    if (p.lat < s) s = p.lat;
    if (p.lat > n) n = p.lat;
    if (p.lon < w) w = p.lon;
    if (p.lon > e) e = p.lon;
  }
  return { s, w, n, e };
}

module.exports = { distKm, bearingDeg, cumulative, pointAt, sample, encodePolyline, simplify, bbox };
