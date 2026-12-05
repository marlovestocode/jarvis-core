'use strict';
// Sun position from the NOAA solar position algorithm (the low-precision form of the NOAA Solar Calculator spreadsheet; good to a
// fraction of a degree). Elevation is the geometric angle above the horizon, with no refraction. Azimuth is clockwise from north.
// Pure: no I/O, no clock.

const rad = d => d * Math.PI / 180;
const deg = r => r * 180 / Math.PI;
const mod = (x, m) => ((x % m) + m) % m;

/** { elevation, azimuth } in degrees for epoch ms at lat/lon (degrees, east positive). */
function sunPosition(ms, lat, lon) {
  const jd = ms / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;
  const L0 = mod(280.46646 + T * (36000.76983 + T * 0.0003032), 360);
  const M = mod(357.52911 + T * (35999.05029 - 0.0001537 * T), 360);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const Mr = rad(M);
  const C = Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) + Math.sin(3 * Mr) * 0.000289;
  const omega = 125.04 - 1934.136 * T;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(rad(omega));
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(rad(omega));
  const decl = Math.asin(Math.sin(rad(eps)) * Math.sin(rad(lambda)));
  const y = Math.tan(rad(eps) / 2) ** 2;
  const L0r = rad(L0);
  const eqTime = 4 * deg(y * Math.sin(2 * L0r) - 2 * e * Math.sin(Mr) + 4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r)
    - 0.5 * y * y * Math.sin(4 * L0r) - 1.25 * e * e * Math.sin(2 * Mr));   // minutes
  const utcMin = mod(ms, 86400000) / 60000;
  const trueSolar = mod(utcMin + eqTime + 4 * lon, 1440);
  let ha = trueSolar / 4 - 180;
  if (ha < -180) ha += 360;
  const latr = rad(lat), har = rad(ha);
  const cosZen = Math.max(-1, Math.min(1, Math.sin(latr) * Math.sin(decl) + Math.cos(latr) * Math.cos(decl) * Math.cos(har)));
  const zen = Math.acos(cosZen);
  const sinZen = Math.sin(zen);
  let azimuth = 0;
  if (sinZen > 1e-9 && Math.abs(Math.cos(latr)) > 1e-9) {
    const a = deg(Math.acos(Math.max(-1, Math.min(1, (Math.sin(latr) * cosZen - Math.sin(decl)) / (Math.cos(latr) * sinZen)))));
    azimuth = ha > 0 ? mod(a + 180, 360) : mod(540 - a, 360);
  }
  return { elevation: 90 - deg(zen), azimuth };
}

/** True when the sun is more than 6 degrees below the horizon (past civil twilight). */
function isDark(ms, lat, lon) { return sunPosition(ms, lat, lon).elevation < -6; }

module.exports = { sunPosition, isDark };
