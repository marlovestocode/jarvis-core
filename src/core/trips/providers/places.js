'use strict';
// Google Places (New) for the trip planner, optional: stops along the route with ratings and, for gas stations, posted pump prices.
// Needs GOOGLE_PLACES_API_KEY; without one createPlaces returns null and the planner uses TomTom's stop search alone.
// The key rides in a header, so the URL never holds it. Every call takes one 'google' quota first (300 a month): over it, the call
// fails with code QUOTA and makes no request. Nothing here retries. Requests go through the fetcher (source 'maps', memory cache only).
const { makeErrors } = require('./errors');

const URL = 'https://places.googleapis.com/v1/places:searchText';
const SOURCE = 'maps';
const TTL_MS = 30 * 60 * 1000;   // pump prices move slowly, and each fresh call spends monthly quota
const FIELD_MASK = 'places.displayName,places.location,places.rating,places.userRatingCount,places.fuelOptions,places.currentOpeningHours.openNow';
const QUERIES = { gas: 'gas station', food: 'restaurant' };
const FUEL_KEYS = { REGULAR_UNLEADED: 'regular', MIDGRADE: 'midgrade', PREMIUM: 'premium', DIESEL: 'diesel' };

// Money is { units: '2', nanos: 599000000 } in dollars.
const dollars = m => {
  const v = Number(m?.units ?? 0) + Number(m?.nanos ?? 0) / 1e9;
  return m && Number.isFinite(v) && v > 0 ? Math.round(v * 1000) / 1000 : null;
};

// Only grades we know, only prices we can read; updatedAt is the newest update time among them. No grade, no fuel entry.
function parseFuel(fuelOptions) {
  const fuel = {};
  let updatedAt = null;
  for (const p of fuelOptions?.fuelPrices || []) {
    const grade = FUEL_KEYS[p.type], price = dollars(p.price);
    if (!grade || price === null) continue;
    fuel[grade] = price;
    const t = Date.parse(p.updateTime);
    if (Number.isFinite(t) && (updatedAt === null || t > updatedAt)) updatedAt = t;
  }
  return Object.keys(fuel).length ? { ...fuel, updatedAt } : null;
}

function parsePlace(p) {
  const out = { name: p.displayName?.text || '', lat: p.location.latitude, lon: p.location.longitude };
  if (Number.isFinite(p.rating)) out.rating = p.rating;
  if (Number.isFinite(p.userRatingCount)) out.ratingCount = p.userRatingCount;
  const fuel = parseFuel(p.fuelOptions);
  if (fuel) out.fuel = fuel;
  return out;
}

function createPlaces({ fetcher, key, quota }) {
  if (!key) return null;
  if (!fetcher) throw new TypeError('createPlaces needs a fetcher');
  if (!quota || typeof quota.take !== 'function') throw new TypeError('createPlaces needs a quota with take(name)');
  const { fail, mapError } = makeErrors({
    label: 'Google Places', secrets: [key],
    messages: { QUOTA: 'Google Places monthly limit reached', KEY: 'Google Places key missing or refused' },
  });

  async function alongRoute(encodedPolyline, kind) {
    const textQuery = QUERIES[kind];
    if (!textQuery) throw new Error("alongRoute kind must be 'gas' or 'food'");
    if (!encodedPolyline) throw new Error('alongRoute needs an encoded polyline');
    if (!quota.take('google')) throw fail('QUOTA');
    const body = { textQuery, searchAlongRouteParameters: { polyline: { encodedPolyline } }, maxResultCount: 20 };
    try {
      const r = await fetcher.postJson(SOURCE, URL, body, {
        ttlMs: TTL_MS, headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELD_MASK },
      });
      return (r.data?.places || []).filter(p => Number.isFinite(p?.location?.latitude) && Number.isFinite(p?.location?.longitude)).map(parsePlace);
    } catch (err) { throw mapError(err); }
  }

  return { alongRoute };
}

module.exports = { createPlaces };
