'use strict';
// Timing and choice of the non-fuel stops: the drive clock, meal and break targets, and picking places for them. Pure.
const { num, tzParts, zonedMs } = require('./format');

const MIN_TRIP_MIN = 60;        // shorter trips get no stops at all
const MIN_TRIP_KM = 60;
const MEAL_EDGE_MIN = 15;       // no meal stop in the first or last 15 min of the drive
const BREAK_TAIL_MIN = 30;      // no break when the drive ends within 30 min after it
const GOOD_RATING = 4.0;
const NEAR_TARGET_MIN = 20;     // a well-rated place this close to the target beats a nearer one with no rating
const SAME_PLACE_KM = 0.5;
const MAX_CANDIDATE_MIN = 45;   // beyond this a candidate is not a stop for that target

/**
 * driveClock(route, departAt) -> (km) -> epoch ms: when the driver is at that km, each leg's traffic-aware minutes spread evenly along
 * its length. clock.minAt(km), clock.kmAt(min), clock.totalKm, clock.totalMin and clock.departAt come with it. Driving only: time spent
 * at stops is not added.
 */
function driveClock(route, departAt) {
  let legs = (route.legs || []).filter(l => num(l.lengthKm) > 0 && num(l.travelMin) !== null);
  if (!legs.length) legs = [{ lengthKm: route.lengthKm, travelMin: route.travelMin }];
  const sumKm = legs.reduce((a, l) => a + l.lengthKm, 0);
  const totalKm = num(route.lengthKm) > 0 ? route.lengthKm : sumKm;
  const k = sumKm > 0 ? totalKm / sumKm : 1;
  const segs = [];
  let km = 0, min = 0;
  for (const l of legs) { const len = l.lengthKm * k; segs.push({ km0: km, km1: km + len, m0: min, m1: min + l.travelMin }); km += len; min += l.travelMin; }
  const totalMin = min;
  const lerp = (x, a0, a1, b0, b1) => (a1 > a0 ? b0 + (b1 - b0) * (x - a0) / (a1 - a0) : b0);
  const minAt = x => {
    const v = Math.max(0, Math.min(totalKm, x));
    const s = segs.find(g => v <= g.km1 + 1e-9) || segs[segs.length - 1];
    return lerp(v, s.km0, s.km1, s.m0, s.m1);
  };
  const kmAt = m => {
    const v = Math.max(0, Math.min(totalMin, m));
    const s = segs.find(g => v <= g.m1 + 1e-9) || segs[segs.length - 1];
    return lerp(v, s.m0, s.m1, s.km0, s.km1);
  };
  const clock = x => departAt + minAt(x) * 60000;
  return Object.assign(clock, { minAt, kmAt, totalKm, totalMin, departAt });
}

/**
 * Where a meal or a break is wanted, as minutes of driving from departure. A meal target sits at the middle of each meal window
 * ([['11:30','13:30'], ...] in the zone tz) the drive crosses; a rest target every breakEveryMin of driving unless the drive ends
 * within 30 min after it. Under 60 min of driving there are none. Sorted by time; meals carry label 'lunch' or 'dinner'.
 */
function breakTargets({ totalMin, departAt, breakEveryMin = 120, mealWindows = [], tz }) {
  if (!(totalMin >= MIN_TRIP_MIN)) return [];
  const out = [];
  const day = tzParts(departAt, tz);
  for (let off = 0; off <= Math.ceil(totalMin / 1440) + 1; off++) {
    for (const [from, to] of mealWindows) {
      const [fh, fm] = from.split(':').map(Number), [th, tm] = to.split(':').map(Number);
      const s = (zonedMs(day.y, day.mo, day.d + off, fh, fm, tz) - departAt) / 60000;
      const e = (zonedMs(day.y, day.mo, day.d + off, th, tm, tz) - departAt) / 60000;
      const lo = Math.max(s, MEAL_EDGE_MIN), hi = Math.min(e, totalMin - MEAL_EDGE_MIN);
      if (hi < lo) continue;
      const mid = (s + e) / 2;
      out.push({ kind: 'meal', atMin: mid >= lo && mid <= hi ? mid : (lo + hi) / 2, label: fh < 16 ? 'lunch' : 'dinner' });
    }
  }
  if (breakEveryMin > 0) for (let m = breakEveryMin; m <= totalMin - BREAK_TAIL_MIN; m += breakEveryMin) out.push({ kind: 'rest', atMin: m });
  return out.sort((a, b) => a.atMin - b.atMin);
}

const ratingText = c => (num(c.rating) !== null ? `, rated ${c.rating}` : '');
const hoursText = min => `${Math.round(min / 6) / 10} h`;

// Best place for a target: a rating of 4.0 or more within 20 min of it first, then the nearest in time (no more than 45 min away).
function pick(list, atMin, clock) {
  const near = (list || []).filter(c => num(c.km) !== null)
    .map(c => ({ c, d: Math.abs(clock.minAt(c.km) - atMin) })).filter(x => x.d <= MAX_CANDIDATE_MIN).sort((a, b) => a.d - b.d);
  return (near.find(x => x.d <= NEAR_TARGET_MIN && num(x.c.rating) >= GOOD_RATING) || near[0])?.c || null;
}

/**
 * Fuel stops, meal and break targets and their candidate places in, stops out. fuelStops: [{ name, lat, lon, km, reason, fuel, rating }]
 * candidates: { food, rest }, each [{ name, lat, lon, km, rating? }] already placed on the route. A fuel stop within mergeWithinMin of a
 * target takes that target's kind instead of a second stop; a break within mergeWithinMin of a meal is dropped (the meal is the break).
 * Returns [{ kinds, name, lat, lon, km, at, reason, fuel, rating }] by km.
 */
function chooseStops({ fuelStops = [], targets = [], candidates = {}, clock, mergeWithinMin = 30 }) {
  const stops = fuelStops.map(f => ({ kinds: ['fuel'], name: f.name, lat: f.lat, lon: f.lon, km: f.km, reason: f.reason, fuel: f.fuel ?? null, rating: num(f.rating) }));
  const meals = targets.filter(t => t.kind === 'meal');
  const place = (t, list, kind, reason) => {
    const merge = (s, c) => { if (!s.kinds.includes(kind)) s.kinds.push(kind); s.reason += `; ${reason(c)}`; };
    const nearFuel = stops.filter(s => s.kinds.includes('fuel') && Math.abs(clock.minAt(s.km) - t.atMin) <= mergeWithinMin)
      .sort((a, b) => Math.abs(clock.minAt(a.km) - t.atMin) - Math.abs(clock.minAt(b.km) - t.atMin))[0];
    if (nearFuel) { merge(nearFuel, nearFuel); return; }
    const c = pick(list, t.atMin, clock);
    const same = c && stops.find(s => Math.abs(s.km - c.km) < SAME_PLACE_KM);   // the best place is already a stop
    if (same) merge(same, c);
    else if (c) stops.push({ kinds: [kind], name: c.name, lat: c.lat, lon: c.lon, km: c.km, reason: reason(c), fuel: null, rating: num(c.rating) });
  };
  for (const t of meals) place(t, candidates.food, 'food', c => `${t.label === 'dinner' ? 'Dinner' : 'Lunch'} time${ratingText(c)}`);
  for (const t of targets.filter(x => x.kind === 'rest')) {
    if (meals.some(m => Math.abs(m.atMin - t.atMin) <= mergeWithinMin)) continue;
    place(t, candidates.rest, 'rest', c => `Break after about ${hoursText(clock.minAt(c.km))} of driving`);
  }
  return stops.sort((a, b) => a.km - b.km).map(s => ({ ...s, at: Math.round(clock(s.km)) }));
}

module.exports = { driveClock, breakTargets, chooseStops, MIN_TRIP_MIN, MIN_TRIP_KM };
