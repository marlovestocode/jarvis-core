'use strict';
// The route as one distance axis: km along the route for any index or place, the point and heading at a km. The route's own length
// (what the routing provider reports) is the axis length; the polyline's geometric length is scaled to match it. Pure.
const { distKm, bearingDeg, cumulative, pointAt } = require('../geo');

// Parameter t (0 to 1) of the closest spot to c on segment a-b, on a local flat projection.
function segT(a, b, c) {
  const k = Math.cos((a.lat + b.lat) / 2 * Math.PI / 180);
  const dx = (b.lon - a.lon) * k, dy = b.lat - a.lat, len2 = dx * dx + dy * dy;
  return len2 ? Math.max(0, Math.min(1, (((c.lon - a.lon) * k) * dx + (c.lat - a.lat) * dy) / len2)) : 0;
}

function routeAxis(route) {
  const points = route.points || [];
  const cum = cumulative(points);
  const geo = cum.length ? cum[cum.length - 1] : 0;
  const totalKm = Number.isFinite(route.lengthKm) && route.lengthKm > 0 ? route.lengthKm : geo;
  const scale = geo > 0 ? totalKm / geo : 1;
  const kmAtIdx = i => (cum.length ? cum[Math.max(0, Math.min(cum.length - 1, Math.round(i)))] * scale : 0);
  const pointAtKm = km => (points.length ? pointAt(points, cum, Math.max(0, Math.min(totalKm, km)) / scale) : null);

  /** { km, offKm }: where along the route a place is closest, and how far off the route it sits (one way). */
  function project(c) {
    if (!points.length) return { km: 0, offKm: Infinity };
    let bi = 0, bd = Infinity;
    for (let i = 0; i < points.length; i++) { const d = distKm(points[i], c); if (d < bd) { bd = d; bi = i; } }
    let km = cum[bi], off = bd;
    for (const [a, b] of [[bi - 1, bi], [bi, bi + 1]]) {
      if (a < 0 || b >= points.length) continue;
      const t = segT(points[a], points[b], c);
      const at = { lat: points[a].lat + (points[b].lat - points[a].lat) * t, lon: points[a].lon + (points[b].lon - points[a].lon) * t };
      const d = distKm(at, c);
      if (d < off) { off = d; km = cum[a] + (cum[b] - cum[a]) * t; }
    }
    return { km: km * scale, offKm: off };
  }

  /** Compass heading of travel at km (looks 1 km each way). */
  function headingAt(km) {
    const a = pointAtKm(km - 1), b = pointAtKm(km + 1);
    return a && b ? bearingDeg(a, b) : null;
  }

  return { totalKm, kmAtIdx, pointAtKm, project, headingAt };
}

module.exports = { routeAxis };
