'use strict';
// One leg of a trip, from providers to Plan: routes it (with alternatives), samples departure times, finds fuel, food and asked-for
// stops, gets weather and alerts along the way, and hands everything to composePlan. The service decides when to call this and keeps
// the state; nothing here is stored.
// Privacy (Ruling 10): the home address goes to TomTom only. Every route point within HOME_KM of home is dropped before anything goes
// to Open-Meteo, the NWS or Google Places, and the start (or end) of the trip is weathered from config.location, a city, instead.
const { simplify, encodePolyline, distKm } = require('./geo');
const { routeAxis } = require('./planner/project');
const { driveClock, MIN_TRIP_MIN, MIN_TRIP_KM } = require('./planner/stops');
const { composePlan, pickDeparture } = require('./planner/compose');
const { weatherAlong, alertsAlong } = require('./providers/route-weather');
const { TOMTOM_DAILY, QUOTA_FLOOR, norm } = require('./shared');

const HOME_KM = 5;
const SAMPLE_OFFSETS_MIN = [-90, -60, -30, 30, 60, 90];   // with the requested time itself: 7 samples
const WEATHER_EVERY_KM = 50, WEATHER_EVERY_MIN = 30, WEATHER_MAX = 24;
const FUEL_CATEGORY = 7311, FOOD_CATEGORY = 7315;
const ASKED_DETOUR_SEC = 1200;
const MAX_OFF_KM = 8;
const POLYLINE_MAX = 400;

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');   // TomTom wants whole seconds
const hasMpg = v => [v?.cityMpg, v?.hwyMpg, v?.combMpg].some(n => Number.isFinite(n) && n > 0);
const stateOf = city => /,\s*([A-Za-z]{2})\b/.exec(String(city || ''))?.[1]?.toUpperCase() || null;
const codeOf = err => err?.code || err?.name || 'error';

function createLegBuilder({ tomtom, places = null, eia = null, fetcher = null, quotaUsed = () => 0, now = Date.now, log = () => {} }) {
  const farFromHome = (p, home) => !home || distKm(home, p) > HOME_KM;

  // A job that may fail: its value, or the fallback and a plain phrase for plan.missing. A refusal is logged by code only.
  async function attempt(fn, fallback, phrase, lost) {
    try { return await fn(); } catch (err) { log('trips lookup failed:', codeOf(err)); lost.push(phrase); return fallback; }
  }

  async function departureSamples(points, opts, departAt, base) {
    const out = [{ departAt, travelMin: base.travelMin }];
    if (TOMTOM_DAILY - quotaUsed() < QUOTA_FLOOR) return out;   // each sample is a route call
    const times = SAMPLE_OFFSETS_MIN.map(m => departAt + m * 60000).filter(t => t > now() + 120000);   // TomTom predicts only the future
    const got = await Promise.allSettled(times.map(t => tomtom.route(points, { ...opts, departAt: iso(t), alternatives: 0 })));
    got.forEach((r, i) => { const m = r.status === 'fulfilled' ? r.value.routes[0]?.travelMin : null; if (Number.isFinite(m)) out.push({ departAt: times[i], travelMin: m }); });
    return out;
  }

  // Weather and alert sample points: along the route about every 50 km or 30 min of driving, home's surroundings swapped for the city.
  function samplePoints(axis, clock, home, location) {
    const total = axis.totalKm, kmPerMin = clock.totalMin > 0 ? total / clock.totalMin : 1;
    const step = Math.max(Math.min(WEATHER_EVERY_KM, kmPerMin * WEATHER_EVERY_MIN), total / (WEATHER_MAX - 1));
    const kms = [];
    for (let k = 0; k < total - 1e-9; k += step) kms.push(k);
    kms.push(total);
    const all = kms.map(km => ({ ...axis.pointAtKm(km), km, at: Math.round(clock(km)) }));
    const city = s => ({ lat: location.lat, lon: location.lon, km: s.km, at: s.at });
    const kept = all.filter(s => farFromHome(s, home));
    if (kept.length < all.length) {   // the trip starts or ends at home: that end is weathered from the city
      if (!farFromHome(all[0], home)) kept.unshift(city(all[0]));
      if (!farFromHome(all[all.length - 1], home)) kept.push(city(all[all.length - 1]));
    }
    return kept;
  }

  async function candidates(route, home, wantFuel, lost) {
    const far = route.points.filter(p => farFromHome(p, home));
    const poly = far.length > 1 ? encodePolyline(simplify(far, POLYLINE_MAX)) : null;
    const tomtomFood = () => attempt(() => tomtom.alongRoute(route.points, { categorySet: FOOD_CATEGORY }), [], 'food stops along the route', lost);
    // Google down or out of its monthly quota: the meal stops come from TomTom's food category instead (no ratings, and the plan says so)
    const googleFood = async () => {
      try { return await places.alongRoute(poly, 'food', far); } catch (err) {
        log('trips lookup failed:', codeOf(err));
        lost.push('food ratings (Google Places unavailable)');
        return tomtomFood();
      }
    };
    const [fuel, gas, food] = await Promise.all([
      wantFuel ? attempt(() => tomtom.alongRoute(route.points, { categorySet: FUEL_CATEGORY }), [], 'fuel stations along the route', lost) : [],
      wantFuel && places && poly ? attempt(() => places.alongRoute(poly, 'gas', far), [], 'pump prices (Google Places unavailable)', lost) : [],
      !places ? tomtomFood() : !poly ? [] : googleFood(),
    ]);
    return { fuel, gas, food };
  }

  // The places the user asked for by name, found once and then kept in the request (so a refresh spends nothing on them).
  async function findAsked(names, routePoints, lost) {
    const out = [];
    for (const name of names) {
      let hit;
      try { hit = (await tomtom.alongRoute(routePoints, { query: name, maxDetourSec: ASKED_DETOUR_SEC, limit: 5 }))[0] || null; }
      catch (err) { log('trips lookup failed:', codeOf(err)); lost.push(`stop at ${name} (lookup failed)`); continue; }
      if (hit) out.push({ name: hit.name || name, lat: hit.lat, lon: hit.lon, reason: 'you asked' });
      else lost.push(`stop at ${name} (not found along the route)`);
    }
    return out;
  }

  // Asked-for and usual stops go onto the plan at their place on the route; one that is no longer near the route is dropped and said so.
  function addChosen(plan, axis, clock, chosen, lost) {
    const kept = [];
    for (const c of chosen) if (!kept.some(k => distKm(k, c) < 0.5 || norm(k.name) === norm(c.name))) kept.push(c);
    for (const c of kept) {
      const { km, offKm } = axis.project(c);
      if (offKm > MAX_OFF_KM) { if (c.reason === 'you asked') lost.push(`stop at ${c.name} (not on this route)`); continue; }
      const same = plan.stops.find(s => Math.abs(s.km - km) < 0.5);
      if (same) { same.reason = `${c.reason}; ${same.reason}`; continue; }
      plan.stops.push({ kinds: ['stop'], name: c.name, lat: c.lat, lon: c.lon, km: Math.round(km * 10) / 10, at: Math.round(clock(km)), reason: c.reason, fuel: null, rating: null });
    }
    plan.stops.sort((a, b) => a.km - b.km);
  }

  /**
   * spec: { origin, dest, waypoints, departAt, arriveAt (epoch ms or null), avoidTolls, avoidHighways, alternatives, startFuel, vehicle,
   *   config (the whole config), home ({lat, lon} or null), sample (bool), asked (resolved places), askedNames (to look up), chosen (usual stops),
   *   advice (kept from an earlier plan), id, rev, createdAt }
   * reuse: { candidates, candLost, eia, askedLost } from an earlier build of the same trip, so a refresh spends no stop searches.
   * Returns { plan, reuse: { candidates, candLost, eia, asked, askedLost } }.
   */
  async function build(spec, reuse = {}) {
    const { origin, dest, waypoints = [], vehicle = null, config, home = null } = spec;
    const location = config.location;
    const miles = (location?.units ?? 'F') === 'F';
    const pts = [origin, ...waypoints, dest].map(p => ({ lat: p.lat, lon: p.lon }));
    const opts = { avoidTolls: spec.avoidTolls, avoidHighways: spec.avoidHighways };
    const timing = spec.arriveAt ? { arriveAt: iso(spec.arriveAt) } : spec.departAt ? { departAt: iso(spec.departAt) } : {};
    const { routes } = await tomtom.route(pts, { ...opts, ...timing, alternatives: waypoints.length ? 0 : (spec.alternatives ?? 2) });
    const route = routes[0];
    const departAt = route.departAt ?? spec.departAt ?? now();
    const axis = routeAxis(route), clock = driveClock(route, departAt);
    const short = clock.totalMin < MIN_TRIP_MIN || axis.totalKm < MIN_TRIP_KM;
    const wantFuel = hasMpg(vehicle) && vehicle.tankGal > 0;
    const lost = [];

    const samples = spec.sample ? departureSamples(pts, opts, departAt, route) : Promise.resolve(null);
    const candLost = [];
    const cand = reuse.candidates || (short ? {} : await candidates(route, home, wantFuel, candLost));
    lost.push(...(reuse.candidates ? reuse.candLost || [] : candLost));

    const sp = samplePoints(axis, clock, home, location);
    const weather = await attempt(() => weatherAlong(fetcher, sp.map(s => ({ lat: s.lat, lon: s.lon, at: s.at })), location?.units), [], 'weather along the route', lost);
    weather.stale = weather.some(w => w.stale);
    const alerts = await attempt(() => alertsAlong(fetcher, sp.map(s => ({ lat: s.lat, lon: s.lon, km: s.km }))), [], 'weather alerts along the route', lost);

    let eiaNow = reuse.eia;
    if (eiaNow === undefined) {
      const state = stateOf(location?.city);
      eiaNow = eia && wantFuel && !short && state ? await attempt(() => eia.price({ state, grade: vehicle.fuelGrade || 'regular' }), null, 'regional fuel price', lost) : null;
    }

    const askedLost = [];
    const asked = spec.asked || await findAsked(spec.askedNames || [], route.points, askedLost);
    lost.push(...(spec.asked ? reuse.askedLost || [] : askedLost));
    const tz = weather.find(w => w.tz)?.tz;
    const advice = spec.sample ? pickDeparture(await samples, departAt, { tz, clock24: !miles }) : spec.advice ?? null;

    const plan = composePlan({
      id: spec.id, rev: spec.rev, createdAt: spec.createdAt, checkedAt: now(), stale: false,
      route, alternatives: routes.slice(1), origin, dest, vehicle, startFuel: spec.startFuel, config: config.trips,
      candidates: cand, eia: eiaNow, googleKey: !!places, weather, alerts, advice, clock24: !miles, miles, departAt,
    });
    addChosen(plan, axis, clock, [...asked, ...(spec.chosen || [])], lost);
    for (const phrase of lost) if (!plan.missing.includes(phrase)) plan.missing.push(phrase);
    return { plan, reuse: { candidates: cand, candLost: reuse.candidates ? reuse.candLost : candLost, eia: eiaNow, asked, askedLost: spec.asked ? reuse.askedLost : askedLost } };
  }

  return { build };
}

module.exports = { createLegBuilder, HOME_KM };
