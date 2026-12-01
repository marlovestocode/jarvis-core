'use strict';
// Puts a routed trip together into a Plan (the contract the wallpaper reads), picks the best departure from traffic samples, and
// diffs two plans for "something changed" announcements. Pure: times come in as arguments, nothing is fetched. Nothing is guessed:
// an input that is missing leaves a null in the plan and a plain phrase in plan.missing.
const { simplify } = require('../geo');
const { routeAxis } = require('./project');
const { num, round, fmtTime, fmtDist, fmtDur } = require('./format');
const { effectiveMpg, planFuel, stationsFrom } = require('./fuel');
const { driveClock, breakTargets, chooseStops, MIN_TRIP_MIN, MIN_TRIP_KM } = require('./stops');
const { warnings } = require('./warnings');
const { planText, planFacts } = require('./text');

const MAX_POINTS = 2000;
const MAX_OFF_KM = 8;
const MIN_SAVING_MIN = 5;      // a better departure must save at least this
const MIN_CHANGE_MIN = 10;     // an arrival change or faster alternative worth announcing
const DEFAULT_WINDOWS = [['11:30', '13:30'], ['17:30', '19:30']];

// The polyline cut to MAX_POINTS, with traffic and toll indexes moved onto the kept points.
function routeSection(route) {
  const pts = route.points || [];
  const kept = pts.length > MAX_POINTS ? simplify(pts, MAX_POINTS) : pts;
  const orig = pts.length > MAX_POINTS ? (() => { const at = new Map(pts.map((p, i) => [p, i])); return kept.map(p => at.get(p)); })() : null;
  const last = kept.length - 1;
  const first = i => { if (!orig) return Math.min(i, last); let k = 0; while (k < last && orig[k] < i) k++; return k; };
  const lastLe = i => { if (!orig) return Math.min(i, last); let k = last; while (k > 0 && orig[k] > i) k--; return k; };
  const span = s => { const from = first(s.fromIdx); return { from, to: Math.max(from, lastLe(s.toIdx)) }; };
  return {
    points: kept.map(p => [Math.round(p.lat * 1e5) / 1e5, Math.round(p.lon * 1e5) / 1e5]),
    traffic: (route.traffic || []).map(t => ({ ...span(t), kind: t.kind, delayMin: round(t.delayMin, 1) ?? 0 })),
    tolls: (route.tolls || []).map(span),
  };
}

const projectAll = (axis, list) => (list || []).map(c => ({ ...c, ...axis.project(c) })).filter(c => c.offKm <= MAX_OFF_KM);

/**
 * composePlan(inputs) -> Plan. inputs:
 *  id, rev, createdAt, checkedAt (epoch ms), stale (true when any input came from an old copy),
 *  route (chosen Route), alternatives (other Routes), origin { name, lat, lon, exact, tz? }, dest { name, address, lat, lon, tz? },
 *  vehicle (store Vehicle or null), startFuel ('full' or 0..1), config (config.trips), cruiseMph, hwyShare,
 *  candidates { fuel (TomTom), gas (Google, pump prices), food, rest }, eia { usdPerGal } | null, googleKey (bool),
 *  weather, alerts (route-weather results), advice (from pickDeparture), clock24.
 * Zones come from inputs.origin.tz / dest.tz, else from the first and last weather sample.
 */
function composePlan(inp) {
  const { route, vehicle = null, eia = null } = inp;
  const cfg = { reserveFraction: 0.25, breakEveryMin: 120, mealWindows: DEFAULT_WINDOWS, mergeWithinMin: 30, ...(inp.config || {}) };
  const departAt = num(route.departAt) ?? num(inp.departAt);
  if (departAt === null) throw new TypeError('composePlan needs a departure time');
  const weather = inp.weather || [], alerts = inp.alerts || [], cands = inp.candidates || {};
  const originTz = inp.origin?.tz || weather.find(w => w.tz)?.tz || null;
  const destTz = inp.dest?.tz || [...weather].reverse().find(w => w.tz)?.tz || null;
  const origin = { name: inp.origin?.name ?? null, lat: inp.origin?.lat ?? null, lon: inp.origin?.lon ?? null, exact: inp.origin?.exact !== false, tz: originTz };
  const dest = { name: inp.dest?.name ?? null, address: inp.dest?.address ?? null, lat: inp.dest?.lat ?? null, lon: inp.dest?.lon ?? null, tz: destTz };
  const axis = routeAxis(route), clock = driveClock(route, departAt), km = axis.totalKm;
  const short = clock.totalMin < MIN_TRIP_MIN || km < MIN_TRIP_KM;
  const missing = [];
  const startFuel = inp.startFuel === undefined || inp.startFuel === null ? 'full' : inp.startFuel;

  // Fuel
  const freeMph = route.noTrafficMin > 0 ? km / 1.609344 / (route.noTrafficMin / 60) : 60;
  const eff = effectiveMpg(vehicle, { hwyShare: inp.hwyShare ?? Math.max(0.1, Math.min(0.9, (freeMph - 25) / 35)), cruiseMph: inp.cruiseMph ?? freeMph });
  const mpg = eff.mpg;
  const tankGal = num(vehicle?.tankGal) > 0 ? vehicle.tankGal : null;
  const grade = vehicle?.fuelGrade || 'regular';
  let stations = [], fuelPlan = null;
  if (mpg && tankGal) {
    if (!short) stations = stationsFrom({ route, axis, fuelCands: cands.fuel, gasCands: cands.gas, grade, eia });
    const startGal = startFuel === 'full' ? tankGal : Math.max(0, Math.min(1, startFuel)) * tankGal;
    fuelPlan = planFuel({ routeKm: km, startGal, tankGal, reserveGal: cfg.reserveFraction * tankGal, mpg, stations });
  }
  const pct = gal => Math.round(gal / tankGal * 100);
  const whyText = { fill: 'fill up', 'cheaper-ahead': 'buying just enough, fuel is cheaper ahead', 'to-destination': 'enough to finish the trip' };
  const fuelStops = (fuelPlan?.stops || []).map(s => {
    const st = stations.find(x => x.id === s.id);
    return {
      name: st.name, lat: st.lat, lon: st.lon, km: s.km, rating: st.rating,
      reason: `Fuel: about ${pct(s.arriveGal)}% left here, ${whyText[s.why]}`,
      fuel: { buyGal: round(s.buyGal, 1), priceUsd: st.priceUsd, priceSource: st.priceSource, costUsd: s.costUsd === null ? null : round(s.costUsd, 2) },
    };
  });

  // Meals, breaks and merging
  const foodRaw = projectAll(axis, cands.food);
  const targets = short ? [] : breakTargets({ totalMin: clock.totalMin, departAt, breakEveryMin: cfg.breakEveryMin, mealWindows: cfg.mealWindows, tz: originTz || undefined });
  const stops = short ? [] : chooseStops({
    fuelStops, targets, clock, mergeWithinMin: cfg.mergeWithinMin,
    candidates: { food: foodRaw, rest: projectAll(axis, cands.rest || [...(cands.fuel || []), ...(cands.gas || []), ...(cands.food || [])]) },
  });

  // Fuel summary: gallons burned, and a cost only from a priced source.
  const gallons = mpg ? round(km / mpg, 1) : null;
  const fs = fuelStops.map(s => s.fuel);
  const pumpPrices = stations.filter(s => s.priceSource === 'pump').map(s => s.priceUsd);
  let price = null, priceSource = null;
  if (fs.length) {
    const total = fs.reduce((a, f) => a + f.buyGal, 0);
    if (fs.every(f => f.priceUsd !== null) && total > 0) { price = fs.reduce((a, f) => a + f.buyGal * f.priceUsd, 0) / total; priceSource = fs.every(f => f.priceSource === 'pump') ? 'pump' : 'regional'; }
  } else if (num(eia?.usdPerGal) > 0) { price = eia.usdPerGal; priceSource = 'regional'; }
  else if (pumpPrices.length) { price = pumpPrices.reduce((a, b) => a + b, 0) / pumpPrices.length; priceSource = 'pump'; }
  const costUsd = gallons !== null && price !== null ? round(gallons * price, 2) : null;
  const infeasible = (fuelPlan?.infeasible || []).map(i => ({ fromKm: round(i.fromKm, 1), toKm: round(i.toKm, 1) }));

  if (!originTz) missing.push("time zone (times shown in this PC's zone)");
  if (!mpg) missing.push('fuel use (no MPG for this car)');
  if (!tankGal) missing.push('tank size not confirmed');
  if (mpg && costUsd === null) missing.push('fuel cost (no price source)');
  if (!inp.googleKey && priceSource === 'regional') missing.push('pump prices (no Google key): regional averages shown');
  if (!inp.googleKey) missing.push('food ratings (no Google key)');
  if (origin.exact === false) missing.push(`home address not set: times are from central ${origin.name}`);

  const miles = inp.miles === true;
  const warns = warnings({ route, clock, axis, weather, alerts, dest, origin, stops, clock24: inp.clock24 });
  for (const i of infeasible) warns.push({ kind: 'fuel', text: `No fuel station keeps your reserve from ${fmtDist(i.fromKm, miles)} to ${fmtDist(i.toKm, miles)} along the route`, km: i.fromKm });
  warns.sort((a, b) => (a.km ?? Infinity) - (b.km ?? Infinity));

  const rs = routeSection(route);
  return {
    id: inp.id ?? null, rev: inp.rev ?? 1, createdAt: inp.createdAt ?? null, checkedAt: inp.checkedAt ?? null,
    stale: !!(inp.stale || weather.stale || alerts.stale),
    origin, dest,
    vehicle: { label: vehicle?.label ?? null, mpg: round(mpg, 1), mpgEstimated: true, tankGal, tankSource: vehicle?.tankSource ?? null, startFuel, fuelGrade: vehicle?.fuelGrade ?? null },
    depart: { at: departAt, advice: inp.advice || null },
    arrive: { at: num(route.arriveAt) ?? Math.round(clock(km)) },
    summary: { km: round(km, 1), travelMin: round(route.travelMin), noTrafficMin: round(route.noTrafficMin), delayMin: round(route.delayMin) },
    alternatives: (inp.alternatives || []).map(a => ({ travelMin: round(a.travelMin), deltaMin: round(a.travelMin - route.travelMin), km: round(a.lengthKm, 1) })),
    route: { points: rs.points, traffic: rs.traffic, tolls: rs.tolls },
    stops: stops.map(s => ({ kinds: s.kinds, name: s.name, lat: s.lat, lon: s.lon, km: round(s.km, 1), at: s.at, reason: s.reason, fuel: s.fuel, rating: s.rating })),
    fuel: { gallons, costUsd, priceSource, reserveOk: tankGal && mpg ? infeasible.length === 0 : null, infeasible },
    weather: weather.map(w => ({ lat: num(w.lat), lon: num(w.lon), at: num(w.at), words: w.words ?? null, code: w.code ?? null, severe: !!w.severe })),
    warnings: warns, missing,
  };
}

/**
 * Best departure among traffic samples [{ departAt, travelMin }]: the one with the shortest drive (ties go to the one nearest the
 * requested time). Null when it saves under 5 min against the sample nearest requestedAt. opts { tz, clock24 } shape the text.
 */
function pickDeparture(samples, requestedAt, opts = {}) {
  const ok = (samples || []).filter(s => num(s.departAt) !== null && num(s.travelMin) !== null);
  if (!ok.length) return null;
  const gap = s => Math.abs(s.departAt - requestedAt);
  const base = ok.reduce((b, s) => (gap(s) < gap(b) ? s : b));
  const best = ok.reduce((b, s) => (s.travelMin < b.travelMin || (s.travelMin === b.travelMin && gap(s) < gap(b)) ? s : b));
  const saving = base.travelMin - best.travelMin;
  if (best === base || saving < MIN_SAVING_MIN) return null;
  const t = ms => fmtTime(ms, opts);
  return { bestAt: best.departAt, savingMin: Math.round(saving), text: `Leaving at ${t(best.departAt)} instead of ${t(base.departAt)} saves about ${fmtDur(saving)} of driving` };
}

/** What changed between two plans of the same trip, only when worth saying: arrival by 10 min or more, a faster alternative of 10 min or more, a new closure or alert. */
function diffPlans(prev, next, opts = {}) {
  const out = [];
  const shiftRaw = (next.arrive.at - prev.arrive.at) / 60000, shift = Math.round(shiftRaw);
  if (Math.abs(shiftRaw) >= MIN_CHANGE_MIN) {
    out.push({ kind: 'eta', deltaMin: shift, text: `Arrival moved ${shift > 0 ? 'later' : 'earlier'} by ${fmtDur(Math.abs(shift))}, now about ${fmtTime(next.arrive.at, { tz: next.dest.tz || undefined, clock24: opts.clock24 })}` });
  }
  const saving = p => Math.max(0, ...p.alternatives.map(a => -a.deltaMin));
  if (saving(next) >= MIN_CHANGE_MIN && saving(prev) < MIN_CHANGE_MIN) out.push({ kind: 'faster', deltaMin: -saving(next), text: `A faster route is available, saving ${fmtDur(saving(next))}` });
  const had = new Set(prev.warnings.map(w => `${w.kind}|${w.text}`));
  for (const w of next.warnings) {
    if ((w.kind === 'alert' || w.kind === 'closure') && !had.has(`${w.kind}|${w.text}`)) out.push({ kind: w.kind, text: w.text });
  }
  return out;
}

module.exports = { composePlan, planText, planFacts, pickDeparture, diffPlans };
