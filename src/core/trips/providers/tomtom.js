'use strict';
// TomTom for the trip planner: geocoding, traffic-aware routing with alternatives, search along a route, map and traffic tiles.
// All traffic goes through the fetcher (source 'maps'); the key rides in the `key=` query parameter and never leaves this file in a
// message, an error or a return value (tileUrl, which only the service may call, is the one place the URL with the key is handed out).
// Every request passes disk: false, so the URL (key, addresses) is never written to the fetcher's disk cache.
// Every call asks the quota first: over the limit it fails with code QUOTA and makes no request. At most two non-tile calls are in flight at once (TomTom's
// free tier allows only a few a second). A 429 while our own daily count is still under the limit is a rate limit, code RATE: it is tried once more after about a
// second and then given up. Nothing else retries, except a route whose answer was too large with its alternatives, which is asked again without them.
const { distKm, simplify } = require('../geo');
const { LIMITS } = require('../store');

const BASE = 'https://api.tomtom.com';
const SOURCE = 'maps';
const GEOCODE_TTL_MS = 24 * 3600 * 1000;    // a street address does not move
const ALONG_TTL_MS = 5 * 60 * 1000;
const TILE_TTL_MS = { road: 3600 * 1000, flow: 2 * 60 * 1000 };
const ROUTE_MAX_BYTES = 8 * 1024 * 1024;    // a ~1000 km route with two alternatives and full polylines is more than the fetcher's default 2 MB
const MAX_PARALLEL = 2, RATE_RETRY_MS = 1000;
const MAX_LIMIT = 20, MAX_DETOUR_SEC = 3600;   // the most results and the longest detour a search along the route may ask for
const ALONG_MAX_POINTS = 500;               // the most route points a searchAlongRoute body should carry
// TomTom category ids, used to name the search when the caller gives only a category.
const CATEGORY_NAMES = { 7311: 'gas station', 7315: 'restaurant', 7309: 'electric vehicle station' };
const TILE_PATHS = { road: '/map/1/tile/basic/night', flow: '/traffic/map/4/tile/flow/relative0-dark' };
const MESSAGES = {
  QUOTA: 'TomTom daily limit reached',
  KEY: 'TomTom key missing or refused',
  NO_ROUTE: 'no route found between those points',
  RATE: 'TomTom is busy (too many requests a second)',
};

const fail = (code, extra = {}) => Object.assign(new Error(MESSAGES[code]), { code, ...extra });
const round1 = n => Math.round(n * 10) / 10;
const minutes = sec => (Number.isFinite(sec) ? round1(sec / 60) : null);
const km = m => (Number.isFinite(m) ? round1(m / 1000) : null);
const epoch = s => { const t = Date.parse(s); return Number.isFinite(t) ? t : null; };
const pt = p => ({ lat: p.latitude ?? p.lat, lon: p.longitude ?? p.lon });
const statusFromMessage = m => { const x = /^HTTP (\d{3})\b/.exec(String(m || '')); return x ? Number(x[1]) : undefined; };

// JAM and a delay magnitude of 3 or more are jams, closures (and magnitude 4, TomTom's "undefined": a closure) and road works have their own kinds, anything else on a TRAFFIC section is slow.
function trafficKind(s) {
  if (s.simpleCategory === 'ROAD_CLOSURE' || s.magnitudeOfDelay === 4) return 'closed';
  if (s.simpleCategory === 'ROAD_WORK') return 'roadwork';
  if (s.simpleCategory === 'JAM' || s.magnitudeOfDelay >= 3) return 'jam';
  return 'slow';
}

function parseRoute(r) {
  const s = r.summary || {};
  const points = [], legs = [];
  // Section indexes count along all the legs joined in order, so the legs' points are joined as they come.
  for (const leg of r.legs || []) {
    const fromIdx = points.length;
    for (const p of leg.points || []) points.push(pt(p));
    const ls = leg.summary || {};
    legs.push({ lengthKm: km(ls.lengthInMeters), travelMin: minutes(ls.travelTimeInSeconds), fromIdx, toIdx: Math.max(fromIdx, points.length - 1) });
  }
  const traffic = [], tolls = [];
  for (const sec of r.sections || []) {
    const span = { fromIdx: sec.startPointIndex, toIdx: sec.endPointIndex };
    if (sec.sectionType === 'TRAFFIC') traffic.push({ ...span, kind: trafficKind(sec), delayMin: minutes(sec.delayInSeconds) ?? 0 });
    else if (String(sec.sectionType).startsWith('TOLL')) tolls.push(span);
  }
  return {
    lengthKm: km(s.lengthInMeters), travelMin: minutes(s.travelTimeInSeconds), noTrafficMin: minutes(s.noTrafficTravelTimeInSeconds),
    delayMin: minutes(s.trafficDelayInSeconds), departAt: epoch(s.departureTime), arriveAt: epoch(s.arrivalTime),
    points, legs, traffic, tolls,
  };
}

// at most n calls run at once; the rest wait their turn, first come first served
function createLimiter(n) {
  let busy = 0;
  const waiting = [];
  const pump = () => { while (busy < n && waiting.length) { busy++; waiting.shift()(); } };
  return async fn => {
    await new Promise(go => { waiting.push(go); pump(); });
    try { return await fn(); } finally { busy--; pump(); }
  };
}

function createTomTom({ fetcher, key, quota, sleep = ms => new Promise(r => setTimeout(r, ms)), parallel = MAX_PARALLEL }) {
  if (!fetcher) throw new TypeError('createTomTom needs a fetcher');
  if (!quota || typeof quota.take !== 'function') throw new TypeError('createTomTom needs a quota with take(name)');
  const keyParam = `key=${encodeURIComponent(key || '')}`;
  const limited = createLimiter(parallel);

  const redact = s => {
    let t = String(s);
    for (const k of new Set([key, key && encodeURIComponent(key)])) if (k) t = t.split(k).join('***');
    return t;
  };

  // The one door for errors: the caller gets a code and a plain message, never the fetcher's own error object, and never the key.
  // a 429 is the daily limit only when our own count says it is used up (or cannot be told); otherwise it is the per-second rate limit
  const dayUsedUp = bucket => typeof quota.used !== 'function' || !LIMITS[bucket] || quota.used(bucket) >= LIMITS[bucket].max;
  function mapError(err, { routing = false, bucket = 'tomtom' } = {}) {
    const status = err?.status ?? statusFromMessage(err?.message);
    if (status === 429) return fail(dayUsedUp(bucket) ? 'QUOTA' : 'RATE', { status });
    if (status === 401 || status === 403) return fail('KEY', { status });
    if (status === 400 && routing) return fail('NO_ROUTE', { status });
    const e = new Error(redact(err?.message || 'TomTom request failed'));
    if (err?.code) e.code = err.code;
    if (status) e.status = status;
    return e;
  }

  // Key and quota are checked before the request; a refusal never reaches the fetcher.
  function guard(bucket) {
    if (!key) throw fail('KEY');
    if (!quota.take(bucket)) throw fail('QUOTA');
  }

  // One non-tile request: it waits for a free place (two at a time), its error goes through mapError, and a rate limit is tried once more after a pause.
  async function send(doRequest, mapOpts) {
    const once = () => limited(async () => { try { return await doRequest(); } catch (err) { throw mapError(err, mapOpts); } });
    try { return await once(); } catch (err) {
      if (err?.code !== 'RATE') throw err;
      await sleep(RATE_RETRY_MS);
      return once();
    }
  }

  async function getJson(path, params, ttlMs, { routing = false, allowStale = false, maxBytes } = {}) {
    guard('tomtom');
    return send(async () => {
      const r = await fetcher.getJson(SOURCE, `${BASE}${path}?${params}&${keyParam}`, { ttlMs, disk: false, ...(maxBytes ? { maxBytes } : {}) });
      // The fetcher answers from an old copy when the request fails. That is fine for an address and wrong for a route.
      if (r.stale && !allowStale) throw Object.assign(new Error(r.error || 'TomTom request failed'), { status: statusFromMessage(r.error) });
      return r.data;
    }, { routing });
  }

  async function geocode(text, { near } = {}) {
    const q = String(text ?? '').trim();
    if (!q) return [];
    let params = 'limit=5';   // worldwide (owner asked 2026-12-06): no country filter; the lat/lon below only ranks nearer places first
    const hasNear = near && Number.isFinite(near.lat) && Number.isFinite(near.lon);   // a bad point is left out, not sent as NaN
    if (hasNear) params += `&lat=${near.lat}&lon=${near.lon}`;
    const data = await getJson(`/search/2/geocode/${encodeURIComponent(q)}.json`, params, GEOCODE_TTL_MS, { allowStale: true });
    const out = (data.results || []).filter(r => r.position).map(r => ({
      address: r.address?.freeformAddress || '', lat: r.position.lat, lon: r.position.lon, score: r.score ?? 0,
    }));
    // Best score first (to one decimal, so a rounding difference is a tie), then nearest to where the caller is.
    const tier = r => Math.round(r.score * 10);
    return out.sort((a, b) => tier(b) - tier(a) || (hasNear ? distKm(near, a) - distKm(near, b) : 0));
  }

  async function route(points, { departAt, arriveAt, avoidTolls, avoidHighways, alternatives = 2 } = {}) {
    if (!Array.isArray(points) || points.length < 2) throw new Error('a route needs at least two points');
    const locs = points.map(p => `${p.lat},${p.lon}`).join(':');
    const paramsFor = alts => {
      let params = 'traffic=true&routeType=fastest&travelMode=car&computeTravelTimeFor=all&sectionType=traffic&sectionType=toll'
        + `&maxAlternatives=${Math.max(0, Math.min(5, Math.floor(alts)))}`;
      if (arriveAt) params += `&arriveAt=${encodeURIComponent(arriveAt)}`;   // TomTom takes one of the two
      else if (departAt) params += `&departAt=${encodeURIComponent(departAt)}`;
      if (avoidTolls) params += '&avoid=tollRoads';
      if (avoidHighways) params += '&avoid=motorways';
      return params;
    };
    const ask = alts => getJson(`/routing/1/calculateRoute/${locs}/json`, paramsFor(alts), 0, { routing: true, maxBytes: ROUTE_MAX_BYTES });
    let data;
    try { data = await ask(alternatives); } catch (err) {
      // a very long trip with its alternatives can still be bigger than the cap: the main route alone is not
      if (alternatives > 0 && /response too large/i.test(err?.message || '')) data = await ask(0); else throw err;
    }
    const routes = (data.routes || []).map(parseRoute);
    if (!routes.length) throw fail('NO_ROUTE');
    return { routes };
  }

  async function alongRoute(points, { categorySet, query, maxDetourSec = 600, limit = 20 } = {}) {
    const q = query || CATEGORY_NAMES[categorySet];
    if (!q) throw new Error('alongRoute needs a query or a known categorySet');
    if (!Array.isArray(points) || points.length < 2) throw new Error('alongRoute needs a route of at least two points');
    guard('tomtom');
    const detour = Math.max(0, Math.min(MAX_DETOUR_SEC, Math.floor(Number(maxDetourSec) || 0))), count = Math.max(1, Math.min(MAX_LIMIT, Math.floor(Number(limit) || 1)));
    let params = `maxDetourTime=${detour}&limit=${count}`;
    if (categorySet) params += `&categorySet=${encodeURIComponent(categorySet)}`;
    const body = { route: { points: simplify(points, ALONG_MAX_POINTS).map(p => ({ lat: p.lat, lon: p.lon })) } };
    const r = await send(() => fetcher.postJson(SOURCE, `${BASE}/search/2/searchAlongRoute/${encodeURIComponent(q)}.json?${params}&${keyParam}`, body, { ttlMs: ALONG_TTL_MS, disk: false }), {});
    return (r.data.results || []).filter(x => x.position).map(x => ({
      name: x.poi?.name || '', brand: x.poi?.brands?.[0]?.name || null, lat: x.position.lat, lon: x.position.lon,
      detourSec: x.detourTime ?? null, category: x.poi?.categories?.[0] || CATEGORY_NAMES[categorySet] || null,
    })).sort((a, b) => (a.detourSec ?? Infinity) - (b.detourSec ?? Infinity));
  }

  function tileUrl(layer, z, x, y) {
    const base = TILE_PATHS[layer];
    if (!base) throw new Error(`unknown tile layer ${layer}`);
    if (![z, x, y].every(Number.isInteger) || z < 0 || x < 0 || y < 0) throw new Error('bad tile coordinates');
    if (!key) throw fail('KEY');
    return `${BASE}${base}/${z}/${x}/${y}.png?${keyParam}`;
  }

  async function tile(layer, z, x, y) {
    const url = tileUrl(layer, z, x, y);
    guard('tomtom-tiles');
    try { return (await fetcher.getBytes(SOURCE, url, { ttlMs: TILE_TTL_MS[layer], disk: false })).data; } catch (err) { throw mapError(err, { bucket: 'tomtom-tiles' }); }
  }

  return { geocode, route, alongRoute, tileUrl, tile };
}

module.exports = { createTomTom };
