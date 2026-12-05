'use strict';
// Fuel for the trip planner: an effective-mpg estimate and the stop plan. Pure. Distances are km, volumes gallons, prices USD per gallon.
// Nothing here guesses a missing input: an unknown mpg gives mpg null, an unknown price gives a null cost.
const { num } = require('./format');

const EPS = 1e-6;
const MAX_OFF_KM = 8;          // a station farther than this off the route is not a candidate
const MIN_BUY_GAL = 1;
const MIN_BUY_FRAC = 0.05;
const SAME_PLACE_KM = 0.15;    // two candidates this close are one station

const pos = v => (num(v) !== null && v > 0 ? v : null);

/**
 * Effective mpg for a mix of highway and city driving at a cruising speed. base = hwyShare*hwy + (1-hwyShare)*city; speed = 1 -
 * 0.015*max(0, cruiseMph-60), kept at 0.5 or above. A missing figure falls back (hwy: hwy, comb, city; city: city, comb, hwy), and with no
 * figure at all mpg is null. It is always an estimate.
 */
function effectiveMpg(vehicle, { hwyShare = 0.8, cruiseMph = 60 } = {}) {
  const hwy = pos(vehicle?.hwyMpg), city = pos(vehicle?.cityMpg), comb = pos(vehicle?.combMpg);
  const share = Math.max(0, Math.min(1, num(hwyShare) ?? 0.8));
  const speed = Math.max(0.5, 1 - 0.015 * Math.max(0, (num(cruiseMph) ?? 60) - 60));
  const h = hwy ?? comb ?? city, c = city ?? comb ?? hwy;
  if (h === null || c === null) return { mpg: null, factors: { base: null, speed }, estimated: true };
  const base = share * h + (1 - share) * c;
  return { mpg: base * speed, factors: { base, speed }, estimated: true };
}

/**
 * The fuel stops for a trip. stations: [{ id, km, detourKm, priceUsd, priceSource }], km along the route, detourKm the one-way distance
 * off the route (the round trip costs twice that in fuel), priceUsd null when unknown. The tank is never planned below reserveGal.
 *  - With prices that differ, go to the station with the lowest effective price among those reachable (price plus the detour's fuel
 *    spread over the gallons bought); there, buy just enough to reach a cheaper station ahead (or to finish the trip), else fill up.
 *  - Without differing prices, go to the farthest reachable station and fill up.
 *  - A purchase under 1 gal or 5% of the tank is skipped unless the car could not go on without it.
 *  - A stretch no station can cover with the reserve kept goes in infeasible; the plan carries on from the next station.
 * Returns { stops: [{ id, km, buyGal, costUsd|null, arriveGal, why }], arriveGal, infeasible: [{ fromKm, toKm }] }.
 */
function planFuel({ routeKm, startGal, tankGal, reserveGal, mpg, stations = [] }) {
  if (!(mpg > 0) || !(tankGal > 0)) throw new TypeError('planFuel needs a positive mpg and tankGal');
  const reserve = Math.max(0, num(reserveGal) ?? 0);
  const st = stations.filter(s => num(s.km) !== null && s.km > EPS && s.km < routeKm - EPS).sort((a, b) => a.km - b.km);
  const detourGal = s => 2 * (num(s.detourKm) ?? 0) / mpg;
  const price = s => (num(s.priceUsd) !== null && s.priceUsd > 0 ? s.priceUsd : null);
  const differ = new Set(st.map(price).filter(p => p !== null)).size > 1;
  const nominal = Math.max(1, tankGal - reserve);
  const minBuy = Math.max(MIN_BUY_GAL, MIN_BUY_FRAC * tankGal);   // smaller purchases are not worth a stop
  const eff = s => { const p = price(s); return p === null ? Infinity : p + p * detourGal(s) / nominal; };
  const stops = [], infeasible = [];
  let at = 0, gal = Math.max(0, Math.min(num(startGal) ?? tankGal, tankGal));

  for (let guard = 0; guard < 10000; guard++) {
    const spare = gal - reserve;
    if ((routeKm - at) / mpg <= spare + EPS) break;                         // the destination is in reach
    const reach = s => (s.km - at) / mpg + detourGal(s) <= spare + EPS;
    const R = st.filter(s => s.km > at + EPS && reach(s));
    let j;
    if (R.length) j = differ ? R.reduce((b, s) => (eff(s) < eff(b) || (eff(s) === eff(b) && s.km > b.km) ? s : b)) : R[R.length - 1];
    else {
      j = st.find(s => s.km > at + EPS);
      infeasible.push({ fromKm: at, toKm: j ? j.km : routeKm });
      if (!j) { gal = Math.max(0, gal - (routeKm - at) / mpg); at = routeKm; break; }
    }
    const arrive = Math.max(0, gal - ((j.km - at) / mpg + detourGal(j)));
    let target, why;
    const needDest = reserve + (routeKm - j.km) / mpg;
    if (needDest <= tankGal + EPS) { target = needDest; why = 'to-destination'; }
    else {
      const full = tankGal - reserve;
      const k = st.find(s => s.km > j.km + EPS && (s.km - j.km) / mpg + detourGal(s) <= full + EPS && eff(s) < eff(j));
      if (k) { target = reserve + (k.km - j.km) / mpg + detourGal(k); why = 'cheaper-ahead'; } else { target = tankGal; why = 'fill'; }
    }
    let buy = Math.max(0, Math.min(target, tankGal) - arrive);
    // A trivial purchase is skipped unless the car could not go on without it.
    if (buy > EPS && buy < minBuy) {
      const left = arrive - reserve;
      const goesOn = (routeKm - j.km) / mpg <= left + EPS || st.some(s => s.km > j.km + EPS && (s.km - j.km) / mpg + detourGal(s) <= left + EPS);
      if (goesOn) buy = 0;
    }
    if (buy > EPS) stops.push({ id: j.id, km: j.km, buyGal: buy, costUsd: price(j) === null ? null : buy * price(j), arriveGal: arrive, why });
    gal = arrive + buy;
    at = j.km;
  }
  return { stops, arriveGal: Math.max(0, gal - Math.max(0, routeKm - at) / mpg), infeasible };
}

/**
 * Station list for planFuel from TomTom fuel candidates (detourSec, no price) and Google gas candidates (pump prices for the grade),
 * projected onto the route. A station without a pump price takes the regional average (priceSource 'regional') when there is one, else
 * no price. Candidates that are far off the route are left out; a TomTom and a Google entry for the same place become one.
 */
function stationsFrom({ route, axis, fuelCands = [], gasCands = [], grade = 'regular', eia = null }) {
  const speedKmMin = route.travelMin > 0 ? route.lengthKm / route.travelMin : 1;
  const regional = pos(eia?.usdPerGal);
  const out = [];
  const add = (c, google) => {
    const { km, offKm } = axis.project(c);
    const oneWay = google ? offKm : (num(c.detourSec) !== null ? c.detourSec / 60 * speedKmMin / 2 : offKm);
    if (!(oneWay <= MAX_OFF_KM)) return;
    const pump = google ? pos(c.fuel?.[grade]) : null;
    const dupe = out.find(s => Math.abs(s.km - km) < SAME_PLACE_KM && Math.hypot(s.lat - c.lat, s.lon - c.lon) < SAME_PLACE_KM / 111);
    if (dupe) { if (google) Object.assign(dupe, { rating: c.rating ?? dupe.rating, ...(pump !== null ? { priceUsd: pump, priceSource: 'pump' } : {}) }); return; }
    out.push({
      id: `s${out.length}`, name: c.name || c.brand || 'Gas station', lat: c.lat, lon: c.lon, km, detourKm: oneWay,
      priceUsd: pump ?? regional, priceSource: pump !== null ? 'pump' : (regional !== null ? 'regional' : null), rating: num(c.rating),
    });
  };
  for (const c of gasCands) add(c, true);
  for (const c of fuelCands) add(c, false);
  return out;
}

module.exports = { effectiveMpg, planFuel, stationsFrom };
