// The maths of map drawing (plan 21; spec: jarvis-desktop docs/superpowers/specs/2026-12-01-map-drawing-design.md "geo.js"). Pure: no network, no clock, no state.
//
// Rules this file keeps:
//   - one great-circle distance: Earth radius 6371.0088 km, the same constant and formula as the wallpaper's PlaceSpot.haversineKm, and km * 0.621371 for miles, the factor the
//     wallpaper's fmtDistance uses. The tag on the globe and the spoken answer are built from these two, so a number near a rounding edge is never spoken one way and shown another.
//     (query.js haversineMi uses 3958.8 miles and differs by up to 0.12 mi; the questions code keeps it and never meets this.)
//   - points are [lat, lon] pairs in degrees; every longitude this file returns is in [-180, 180)
const R_KM = 6371.0088;
const MI_PER_KM = 0.621371;
const RAD = Math.PI / 180;
const NEAR_ANTIPODE_DEG = 179;          // an arc of more than this gets a middle point, so the page never has to choose a side

const kmToMi = km => km * MI_PER_KM;
const wrapLon = lon => ((((lon + 180) % 360) + 360) % 360) - 180;

// the same formula as the wallpaper's PlaceSpot.haversineKm, digit for digit
function haversineKm(lat1, lon1, lat2, lon2) {
  const dLa = (lat2 - lat1) * RAD, dLo = (lon2 - lon1) * RAD;
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLo / 2) ** 2;
  return R_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// the number as the tag shows it: nearest 1 below 1,000, nearest 10 from 1,000 up (a tag must not pretend to be exact)
const roundDistance = v => (v >= 1000 ? Math.round(v / 10) * 10 : Math.round(v));
// "344 km" or "213 mi": km is always the distance in km; miles asks for the converted figure
function fmtDistance(km, miles) {
  const r = roundDistance(miles ? kmToMi(km) : km);
  return r.toLocaleString('en-US') + (miles ? ' mi' : ' km');
}

// n points on the circle of radius km round (lat, lon): bearings i * 360 / n from north, the spherical destination formula. Not closed: the last point is not the first.
function circlePoints(lat, lon, km, n = 64) {
  const d = km / R_KM, la = lat * RAD, lo = lon * RAD, out = [];
  const sinLa = Math.sin(la), cosLa = Math.cos(la), sinD = Math.sin(d), cosD = Math.cos(d);
  for (let i = 0; i < n; i++) {
    const b = (i * 360 / n) * RAD;
    const la2 = Math.asin(Math.min(1, Math.max(-1, sinLa * cosD + cosLa * sinD * Math.cos(b))));
    const lo2 = lo + Math.atan2(Math.sin(b) * sinD * cosLa, cosD - sinLa * Math.sin(la2));
    out.push([la2 / RAD, wrapLon(lo2 / RAD)]);
  }
  return out;
}

const toVec = ([lat, lon]) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];
const fromVec = ([x, y, z]) => [Math.asin(Math.min(1, Math.max(-1, z / Math.hypot(x, y, z)))) / RAD, wrapLon(Math.atan2(y, x) / RAD)];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// [a, b] for two [lat, lon] points; [a, m, b] when they are more than 179 degrees apart, where m is the middle of the short way (for exact antipodes, a point 90 degrees from both
// on the meridian of a). The page draws each consecutive pair the short way, so a line across 180 or over a pole needs nothing more.
function arcPoints(a, b) {
  const deg = haversineKm(a[0], a[1], b[0], b[1]) / R_KM / RAD;
  if (deg <= NEAR_ANTIPODE_DEG) return [a, b];
  const va = toVec(a), vb = toVec(b), sum = [va[0] + vb[0], va[1] + vb[1], va[2] + vb[2]];
  let mid = sum;
  if (Math.hypot(...sum) < 1e-9) {          // exact antipodes: any point 90 degrees from a will do
    mid = cross(va, [0, 0, 1]);
    if (Math.hypot(...mid) < 1e-9) mid = cross(va, [1, 0, 0]);
  }
  return [a, fromVec(mid), b];
}

module.exports = { haversineKm, kmToMi, fmtDistance, roundDistance, circlePoints, arcPoints, R_KM, MI_PER_KM };
