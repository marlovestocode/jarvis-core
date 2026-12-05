const test = require('node:test');
const assert = require('node:assert/strict');
const geo = require('../src/core/trips/geo');
const sun = require('../src/core/trips/sun');
const { zonedMs } = require('../src/core/trips/planner/format');
const { routeAxis } = require('../src/core/trips/planner/project');
const { effectiveMpg, planFuel } = require('../src/core/trips/planner/fuel');
const { driveClock, breakTargets, chooseStops } = require('../src/core/trips/planner/stops');
const { warnings } = require('../src/core/trips/planner/warnings');
const { composePlan, planText, planFacts, pickDeparture, diffPlans } = require('../src/core/trips/planner/compose');

const TZ = 'America/Chicago', TZ_MT = 'America/Denver';
const local = (y, mo, d, h, mi, tz = TZ) => zonedMs(y, mo, d, h, mi, tz);

// A straight route along a parallel (east or west), points about every 5 km, one leg at a steady speed.
function lineRoute({ km, kmh = 100, departAt, lat = 32.4, lon = -100, west = false, traffic = [], tolls = [] }) {
  const kmPerDeg = 111.32 * Math.cos(lat * Math.PI / 180);
  const n = Math.round(km / 5);
  const points = Array.from({ length: n + 1 }, (_, i) => ({ lat, lon: lon + (west ? -1 : 1) * (km * i / n) / kmPerDeg }));
  const lengthKm = geo.cumulative(points).at(-1);
  const travelMin = lengthKm / kmh * 60;
  return {
    lengthKm, travelMin, noTrafficMin: travelMin, delayMin: 0, departAt, arriveAt: departAt + travelMin * 60000, points,
    legs: [{ lengthKm, travelMin, fromIdx: 0, toIdx: n }], traffic, tolls,
  };
}
const placeAt = (route, km, offKm = 0) => {
  const p = geo.pointAt(route.points, geo.cumulative(route.points), km);
  return { lat: p.lat + offKm / 111.32, lon: p.lon };
};

const walk = (v, path, fn) => {
  if (typeof v === 'number') fn(v, path);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`, fn);
};
const noNaN = plan => walk(plan, 'plan', (n, p) => assert.ok(Number.isFinite(n), `${p} is ${n}`));

test('effectiveMpg lowers mpg above 60 mph and labels it estimated', () => {
  const car = { cityMpg: 20, hwyMpg: 30, combMpg: 24 };
  const at60 = effectiveMpg(car, { hwyShare: 1, cruiseMph: 60 });
  const at80 = effectiveMpg(car, { hwyShare: 1, cruiseMph: 80 });
  assert.equal(at60.mpg, 30);
  assert.ok(Math.abs(at80.factors.speed - 0.7) < 1e-9);
  assert.ok(Math.abs(at80.mpg - 21) < 1e-9);
  assert.equal(at80.estimated, true);
  assert.equal(effectiveMpg(car, { hwyShare: 0.5, cruiseMph: 60 }).factors.base, 25);
});

test('effectiveMpg falls back across hwy, comb and city and never guesses', () => {
  assert.equal(effectiveMpg({ cityMpg: null, hwyMpg: null, combMpg: 26 }, { hwyShare: 0.5, cruiseMph: 60 }).mpg, 26);
  assert.equal(effectiveMpg({ cityMpg: 18, hwyMpg: null, combMpg: null }, { hwyShare: 0.8, cruiseMph: 60 }).mpg, 18);
  const none = effectiveMpg({ cityMpg: null, hwyMpg: null, combMpg: null }, {});
  assert.equal(none.mpg, null);
  assert.equal(none.estimated, true);
});

const FUEL = { routeKm: 400, tankGal: 12, reserveGal: 3, mpg: 25 };

test('planFuel fills up when no cheaper station is reachable', () => {
  const r = planFuel({ ...FUEL, startGal: 12, stations: [
    { id: 'a', km: 100, detourKm: 0, priceUsd: 2.5, priceSource: 'pump' },
    { id: 'b', km: 220, detourKm: 0, priceUsd: 2.7, priceSource: 'pump' },
  ] });
  assert.deepEqual(r.stops.map(s => s.id), ['a', 'b']);
  assert.equal(r.stops[0].why, 'fill');
  assert.ok(Math.abs(r.stops[0].buyGal - 4) < 1e-9);
  assert.ok(Math.abs(r.stops[0].costUsd - 10) < 1e-9);
  assert.equal(r.infeasible.length, 0);
  assert.ok(r.arriveGal >= 3 - 1e-9);
});

test('planFuel buys only enough to reach a cheaper station', () => {
  const r = planFuel({ ...FUEL, startGal: 7, stations: [
    { id: 'near', km: 100, detourKm: 0, priceUsd: 3.0, priceSource: 'pump' },
    { id: 'cheap', km: 200, detourKm: 0, priceUsd: 2.5, priceSource: 'pump' },
  ] });
  assert.equal(r.stops[0].id, 'near');
  assert.equal(r.stops[0].why, 'cheaper-ahead');
  assert.ok(Math.abs(r.stops[0].buyGal - 4) < 1e-9, `bought ${r.stops[0].buyGal}`);   // 3 gal reserve + 4 gal to km 200, minus 3 gal on arrival
  assert.equal(r.stops[1].id, 'cheap');
  assert.equal(r.infeasible.length, 0);
});

test('planFuel never plans below reserve and reports an infeasible stretch', () => {
  const r = planFuel({ ...FUEL, startGal: 12, stations: [
    { id: 'a', km: 50, detourKm: 0, priceUsd: 2.6, priceSource: 'pump' },
    { id: 'b', km: 300, detourKm: 0, priceUsd: 2.6, priceSource: 'pump' },
  ] });
  assert.deepEqual(r.infeasible, [{ fromKm: 50, toKm: 300 }]);
  assert.ok(r.stops[0].arriveGal >= 3 - 1e-9);
  const lone = planFuel({ ...FUEL, startGal: 12, stations: [] });
  assert.deepEqual(lone.infeasible, [{ fromKm: 0, toKm: 400 }]);
});

test('planFuel with no prices goes farthest and costs null', () => {
  const r = planFuel({ ...FUEL, startGal: 12, stations: [100, 150, 220].map(km => ({ id: `s${km}`, km, detourKm: 0, priceUsd: null, priceSource: null })) });
  assert.equal(r.stops[0].id, 's220');
  assert.equal(r.stops[0].costUsd, null);
  assert.equal(r.infeasible.length, 0);
});

test('planFuel with equal regional prices still goes farthest and keeps the cost', () => {
  const r = planFuel({ ...FUEL, startGal: 12, stations: [100, 220].map(km => ({ id: `s${km}`, km, detourKm: km === 220 ? 2 : 0, priceUsd: 2.7, priceSource: 'regional' })) });
  assert.equal(r.stops[0].id, 's220');
  assert.ok(r.stops[0].costUsd > 0);
});

test('planFuel counts the detour in fuel and in the choice', () => {
  const r = planFuel({ ...FUEL, startGal: 12, stations: [
    { id: 'direct', km: 150, detourKm: 0, priceUsd: 2.80, priceSource: 'pump' },
    { id: 'far', km: 160, detourKm: 6, priceUsd: 2.78, priceSource: 'pump' },   // 12 km round trip eats the 2 cent saving
  ] });
  assert.equal(r.stops[0].id, 'direct');
});

test('short trip has no stops', () => {
  const route = lineRoute({ km: 40, departAt: local(2026, 12, 1, 11, 0) });
  const plan = composePlan({
    route, origin: { name: 'Home', exact: true }, dest: { name: 'Town', lat: 32.4, lon: -99.8 },
    vehicle: { label: 'Car', cityMpg: 20, hwyMpg: 30, tankGal: 12, fuelGrade: 'regular' },
    candidates: { food: [{ ...placeAt(route, 20), name: 'Cafe', rating: 4.8 }], fuel: [{ ...placeAt(route, 20), name: 'Gas', detourSec: 60 }] },
  });
  assert.deepEqual(plan.stops, []);
  assert.deepEqual(breakTargets({ totalMin: 55, departAt: route.departAt, breakEveryMin: 120, mealWindows: [['11:30', '13:30']], tz: TZ }), []);
});

test('a drive across noon gets a meal stop at a 4+ rated place', () => {
  const route = lineRoute({ km: 450, departAt: local(2026, 12, 1, 9, 0) });     // 270 min; lunch window middle at 12:30 = km 350
  const clock = driveClock(route, route.departAt);
  const targets = breakTargets({ totalMin: clock.totalMin, departAt: route.departAt, breakEveryMin: 120, mealWindows: [['11:30', '13:30'], ['17:30', '19:30']], tz: TZ });
  const meal = targets.filter(t => t.kind === 'meal');
  assert.equal(meal.length, 1);
  assert.ok(Math.abs(meal[0].atMin - 210) < 1e-6);
  const food = [
    { name: 'Nearest 3.5', ...placeAt(route, 340), km: 340, rating: 3.5 },
    { name: 'Good 4.6', ...placeAt(route, 320), km: 320, rating: 4.6 },
    { name: 'Too far 4.9', ...placeAt(route, 150), km: 150, rating: 4.9 },
  ];
  const stops = chooseStops({ fuelStops: [], targets, candidates: { food, rest: [] }, clock, mergeWithinMin: 30 });
  assert.equal(stops.length, 1);
  assert.equal(stops[0].name, 'Good 4.6');
  assert.deepEqual(stops[0].kinds, ['food']);
  assert.match(stops[0].reason, /Lunch/);
  assert.match(stops[0].reason, /rated 4\.6/);
});

test('without a rated place in reach the nearest food place is used', () => {
  const route = lineRoute({ km: 450, departAt: local(2026, 12, 1, 9, 0) });
  const clock = driveClock(route, route.departAt);
  const targets = [{ kind: 'meal', atMin: 210, label: 'lunch' }];
  const stops = chooseStops({ fuelStops: [], targets, candidates: { food: [{ name: 'A', lat: 1, lon: 1, km: 330, rating: 3.2 }, { name: 'B', lat: 1, lon: 1, km: 250, rating: 3.9 }] }, clock });
  assert.equal(stops[0].name, 'A');
});

test('a fuel stop near the meal merges into one stop with kinds fuel and food', () => {
  const route = lineRoute({ km: 450, departAt: local(2026, 12, 1, 9, 0) });
  const clock = driveClock(route, route.departAt);
  const fuelStops = [{ name: 'Shell', ...placeAt(route, 330), km: 330, reason: 'Fuel: about 30% left here, fill up', fuel: { buyGal: 8, priceUsd: 2.6, priceSource: 'pump', costUsd: 20.8 }, rating: null }];
  const food = [{ name: 'Diner', ...placeAt(route, 300), km: 300, rating: 4.7 }];
  const stops = chooseStops({ fuelStops, targets: [{ kind: 'meal', atMin: 210, label: 'lunch' }], candidates: { food, rest: [] }, clock, mergeWithinMin: 30 });
  assert.equal(stops.length, 1);
  assert.deepEqual(stops[0].kinds, ['fuel', 'food']);
  assert.equal(stops[0].name, 'Shell');
  assert.match(stops[0].reason, /Fuel/);
  assert.match(stops[0].reason, /Lunch/);
  assert.equal(stops[0].fuel.buyGal, 8);
});

test('a 5 h drive gets breaks about every 120 min', () => {
  const t = breakTargets({ totalMin: 300, departAt: local(2026, 12, 1, 14, 0), breakEveryMin: 120, mealWindows: [], tz: TZ });
  assert.deepEqual(t.map(x => [x.kind, x.atMin]), [['rest', 120], ['rest', 240]]);
  const route = lineRoute({ km: 500, departAt: local(2026, 12, 1, 14, 0) });
  const clock = driveClock(route, route.departAt);
  const rest = [100, 200, 300, 400].map(km => ({ name: `R${km}`, ...placeAt(route, km), km }));
  const stops = chooseStops({ targets: t, candidates: { food: [], rest }, clock });
  assert.deepEqual(stops.map(s => s.name), ['R200', 'R400']);
  assert.ok(stops.every(s => s.kinds[0] === 'rest' && /Break after about 2 h/.test(stops[0].reason)));
});

test('driveClock spreads each leg minutes along its length and returns the same time at the ends', () => {
  const route = { lengthKm: 100, travelMin: 90, departAt: 1000000, legs: [{ lengthKm: 40, travelMin: 60 }, { lengthKm: 60, travelMin: 30 }] };
  const clock = driveClock(route, route.departAt);
  assert.equal(clock(0), 1000000);
  assert.equal(clock(40), 1000000 + 60 * 60000);
  assert.equal(clock(70), 1000000 + 75 * 60000);
  assert.equal(clock(100), 1000000 + 90 * 60000);
  assert.ok(Math.abs(clock.kmAt(75) - 70) < 1e-9);
});

const DEST = { name: 'Dallas', lat: 32.78, lon: -96.8, tz: TZ };

// A time near sunrise at the equinox, when the sun comes up due east: 3 to 8 degrees up.
const risen = (lat, lon) => {
  for (let m = 6 * 60; m < 9 * 60; m += 5) {
    const ms = local(2026, 3, 21, 0, 0) + m * 60000;
    const e = sun.sunPosition(ms, lat, lon).elevation;
    if (e > 3 && e < 8) return ms;
  }
  throw new Error('no sunrise window found');
};

test('glare heading east at sunrise is flagged, west at noon is not', () => {
  const east = lineRoute({ km: 200, departAt: risen(32.4, -100) });
  const eClock = driveClock(east, east.departAt);
  const w = warnings({ route: east, clock: eClock, dest: DEST, origin: { tz: TZ }, stops: [{ name: 'Weatherford', km: 90 }] });
  const g = w.filter(x => x.kind === 'glare');
  assert.equal(g.length, 1);
  assert.match(g[0].text, /^Sun glare heading east from about \d{1,2}:\d{2} [AP]M to \d{1,2}:\d{2} [AP]M near /);

  const west = lineRoute({ km: 200, west: true, departAt: local(2026, 12, 1, 11, 30), lon: -97 });
  const none = warnings({ route: west, clock: driveClock(west, west.departAt), dest: DEST, origin: { tz: TZ } });
  assert.equal(none.filter(x => x.kind === 'glare').length, 0);
});

test('glare names the destination when no stop is nearer', () => {
  const east = lineRoute({ km: 200, departAt: risen(32.4, -100) });
  const w = warnings({ route: east, clock: driveClock(east, east.departAt), dest: DEST, origin: { tz: TZ } });
  assert.match(w.find(x => x.kind === 'glare').text, /near Dallas$/);
});

test('arrival after civil dusk adds a dark warning', () => {
  const route = lineRoute({ km: 300, departAt: local(2026, 12, 1, 16, 0), lat: 32.78, lon: -99.8 });
  const w = warnings({ route, clock: driveClock(route, route.departAt), dest: { ...DEST, lon: -97 }, origin: { tz: TZ } });
  const dark = w.filter(x => x.kind === 'dark');
  assert.equal(dark.length, 1);
  assert.match(dark[0].text, /after dark/);
  const day = lineRoute({ km: 300, departAt: local(2026, 12, 1, 9, 0), lat: 32.78, lon: -99.8 });
  assert.equal(warnings({ route: day, clock: driveClock(day, day.departAt), dest: { ...DEST, lon: -97 }, origin: { tz: TZ } }).filter(x => x.kind === 'dark').length, 0);
});

test('toll sections add one toll warning', () => {
  const route = lineRoute({ km: 100, departAt: local(2026, 12, 1, 12, 0), tolls: [{ fromIdx: 2, toIdx: 5 }, { fromIdx: 9, toIdx: 12 }] });
  const w = warnings({ route, clock: driveClock(route, route.departAt), dest: DEST, origin: {} });
  assert.equal(w.filter(x => x.kind === 'toll').length, 1);
});

test('jam sections become traffic warnings with delay, closures their own kind', () => {
  const route = lineRoute({
    km: 100, departAt: local(2026, 12, 1, 12, 0),
    traffic: [{ fromIdx: 4, toIdx: 8, kind: 'jam', delayMin: 12 }, { fromIdx: 12, toIdx: 13, kind: 'slow', delayMin: 1 }, { fromIdx: 15, toIdx: 16, kind: 'closed', delayMin: 0 }],
  });
  const w = warnings({ route, clock: driveClock(route, route.departAt), dest: DEST, origin: {}, stops: [{ name: 'Mineral Wells', km: 20 }] });
  const jam = w.filter(x => x.kind === 'traffic');
  assert.equal(jam.length, 1);
  assert.match(jam[0].text, /Heavy traffic near Mineral Wells, about 12 min of delay/);
  assert.equal(w.filter(x => x.kind === 'closure').length, 1);
});

test('a destination zone that differs from the start zone adds a tz warning, severe weather and alerts are listed', () => {
  const route = lineRoute({ km: 100, departAt: local(2026, 12, 1, 12, 0) });
  const weather = [
    { lat: 32.4, lon: -100, at: route.departAt, tz: TZ, words: 'Clear', severe: false },
    { lat: 32.4, lon: -99.5, at: route.departAt + 3600000, tz: TZ, words: 'Thunderstorm', severe: true },
    { lat: 32.4, lon: -99.4, at: route.departAt + 3700000, tz: TZ, words: 'Thunderstorm', severe: true },
  ];
  const alerts = [{ event: 'Tornado Watch', severity: 'Severe', headline: 'Tornado Watch until 6 PM', km: 40, stale: false }];
  const w = warnings({ route, clock: driveClock(route, route.departAt), weather, alerts, dest: { ...DEST, tz: TZ_MT }, origin: { tz: TZ } });
  assert.match(w.find(x => x.kind === 'tz').text, /1 hour behind/);
  assert.equal(w.filter(x => x.kind === 'weather').length, 1);
  assert.match(w.find(x => x.kind === 'alert').text, /Tornado Watch/);
  const same = warnings({ route, clock: driveClock(route, route.departAt), dest: DEST, origin: { tz: TZ } });
  assert.equal(same.filter(x => x.kind === 'tz').length, 0);
});

test('routeAxis places a station by km along the route and how far off it is', () => {
  const route = lineRoute({ km: 100, departAt: 0 });
  const ax = routeAxis(route);
  const p = ax.project(placeAt(route, 42, 3));
  assert.ok(Math.abs(p.km - 42) < 0.5, `km ${p.km}`);
  assert.ok(Math.abs(p.offKm - 3) < 0.1, `off ${p.offKm}`);
});

const CAR = { label: 'Camry', cityMpg: 28, hwyMpg: 39, combMpg: 32, tankGal: 14.5, tankSource: 'web', fuelGrade: 'regular' };

function trip(extra = {}) {
  const route = lineRoute({ km: 450, departAt: local(2026, 12, 1, 9, 0), lon: -100 });
  return { route, inputs: {
    id: 't1', rev: 1, createdAt: 1, checkedAt: 2, route, origin: { name: 'Abilene', lat: 32.4, lon: -100, exact: true, tz: TZ },
    dest: { name: 'Dallas', address: 'Dallas, TX', lat: 32.78, lon: -96.8 }, vehicle: CAR, startFuel: 'full',
    candidates: { fuel: [], gas: [], food: [] }, weather: [], alerts: [], googleKey: true, ...extra,
  } };
}

test('plan without Google and EIA names what is missing and has no NaN', () => {
  const { inputs } = trip({ googleKey: false, vehicle: { ...CAR, tankGal: null }, origin: { name: 'Abilene', exact: false } });
  const plan = composePlan(inputs);
  for (const m of ['fuel cost (no price source)', 'food ratings (no Google key)', 'tank size not confirmed', 'home address not set: times are from central Abilene']) {
    assert.ok(plan.missing.includes(m), `missing ${m}: ${plan.missing}`);
  }
  assert.equal(plan.fuel.costUsd, null);
  assert.equal(plan.fuel.reserveOk, null);
  assert.equal(plan.origin.exact, false);
  assert.equal(plan.stops.filter(s => s.kinds.includes('fuel')).length, 0);
  noNaN(plan);
});

test('regional average from EIA is labelled when there is no Google key', () => {
  const { inputs } = trip({ googleKey: false, eia: { usdPerGal: 2.71, area: 'Texas', week: '2026-11-30' } });
  const plan = composePlan(inputs);
  assert.ok(plan.missing.includes('pump prices (no Google key): regional averages shown'));
  assert.ok(!plan.missing.includes('fuel cost (no price source)'));
  assert.equal(plan.fuel.priceSource, 'regional');
  assert.ok(plan.fuel.costUsd > 0);
  noNaN(plan);
});

test('a car with no mpg reports fuel use missing and invents no number', () => {
  const { inputs } = trip({ vehicle: { ...CAR, cityMpg: null, hwyMpg: null, combMpg: null } });
  const plan = composePlan(inputs);
  assert.ok(plan.missing.includes('fuel use (no MPG for this car)'));
  assert.equal(plan.fuel.gallons, null);
  assert.equal(plan.fuel.costUsd, null);
  assert.equal(plan.vehicle.mpg, null);
  assert.equal(plan.vehicle.mpgEstimated, true);
  noNaN(plan);
});

test('a priced trip carries the Plan contract fields, pump prices and a merged fuel and lunch stop', () => {
  const route = lineRoute({ km: 450, departAt: local(2026, 12, 1, 9, 0), lon: -100 });
  const small = { ...CAR, tankGal: 9, hwyMpg: 30, cityMpg: 25, combMpg: 27 };   // about 270 km of fuel above the reserve: one stop needed
  const gas = [140, 320].map((km, i) => ({ ...placeAt(route, km, 0.5), name: ['Shell', "Buc-ee's"][i], rating: [3.9, 4.5][i], fuel: { regular: [2.69, 2.59][i], updatedAt: 1 } }));
  const food = [{ ...placeAt(route, 340), name: 'Diner', rating: 4.7 }];
  const plan = composePlan({
    id: 'p', rev: 3, createdAt: 10, checkedAt: 20, route, origin: { name: 'Abilene', lat: 32.4, lon: -100, exact: true, tz: TZ },
    dest: { name: 'Dallas', address: 'Dallas, TX', lat: 32.78, lon: -96.8, tz: TZ }, vehicle: small, startFuel: 'full', googleKey: true,
    candidates: { fuel: [], gas, food }, advice: { bestAt: route.departAt - 3600000, savingMin: 25, text: 'Leave an hour early to save 25 min' },
  });
  for (const k of ['id', 'rev', 'createdAt', 'checkedAt', 'stale', 'origin', 'dest', 'vehicle', 'depart', 'arrive', 'summary', 'alternatives', 'route', 'stops', 'fuel', 'weather', 'warnings', 'missing']) assert.ok(k in plan, k);
  assert.deepEqual(Object.keys(plan.vehicle), ['label', 'mpg', 'mpgEstimated', 'tankGal', 'tankSource', 'startFuel', 'fuelGrade']);
  assert.deepEqual(Object.keys(plan.summary), ['km', 'travelMin', 'noTrafficMin', 'delayMin']);
  assert.deepEqual(plan.stops.map(s => s.kinds), [['fuel', 'rest'], ['fuel', 'food']]);
  const merged = plan.stops[1];
  assert.equal(merged.name, "Buc-ee's");
  assert.equal(merged.fuel.priceSource, 'pump');
  assert.equal(merged.fuel.priceUsd, 2.59);
  assert.equal(merged.rating, 4.5);
  assert.match(merged.reason, /Fuel.*; Lunch time/);
  assert.equal(plan.fuel.priceSource, 'pump');
  assert.equal(plan.fuel.reserveOk, true);
  assert.ok(plan.route.points.length > 10 && Array.isArray(plan.route.points[0]));
  assert.ok(!plan.missing.includes('food ratings (no Google key)'));
  noNaN(plan);
});

test('a stretch with no station is a loud fuel warning and reserveOk false', () => {
  const route = lineRoute({ km: 450, departAt: local(2026, 12, 1, 9, 0), lon: -100 });
  const plan = composePlan({
    route, origin: { name: 'A', exact: true }, dest: { name: 'B' }, vehicle: { ...CAR, tankGal: 9, hwyMpg: 30, cityMpg: 25 },
    candidates: { fuel: [], gas: [], food: [] }, googleKey: true,
  });
  assert.equal(plan.fuel.reserveOk, false);
  assert.equal(plan.fuel.infeasible.length, 1);
  assert.ok(plan.warnings.some(w => w.kind === 'fuel' && /reserve/.test(w.text)));
});

test('a route over 2000 points is cut and traffic indexes follow', () => {
  const route = lineRoute({ km: 4000, departAt: local(2026, 12, 1, 9, 0) });
  route.points = Array.from({ length: 2600 }, (_, i) => ({ lat: 32.4 + 0.0002 * Math.sin(i / 50), lon: -100 + i * 0.012 }));
  route.lengthKm = geo.cumulative(route.points).at(-1);
  route.traffic = [{ fromIdx: 1000, toIdx: 1100, kind: 'jam', delayMin: 9 }];
  route.tolls = [{ fromIdx: 2000, toIdx: 2100 }];
  const plan = composePlan({ route, origin: { name: 'A', exact: true }, dest: { name: 'B' }, vehicle: null, googleKey: true });
  assert.ok(plan.route.points.length <= 2000);
  const t = plan.route.traffic[0], last = plan.route.points.length - 1;
  assert.ok(t.from >= 0 && t.to <= last && t.from <= t.to);
  assert.ok(plan.route.points[t.from][1] > -100 + 900 * 0.012 && plan.route.points[t.from][1] < -100 + 1100 * 0.012);
  assert.ok(plan.route.tolls[0].to <= last);
});

test('pickDeparture returns null when the saving is under 5 min', () => {
  const t0 = local(2026, 12, 1, 7, 0);
  const s = [0, 30, 60, 90].map((m, i) => ({ departAt: t0 + m * 60000, travelMin: [100, 98, 97, 99][i] }));
  assert.equal(pickDeparture(s, t0 + 90 * 60000), null);
  const saved = pickDeparture([{ departAt: t0, travelMin: 100 }, { departAt: t0 + 3600000, travelMin: 75 }], t0, { tz: TZ });
  assert.equal(saved.bestAt, t0 + 3600000);
  assert.equal(saved.savingMin, 25);
  assert.match(saved.text, /8:00 AM instead of 7:00 AM saves about 25 min/);
  assert.equal(pickDeparture([], t0), null);
});

test('diffPlans reports eta change of 12 min and ignores 6 min', () => {
  const { inputs } = trip();
  const prev = composePlan(inputs);
  const later = (min, extra = {}) => composePlan({ ...inputs, route: { ...inputs.route, arriveAt: inputs.route.arriveAt + min * 60000 }, ...extra });
  const d12 = diffPlans(prev, later(12));
  assert.equal(d12.length, 1);
  assert.equal(d12[0].kind, 'eta');
  assert.equal(d12[0].deltaMin, 12);
  assert.deepEqual(diffPlans(prev, later(6)), []);
  assert.equal(diffPlans(prev, later(-15))[0].deltaMin, -15);
});

test('diffPlans reports a faster alternative, a new alert and a new closure once', () => {
  const { inputs, route } = trip();
  const prev = composePlan(inputs);
  const faster = composePlan({ ...inputs, alternatives: [{ ...route, travelMin: route.travelMin - 14, lengthKm: 440 }], alerts: [{ event: 'Flood Warning', headline: 'Flood Warning for the Brazos', km: 100 }] });
  const kinds = diffPlans(prev, faster).map(d => d.kind);
  assert.deepEqual(kinds.sort(), ['alert', 'faster']);
  assert.deepEqual(diffPlans(faster, faster), []);
  const closed = composePlan({ ...inputs, route: { ...route, traffic: [{ fromIdx: 5, toIdx: 6, kind: 'closed', delayMin: 0 }] } });
  assert.deepEqual(diffPlans(prev, closed).map(d => d.kind), ['closure']);
});

test('planText contains arrival, stops with reasons, and price source labels', () => {
  const route = lineRoute({ km: 450, departAt: local(2026, 12, 1, 9, 0), lon: -100 });
  const gas = [140, 320].map((km, i) => ({ ...placeAt(route, km), name: ['Shell', "Buc-ee's"][i], rating: 4.5, fuel: { regular: [2.69, 2.59][i], updatedAt: 1 } }));
  const plan = composePlan({
    route, origin: { name: 'Abilene', exact: true, tz: TZ }, dest: { name: 'Dallas', lat: 32.78, lon: -96.8, tz: TZ },
    vehicle: { ...CAR, tankGal: 9, hwyMpg: 30, cityMpg: 25 }, candidates: { gas }, googleKey: true, eia: { usdPerGal: 2.7 },
  });
  const text = planText(plan, { miles: true, clock24: false });
  assert.match(text, /Trip to Dallas: 27\d mi/);
  assert.match(text, /arrive about \d{1,2}:\d{2} [AP]M/);
  assert.match(text, /Buc-ee's/);
  assert.match(text, /Fuel: about \d+% left here/);
  assert.match(text, /\$2\.59\/gal \(pump price\)/);
  assert.match(text, /Fuel: about [\d.]+ gal, about \$[\d.]+ \(pump price\)/);
  const km = planText(plan, { miles: false });
  assert.match(km, /Trip to Dallas: 4\d\d km/);
  assert.match(planText(plan, { clock24: true }), /arrive about \d{2}:\d{2}/);
});

test('planText labels a regional average', () => {
  const { inputs } = trip({ eia: { usdPerGal: 2.71 }, googleKey: false });
  assert.match(planText(composePlan(inputs)), /\(regional average\)/);
});

test('planFacts says "assuming you leave with a full tank" when startFuel is full', () => {
  const { inputs } = trip({ eia: { usdPerGal: 2.71 } });
  const facts = planFacts(composePlan(inputs), { miles: true });
  assert.ok(Array.isArray(facts) && facts.every(f => typeof f === 'string'));
  assert.ok(facts.some(f => f.includes('assuming you leave with a full tank')));
  const half = planFacts(composePlan({ ...inputs, startFuel: 0.5 }), {});
  assert.ok(half.some(f => f.includes('assuming you leave with 50% of a tank')));
});

test('a time zone change shows zone names in the written plan', () => {
  const { inputs } = trip({ dest: { name: 'El Paso', lat: 31.76, lon: -106.49, tz: TZ_MT } });
  const plan = composePlan(inputs);
  assert.ok(plan.warnings.some(w => w.kind === 'tz'));
  assert.match(planText(plan), /arrive about \d{1,2}:\d{2} [AP]M M[SD]T/);
});

test('planFuel skips a trivial top-up at a slightly cheaper station right after the start', () => {
  const r = planFuel({ ...FUEL, startGal: 12, stations: [
    { id: 'a', km: 1, detourKm: 0, priceUsd: 2.0, priceSource: 'pump' },
    { id: 'b', km: 200, detourKm: 0, priceUsd: 2.5, priceSource: 'pump' },
  ] });
  assert.deepEqual(r.stops.map(s => s.id), ['b']);
  assert.ok(r.stops.every(s => s.buyGal >= 1));
  assert.equal(r.infeasible.length, 0);
});

test('planFuel keeps a small purchase when the car could not go on without it', () => {
  // 9.2 gal at km 0 with a 3 gal reserve reaches km 155; the only station is at km 150 and the trip needs 0.5 gal more than it has
  const r = planFuel({ routeKm: 175, tankGal: 12, reserveGal: 3, mpg: 25, startGal: 9.2, stations: [{ id: 'a', km: 150, detourKm: 0, priceUsd: 2.5, priceSource: 'pump' }] });
  assert.deepEqual(r.stops.map(s => s.id), ['a']);
  assert.ok(r.stops[0].buyGal > 0 && r.stops[0].buyGal < 1);
  assert.ok(r.arriveGal >= 3 - 1e-9);
});

test('glare is found when the heading and the sun straddle north (0/360)', () => {
  // Midsummer midnight sun at 68 N: low and due north. Heading about 354 degrees, sun azimuth either side of 0.
  const base = Date.UTC(2026, 5, 21, 21, 0);
  let departAt = null;
  for (let m = 0; m < 180 && departAt === null; m += 5) {
    const s = sun.sunPosition(base + m * 60000, 68, 20);
    if (s.elevation > 0.3 && (s.azimuth > 340 || s.azimuth < 20)) departAt = base + m * 60000;
  }
  assert.ok(departAt, 'no low northern sun found');
  const points = Array.from({ length: 60 }, (_, i) => ({ lat: 68 + i * 0.02, lon: 20 - i * 0.0025 }));
  const lengthKm = geo.cumulative(points).at(-1);
  const route = { lengthKm, travelMin: lengthKm, noTrafficMin: lengthKm, delayMin: 0, departAt, points, legs: [{ lengthKm, travelMin: lengthKm }], traffic: [], tolls: [] };
  const h = routeAxis(route).headingAt(0);
  assert.ok(h > 340 && h < 360, `heading ${h}`);
  const w = warnings({ route, clock: driveClock(route, departAt), dest: { name: 'Nordkapp', lat: 69, lon: 20, tz: 'Europe/Oslo' }, origin: { tz: 'Europe/Oslo' } });
  assert.match(w.find(x => x.kind === 'glare').text, /^Sun glare heading north /);
});

test('pickDeparture compares the unrounded saving: 4.6 min is null, exactly 5 is kept', () => {
  const t0 = local(2026, 12, 1, 7, 0);
  assert.equal(pickDeparture([{ departAt: t0, travelMin: 100 }, { departAt: t0 + 1800000, travelMin: 95.4 }], t0), null);
  const five = pickDeparture([{ departAt: t0, travelMin: 100 }, { departAt: t0 + 1800000, travelMin: 95 }], t0);
  assert.equal(five.savingMin, 5);
  assert.equal(five.bestAt, t0 + 1800000);
});

test('diffPlans reports an arrival change of exactly 10 min but not 9.9', () => {
  const { inputs } = trip();
  const prev = composePlan(inputs);
  const later = min => composePlan({ ...inputs, route: { ...inputs.route, arriveAt: inputs.route.arriveAt + min * 60000 } });
  assert.deepEqual(diffPlans(prev, later(10)).map(d => [d.kind, d.deltaMin]), [['eta', 10]]);
  assert.deepEqual(diffPlans(prev, later(9.9)), []);
  assert.deepEqual(diffPlans(prev, later(-10)).map(d => [d.kind, d.deltaMin]), [['eta', -10]]);
});

test('with no zone from the origin or the weather the plan says times use this PC zone', () => {
  const { inputs } = trip({ origin: { name: 'Abilene', lat: 32.4, lon: -100, exact: true } });
  assert.ok(composePlan(inputs).missing.includes("time zone (times shown in this PC's zone)"));
  const viaWeather = composePlan({ ...inputs, weather: [{ lat: 32.4, lon: -100, at: inputs.route.departAt, tz: TZ, words: 'Clear', severe: false }] });
  assert.ok(!viaWeather.missing.some(m => m.startsWith('time zone')));
  assert.ok(!composePlan(trip().inputs).missing.some(m => m.startsWith('time zone')));
});

test('plan.weather numbers are null, never undefined, when a sample lacks them', () => {
  const { inputs } = trip();
  const plan = composePlan({ ...inputs, weather: [{ words: 'Clear', tz: TZ }] });
  assert.deepEqual(plan.weather[0], { lat: null, lon: null, at: null, words: 'Clear', code: null, severe: false });
});
