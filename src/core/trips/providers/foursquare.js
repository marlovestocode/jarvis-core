'use strict';
// Foursquare Places for the trip planner, optional (owner OK 2026-12-06, host places-api.foursquare.com): rated food stops along the
// route, for when Google Places is not set or refuses. Needs FOURSQUARE_API_KEY (a Service API key); without one createFoursquare
// returns null. Foursquare has no search-along-a-route, so it searches near a few points spread over the route the caller passes,
// which is the route minus its first 5 km (home is never sent). It has no pump prices, so 'gas' asks nothing and returns [].
// The key rides in a header, never the URL. Every call takes one 'foursquare' quota first (see store.js LIMITS); over it, code QUOTA.
const { makeErrors } = require('./errors');

const BASE = 'https://places-api.foursquare.com/places/search';
const VERSION = '2025-06-17';
const SOURCE = 'maps';
const TTL_MS = 6 * 60 * 60 * 1000;   // restaurants do not move; each fresh call spends monthly quota
const SPOTS = 3;                     // searches per route: at 1/4, 1/2 and 3/4 of the way
const RADIUS_M = 8000;
const FIELDS = 'fsq_place_id,name,latitude,longitude,rating';

const num = v => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

// One result: Foursquare rates 0 to 10; the planner's ratings are 5-star (Google's), so it is halved.
function parsePlace(p) {
  const lat = num(p.latitude ?? p.geocodes?.main?.latitude), lon = num(p.longitude ?? p.geocodes?.main?.longitude);
  if (lat === null || lon === null || !p.name) return null;
  const out = { name: String(p.name), lat, lon };
  const r = num(p.rating);
  if (r !== null) out.rating = Math.round(r * 5) / 10;
  return out;
}

function createFoursquare({ fetcher, key, quota }) {
  if (!key) return null;
  if (!fetcher) throw new TypeError('createFoursquare needs a fetcher');
  if (!quota || typeof quota.take !== 'function') throw new TypeError('createFoursquare needs a quota with take(name)');
  const { fail, mapError } = makeErrors({
    label: 'Foursquare', secrets: [key],
    messages: { QUOTA: 'Foursquare monthly limit reached', KEY: 'Foursquare key missing or refused' },
  });

  async function near(p) {
    if (!quota.take('foursquare')) throw fail('QUOTA');
    const url = `${BASE}?query=restaurant&ll=${p.lat.toFixed(4)},${p.lon.toFixed(4)}&radius=${RADIUS_M}&limit=20&fields=${FIELDS}`;
    try {
      const r = await fetcher.getJson(SOURCE, url, { ttlMs: TTL_MS, disk: false, headers: { Authorization: `Bearer ${key}`, 'X-Places-Api-Version': VERSION, Accept: 'application/json' } });
      return (r.data?.results || []).map(parsePlace).filter(Boolean);
    } catch (err) { throw mapError(err); }
  }

  // Same shape as Google's alongRoute; `points` is the route minus its first 5 km (the encoded line is not used here).
  async function alongRoute(_encodedPolyline, kind, points = []) {
    if (kind !== 'gas' && kind !== 'food') throw new Error("alongRoute kind must be 'gas' or 'food'");
    if (kind === 'gas' || points.length < 2) return [];
    const spots = Array.from({ length: SPOTS }, (_, i) => points[Math.floor((points.length - 1) * (i + 1) / (SPOTS + 1))]);
    const seen = new Set(), out = [];
    for (const p of spots) for (const c of await near(p)) {
      const k = `${c.name}|${c.lat.toFixed(3)}|${c.lon.toFixed(3)}`;
      if (!seen.has(k)) { seen.add(k); out.push(c); }
    }
    return out;
  }

  return { alongRoute };
}

// Google first (it also has pump prices); when it is missing, out of quota or refused, Foursquare answers instead.
function eitherPlaces(first, second) {
  if (!first || !second) return first || second || null;
  return {
    async alongRoute(poly, kind, points) {
      try { return await first.alongRoute(poly, kind, points); } catch (err) {
        if (err?.code !== 'KEY' && err?.code !== 'QUOTA') throw err;
        return second.alongRoute(poly, kind, points);
      }
    },
  };
}

module.exports = { createFoursquare, eitherPlaces, parsePlace };
