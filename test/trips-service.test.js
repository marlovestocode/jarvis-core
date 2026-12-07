const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTripStore } = require('../src/core/trips/store');
const { createTripService, STALE_PHRASE } = require('../src/core/trips/service');
const { isPlaceText, upcomingPlaceEvents, createCalendarReader } = require('../src/core/trips/calendar');
const { distKm } = require('../src/core/trips/geo');
const { SYSMON } = require('../src/core/net/services');

const MIN = 60000, HOUR = 3600000;
const T0 = Date.UTC(2026, 11, 1, 14, 0);   // 8:00 AM in Abilene
const HOME_ADDRESS = '742 Evergreen Terrace, Abilene, TX 79601';
const HOME = { lat: 32.54, lon: -99.8 };   // about 12 km from the city centre in config.location
const DALLAS = { address: 'Dallas, TX, United States', lat: 32.7767, lon: -96.797 };
const CONFIG = {
  location: { city: 'Abilene, TX', lat: 32.4487, lon: -99.7331, country: 'US', units: 'F' },
  trips: { reserveFraction: 0.25, breakEveryMin: 120, mealWindows: [['11:30', '13:30'], ['17:30', '19:30']], leaveBufferMin: 5, mergeWithinMin: 30 },
};
const ACCORD = { label: '2019 Honda Accord', cityMpg: 29, hwyMpg: 35, combMpg: 32, tankGal: 14.8, fuelGrade: 'regular', tankSource: 'web' };
const quotaError = () => Object.assign(new Error('TomTom daily limit reached'), { code: 'QUOTA' });

// Straight route between the first and last point, a point about every 5 km. Shaped like createTomTom's parsed Route.
function lineRoute(points, { travelMin, departAt }) {
  const a = points[0], b = points[points.length - 1];
  const n = Math.max(2, Math.round(distKm(a, b) / 5));
  const pts = Array.from({ length: n + 1 }, (_, i) => ({ lat: a.lat + (b.lat - a.lat) * i / n, lon: a.lon + (b.lon - a.lon) * i / n }));
  let lengthKm = 0;
  for (let i = 1; i < pts.length; i++) lengthKm += distKm(pts[i - 1], pts[i]);
  const min = travelMin ?? lengthKm / 100 * 60;
  return {
    lengthKm, travelMin: min, noTrafficMin: min, delayMin: 0, departAt, arriveAt: departAt + min * MIN, points: pts,
    legs: [{ lengthKm, travelMin: min, fromIdx: 0, toIdx: n }], traffic: [], tolls: [],
  };
}

function decodePolyline(s) {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => { let r = 0, sh = 0, b; do { b = s.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < s.length) { lat += next(); lon += next(); out.push({ lat: lat / 1e5, lon: lon / 1e5 }); }
  return out;
}

function harness({ calendar = [], readCalendar, routeFn, geocodeFn, alongFn, places = null, eia = null, vehicle = ACCORD, home = true, storeWrap, config = CONFIG } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trips-svc-'));
  let T = T0;
  const clock = { now: () => T, set: v => { T = v; }, add: ms => { T += ms; } };
  const base = createTripStore({ file: path.join(dir, 'trips.json'), now: clock.now });
  const store = storeWrap ? storeWrap(base) : base;
  if (vehicle) store.vehicles.put(vehicle);
  if (home) store.places.put({ name: 'home', address: HOME_ADDRESS, ...HOME });
  const calls = { route: [], geocode: [], along: [], tile: [], fetch: [] };
  const tomtom = {
    async route(points, opts = {}) {
      calls.route.push({ at: T, points, opts });
      if (routeFn) return routeFn(points, opts, calls.route.length);
      const departAt = opts.departAt ? Date.parse(opts.departAt) : T;
      return { routes: [lineRoute(points, { departAt })] };
    },
    async geocode(text, opts) {
      calls.geocode.push({ text, opts });
      if (geocodeFn) return geocodeFn(text, opts);
      return [{ ...DALLAS, address: /dallas/i.test(text) ? DALLAS.address : `${text}, TX, United States`, score: 9 }];
    },
    async alongRoute(points, opts) { calls.along.push({ points, opts }); return alongFn ? alongFn(points, opts) : []; },
    async tile(...args) { calls.tile.push(args); return Buffer.from('png'); },
  };
  const fetcher = {
    async getJson(source, url) {
      calls.fetch.push({ source, url });
      if (/open-meteo/.test(url)) {
        const n = new URL(url).searchParams.get('latitude').split(',').length;
        const first = Math.floor(T / HOUR) * 3600;
        const loc = () => ({ timezone: 'America/Chicago', hourly: {
          time: Array.from({ length: 72 }, (_, i) => first + (i - 2) * 3600), temperature_2m: Array(72).fill(50), precipitation_probability: Array(72).fill(10),
          weather_code: Array(72).fill(1), wind_gusts_10m: Array(72).fill(10), visibility: Array(72).fill(24140),
        } });
        return { data: n === 1 ? loc() : Array.from({ length: n }, loc), cached: false, ageMs: 0 };
      }
      return { data: { features: [] }, cached: false, ageMs: 0 };
    },
  };
  const events = [], logs = [];
  const bus = { emit: (type, payload) => events.push({ type, ...payload }) };
  const svc = createTripService({
    store, tomtom, places, eia, fetcher, getConfig: () => config, readCalendar: readCalendar || (async () => calendar), bus, now: clock.now, log: (...a) => logs.push(a.join(' ')),
  });
  return { svc, store, tomtom, calls, events, logs, clock };
}

// ---------------------------------------------------------------- planTrip

test('planTrip stores the plan, adds history and emits a numbers-only trip event', async () => {
  const h = harness();
  const plan = await h.svc.planTrip({ to: 'Dallas' });
  assert.match(plan.id, /^t[0-9a-f]{8}$/);
  assert.equal(plan.rev, 1);
  assert.equal(plan.dest.name, 'Dallas');
  assert.equal(plan.dest.address, DALLAS.address);
  assert.equal(plan.origin.exact, true);
  assert.equal(h.svc.current().id, plan.id);
  assert.equal(h.store.plans.current().id, plan.id);
  assert.equal('_req' in h.svc.current(), false);
  const hist = h.store.history.list();
  assert.equal(hist.length, 1);
  assert.equal(hist[0].dest, 'Dallas');
  assert.equal(hist[0].km, plan.summary.km);
  assert.deepEqual(h.events, [{ type: 'trip', op: 'plan', id: plan.id, rev: 1 }]);
  const json = JSON.stringify(h.events);
  assert.ok(!json.includes('Evergreen') && !json.includes('Dallas'));
});

test('planTrip with no route leaves no current plan', async () => {
  const h = harness({ routeFn: () => { throw Object.assign(new Error('no route found between those points'), { code: 'NO_ROUTE' }); } });
  await assert.rejects(h.svc.planTrip({ to: 'Dallas' }), { code: 'NO_ROUTE' });
  assert.equal(h.svc.current(), null);
  assert.equal(h.store.history.list().length, 0);
  assert.deepEqual(h.events, []);
});

test('planTrip without home uses config.location and sets origin.exact false', async () => {
  const h = harness({ home: false });
  const plan = await h.svc.planTrip({ to: 'Dallas' });
  assert.equal(plan.origin.exact, false);
  assert.equal(plan.origin.lat, CONFIG.location.lat);
  assert.equal(plan.origin.lon, CONFIG.location.lon);
  assert.equal(plan.origin.name, 'Abilene, TX');
  assert.ok(plan.missing.some(m => /home address not set/.test(m)));
  assert.deepEqual([h.calls.route[0].points[0].lat, h.calls.route[0].points[0].lon], [CONFIG.location.lat, CONFIG.location.lon]);
});

test('planTrip from the phone own location starts there, says nothing about home, and a refresh starts there again', async () => {
  const h = harness({ home: false });
  const here = { lat: 32.47, lon: -99.71 };
  const plan = await h.svc.planTrip({ to: 'Dallas', from: here });
  assert.equal(plan.origin.name, 'Your location');
  assert.equal(plan.origin.exact, true);
  assert.equal(plan.missing.some(m => /home address not set/.test(m)), false);
  assert.deepEqual([h.calls.route[0].points[0].lat, h.calls.route[0].points[0].lon], [here.lat, here.lon]);
  await h.svc.refresh();
  const last = h.calls.route.at(-1).points[0];
  assert.deepEqual([last.lat, last.lon], [here.lat, here.lon]);
  // a bad point is ignored: home or the city as before
  const p2 = await h.svc.planTrip({ to: 'Dallas', from: { lat: NaN, lon: 1 } });
  assert.equal(p2.origin.exact, false);
});

test('planTrip rejects an arrival time that has passed and an unknown vehicle, and spends no route call', async () => {
  const h = harness();
  await assert.rejects(h.svc.planTrip({ to: 'Dallas', arriveBy: T0 - HOUR }), { code: 'BAD_TIME' });
  await assert.rejects(h.svc.planTrip({ to: 'Dallas', vehicleId: 'nope' }), { code: 'NO_VEHICLE' });
  await assert.rejects(h.svc.planTrip({ to: 'Dallas', departAt: 'not a time' }), { code: 'BAD_TIME' });
  assert.equal(h.calls.route.length, 0);
});

test('a place the geocoder cannot find is a plain not-found, cached as a miss', async () => {
  const h = harness({ geocodeFn: () => [] });
  await assert.rejects(h.svc.planTrip({ to: 'Nowhereville' }), { code: 'NOT_FOUND' });
  await assert.rejects(h.svc.planTrip({ to: 'Nowhereville' }), { code: 'NOT_FOUND' });
  assert.equal(h.calls.geocode.length, 1);
});

test('a saved place is used as it is, with no geocode call', async () => {
  const h = harness();
  h.store.places.put({ name: 'Work', address: '1 Main St, Abilene, TX', lat: 32.45, lon: -99.74 });
  const plan = await h.svc.planTrip({ to: 'work' });
  assert.equal(plan.dest.name, 'Work');
  assert.equal(h.calls.geocode.length, 0);
});

test('departure samples: about 7 route calls when a time is given, the best saves time, none when leaving now', async () => {
  const dep = T0 + 3 * HOUR;
  const travel = at => (at === dep - HOUR ? 150 : 180);   // leaving an hour earlier saves 30 min
  const h = harness({ routeFn: (points, opts) => { const at = opts.departAt ? Date.parse(opts.departAt) : T0; return { routes: [lineRoute(points, { departAt: at, travelMin: travel(at) })] }; } });
  const plan = await h.svc.planTrip({ to: 'Dallas', departAt: dep });
  assert.equal(h.calls.route.length, 7);
  assert.equal(plan.depart.advice.bestAt, dep - HOUR);
  assert.equal(plan.depart.advice.savingMin, 30);
  const now = harness();
  await now.svc.planTrip({ to: 'Dallas' });
  assert.equal(now.calls.route.length, 1);
});

test('departure samples are skipped when under 50 TomTom calls are left today', async () => {
  const h = harness({ storeWrap: s => ({ ...s, quota: { ...s.quota, used: () => 1960 } }) });
  await h.svc.planTrip({ to: 'Dallas', departAt: T0 + 3 * HOUR });
  assert.equal(h.calls.route.length, 1);
});

test('a route with waypoints asks for no alternatives', async () => {
  const h = harness();
  await h.svc.planTrip({ to: 'Dallas', via: ['Mom'] });
  assert.equal(h.calls.route[0].points.length, 3);
  assert.equal(h.calls.route[0].opts.alternatives, 0);
  const plain = harness();
  await plain.svc.planTrip({ to: 'Dallas' });
  assert.equal(plain.calls.route[0].opts.alternatives, 2);
});

test('stopAt Buc-ee\'s becomes a stop with reason you asked', async () => {
  const bucees = { name: "Buc-ee's", lat: 32.62, lon: -98.3, detourSec: 90 };
  const h = harness({ alongFn: (points, opts) => (opts.query === "Buc-ee's" ? [bucees] : []) });
  const plan = await h.svc.planTrip({ to: 'Dallas', stopAt: ["Buc-ee's"] });
  const stop = plan.stops.find(s => s.name === "Buc-ee's");
  assert.ok(stop, 'the asked stop is on the plan');
  assert.equal(stop.reason, 'you asked');
  assert.ok(stop.km > 100 && stop.km < 250, `km ${stop.km}`);
  assert.ok(stop.at > plan.depart.at && stop.at < plan.arrive.at);
  assert.ok(h.calls.along.some(c => c.opts.query === "Buc-ee's" && c.points.length > 10), 'searched along the whole route');
  assert.ok(h.store.history.list()[0].stops.some(s => s.name === "Buc-ee's" && s.asked));
});

test('a stop asked for on an earlier trip to the same place is offered as your usual stop', async () => {
  const bucees = { name: "Buc-ee's", lat: 32.62, lon: -98.3, detourSec: 90 };
  const h = harness({ alongFn: (points, opts) => (opts.query === "Buc-ee's" ? [bucees] : []) });
  await h.svc.planTrip({ to: 'Dallas', stopAt: ["Buc-ee's"] });
  const again = await h.svc.planTrip({ to: 'dallas' });
  assert.equal(again.stops.find(s => s.name === "Buc-ee's")?.reason, 'your usual stop');
  const other = await h.svc.planTrip({ to: 'Fort Worth' });
  assert.ok(!other.stops.some(s => s.name === "Buc-ee's"));
});

test('a stop that is not found is said in missing, not invented', async () => {
  const h = harness();
  const plan = await h.svc.planTrip({ to: 'Dallas', stopAt: ['Nowhere Diner'] });
  assert.ok(!plan.stops.some(s => /Nowhere/.test(s.name)));
  assert.ok(plan.missing.some(m => /Nowhere Diner/.test(m)));
});

test('returnAt adds a returnLeg', async () => {
  const h = harness();
  const out = T0 + 2 * HOUR, back = T0 + 10 * HOUR;
  const plan = await h.svc.planTrip({ to: 'Dallas', departAt: out, returnAt: back });
  const leg = plan.returnLeg;
  assert.ok(leg, 'has a return leg');
  assert.equal(leg.depart.at, back);
  assert.equal('returnLeg' in leg, false);
  assert.equal(leg.dest.name, 'Home');
  assert.equal(leg.dest.address, null);
  assert.deepEqual(leg.route.points, []);
  assert.deepEqual(leg.alternatives, []);
  assert.equal(leg.stops.length >= 0, true);
  const backCall = h.calls.route.find(c => c.points[0].lat === DALLAS.lat);
  assert.ok(backCall, 'the way back starts at the destination');
  assert.equal(backCall.points.at(-1).lat, HOME.lat);
  assert.deepEqual(h.store.plans.current().returnLeg.depart, leg.depart);
  const early = await harness().svc.planTrip({ to: 'Dallas', departAt: out, returnAt: out + MIN });
  assert.equal(early.returnLeg ?? null, null);
  assert.ok(early.missing.some(m => /return trip/.test(m)));
});

// ---------------------------------------------------------------- refresh and watch

test('refresh emits update and reports a 12 min eta change', async () => {
  let n = 0;
  const h = harness({ routeFn: (points, opts) => ({ routes: [lineRoute(points, { departAt: opts.departAt ? Date.parse(opts.departAt) : T0, travelMin: ++n === 1 ? 180 : 192 })] }) });
  const plan = await h.svc.planTrip({ to: 'Dallas' });
  h.clock.add(15 * MIN);
  const { plan: next, changes } = await h.svc.refresh();
  assert.equal(next.id, plan.id);
  assert.equal(next.rev, 2);
  assert.equal(next.stale, false);
  const eta = changes.find(c => c.kind === 'eta');
  assert.equal(eta.deltaMin, 12);   // 15 min passed, but a leave-now plan compares drive times, not the clock
  assert.deepEqual(h.events.at(-1), { type: 'trip', op: 'update', id: plan.id, rev: 2 });
  assert.equal(h.svc.current().rev, 2);
  assert.equal('_req' in next, false);
});

test('refresh with no plan says so', async () => {
  await assert.rejects(harness().svc.refresh(), { code: 'NO_PLAN' });
});

test('refresh spends one route call and reuses the stop candidates', async () => {
  const h = harness({ alongFn: () => [] });
  await h.svc.planTrip({ to: 'Dallas' });
  const along = h.calls.along.length, routes = h.calls.route.length;
  await h.svc.refresh();
  assert.equal(h.calls.route.length, routes + 1);
  assert.equal(h.calls.along.length, along);
});

test('watch refreshes every 15 min, then every 5 min in the last hour, then clears after departure', async () => {
  const h = harness();
  const dep = T0 + 5.5 * HOUR;
  const plan = await h.svc.planTrip({ to: 'Dallas', departAt: dep });
  const planned = h.calls.route.length;
  const refreshAt = [];
  let seen = planned;
  while (h.clock.now() < dep + 10 * MIN) {
    h.clock.add(MIN);
    await h.svc.tick(h.clock.now());
    if (h.calls.route.length > seen) { refreshAt.push(h.clock.now()); seen = h.calls.route.length; }
  }
  assert.ok(refreshAt.length > 20);
  let last = T0, inHour = false;
  for (const t of refreshAt) {
    const gap = (t - last) / MIN;
    if (dep - t > HOUR) assert.equal(gap, 15, `15 min gap at ${(dep - t) / MIN} min before departure`);
    else if (!inHour) { inHour = true; assert.ok(gap <= 15 && gap >= 5, `first gap in the last hour ${gap}`); } else assert.equal(gap, 5);
    last = t;
  }
  assert.ok(inHour);
  assert.ok(refreshAt.every(t => t < dep), 'nothing refreshed after departure');
  assert.equal(h.svc.current(), null);
  const tripEvents = h.events.filter(e => e.type === 'trip');
  assert.deepEqual(tripEvents.at(-1), { type: 'trip', op: 'clear', id: plan.id, rev: tripEvents.at(-1).rev });
});

test('a plan more than 6 h from departure is not refreshed yet', async () => {
  const h = harness();
  await h.svc.planTrip({ to: 'Dallas', departAt: T0 + 8 * HOUR });
  const n = h.calls.route.length;
  for (let i = 0; i < 119; i++) { h.clock.add(MIN); await h.svc.tick(h.clock.now()); }   // 1 min short of being 6 h away
  assert.equal(h.calls.route.length, n);
  h.clock.add(MIN);
  await h.svc.tick(h.clock.now());
  assert.equal(h.calls.route.length, n + 1, 'exactly 6 h away: watched');
});

test('a leave-now plan is kept for 30 min, then cleared', async () => {
  const h = harness();
  await h.svc.planTrip({ to: 'Dallas' });
  h.clock.add(20 * MIN);
  await h.svc.tick(h.clock.now());
  assert.ok(h.svc.current(), 'still up after 20 min');
  h.clock.add(11 * MIN);
  await h.svc.tick(h.clock.now());
  assert.equal(h.svc.current(), null);
});

test('refresh announcements come from changes, once, with a key that carries the plan id and revision', async () => {
  let n = 0;
  const h = harness({ routeFn: (points, opts) => ({ routes: [lineRoute(points, { departAt: opts.departAt ? Date.parse(opts.departAt) : T0, travelMin: ++n === 1 ? 180 : 200 })] }) });
  const plan = await h.svc.planTrip({ to: 'Dallas', departAt: T0 + 2 * HOUR });
  h.clock.set(T0 + 15 * MIN);
  const items = await h.svc.tick(h.clock.now());
  assert.equal(items.length, 1);
  assert.equal(items[0].key, `trip:${plan.id}:eta:2`);
  assert.match(items[0].text, /Dallas.*later by 20 min/);
  h.svc.ack('trip:');
  assert.deepEqual(await h.svc.tick(h.clock.now() + 20 * MIN), []);
});

test('quota exhaustion makes the plan stale, not wrong', async () => {
  let fail = false;
  const h = harness({ routeFn: (points, opts) => { if (fail) throw quotaError(); return { routes: [lineRoute(points, { departAt: opts.departAt ? Date.parse(opts.departAt) : T0, travelMin: 180 })] }; } });
  const plan = await h.svc.planTrip({ to: 'Dallas' });
  fail = true;
  const { plan: stale, changes } = await h.svc.refresh();
  assert.equal(stale.stale, true);
  assert.equal(stale.summary.travelMin, plan.summary.travelMin);
  assert.equal(stale.arrive.at, plan.arrive.at);
  assert.equal(stale.checkedAt, plan.checkedAt);
  assert.ok(stale.missing.includes('live traffic (daily limit reached)'));
  assert.equal(STALE_PHRASE, 'live traffic (daily limit reached)');
  assert.deepEqual(changes, []);
  assert.equal(h.svc.current().stale, true);
  assert.deepEqual(h.events.at(-1), { type: 'trip', op: 'update', id: plan.id, rev: 2 });
  const again = await h.svc.refresh();
  assert.equal(again.plan.rev, 2, 'still stale: nothing new to say');
  assert.equal(h.events.length, 2);
  fail = false;
  const fresh = await h.svc.refresh();
  assert.equal(fresh.plan.stale, false);
  assert.ok(!fresh.plan.missing.includes(STALE_PHRASE));
});

test('cancel clears the plan and says so once', async () => {
  const h = harness();
  const plan = await h.svc.planTrip({ to: 'Dallas' });
  assert.equal(h.svc.cancel(), true);
  assert.equal(h.svc.current(), null);
  assert.deepEqual(h.events.at(-1), { type: 'trip', op: 'clear', id: plan.id, rev: 1 });
  const n = h.events.length;
  assert.equal(h.svc.cancel(), false);
  assert.equal(h.events.length, n);
});

test('show emits show or fly with numbers only, and rejects anything else', async () => {
  const h = harness();
  assert.throws(() => h.svc.show('frame'), { code: 'NO_PLAN' });
  const plan = await h.svc.planTrip({ to: 'Dallas' });
  h.svc.show('frame');
  h.svc.show('fly');
  assert.deepEqual(h.events.slice(-2), [{ type: 'trip', op: 'show', id: plan.id, rev: 1 }, { type: 'trip', op: 'fly', id: plan.id, rev: 1 }]);
  assert.throws(() => h.svc.show('zoom'), RangeError);
});

test('tick catches every error and never throws', async () => {
  const h = harness({ calendar: [{ title: 'Dentist', where: '500 Oak St, Abilene', start: new Date(T0 + 2 * HOUR).toISOString() }] });
  await h.svc.planTrip({ to: 'Dallas', departAt: T0 + 2 * HOUR });
  h.tomtom.route = async () => { throw Object.assign(new Error(`boom ${HOME_ADDRESS}`), { status: 500 }); };
  h.clock.add(16 * MIN);
  assert.deepEqual(await h.svc.tick(h.clock.now()), []);
  assert.ok(h.logs.length > 0);
  assert.ok(h.logs.every(l => !l.includes('Evergreen') && !l.includes(HOME_ADDRESS)), 'no address in the log');
});

test('a tick still running when the next fires is skipped', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const h = harness({ calendar: [{ title: 'Dentist', where: '500 Oak St, Abilene', start: new Date(T0 + 2 * HOUR).toISOString() }] });
  const route = h.tomtom.route;
  h.tomtom.route = async (...a) => { await gate; return route(...a); };
  const first = h.svc.tick(T0);
  const second = await h.svc.tick(T0 + MIN);
  assert.deepEqual(second, []);
  assert.equal(h.calls.route.length, 0, 'the second tick started nothing');
  release();
  await first;
  assert.deepEqual(await h.svc.tick(T0 + 2 * MIN), []);
  assert.ok(h.svc.commute().checkedAt !== null);
});

// ---------------------------------------------------------------- privacy (Ruling 10)

test('no route point within 5 km of home reaches Open-Meteo, the NWS or Google Places', async () => {
  const gas = [], food = [];
  const places = { alongRoute: async (poly, kind) => { (kind === 'gas' ? gas : food).push(poly); return []; } };
  const h = harness({ places });
  assert.ok(distKm(HOME, CONFIG.location) > 5, 'the test home is not at the city centre');
  await h.svc.planTrip({ to: 'Dallas', returnAt: T0 + 10 * HOUR, departAt: T0 + 2 * HOUR });
  const points = [];
  for (const { url } of h.calls.fetch) {
    if (/open-meteo/.test(url)) {
      const q = new URL(url).searchParams;
      const la = q.get('latitude').split(',').map(Number), lo = q.get('longitude').split(',').map(Number);
      la.forEach((v, i) => points.push({ lat: v, lon: lo[i], via: 'weather' }));
    } else {
      const [lat, lon] = new URL(url).searchParams.get('point').split(',').map(Number);
      points.push({ lat, lon, via: 'alerts' });
    }
  }
  for (const poly of [...gas, ...food]) for (const p of decodePolyline(poly)) points.push({ ...p, via: 'places' });
  assert.ok(points.filter(p => p.via === 'weather').length > 3, 'weather was asked for');
  assert.ok(points.some(p => p.via === 'alerts') && points.some(p => p.via === 'places'));
  for (const p of points) assert.ok(distKm(HOME, p) > 5, `${p.via} point ${p.lat},${p.lon} is ${distKm(HOME, p).toFixed(1)} km from home`);
  // the start of the trip is weathered from the city instead
  assert.ok(points.some(p => p.via === 'weather' && Math.abs(p.lat - CONFIG.location.lat) < 1e-3 && Math.abs(p.lon - CONFIG.location.lon) < 1e-3));
  // and TomTom did get the home point
  assert.deepEqual([h.calls.route[0].points[0].lat, h.calls.route[0].points[0].lon], [HOME.lat, HOME.lon]);
  assert.ok(h.calls.along.some(c => c.points[0].lat === HOME.lat));
});

test('home address never appears in an event, a log line or the plan', async () => {
  const h = harness({ alongFn: () => { throw new Error(`lookup ${HOME_ADDRESS}`); } });
  const plan = await h.svc.planTrip({ to: 'Dallas', returnAt: T0 + 10 * HOUR });
  const all = JSON.stringify([plan, h.events, h.logs, h.svc.commute()]);
  assert.ok(!all.includes('Evergreen'));
  assert.ok(!all.includes('79601'));
});

// ---------------------------------------------------------------- places

test('saveHome reads back the matched address, and savePlace the same', async () => {
  const h = harness({ home: false, geocodeFn: () => [{ address: '742 Evergreen Terrace, Abilene, TX 79601, United States', lat: HOME.lat, lon: HOME.lon, score: 9.5 }, { address: 'other', lat: 1, lon: 1, score: 3 }] });
  assert.deepEqual(await h.svc.saveHome('742 evergreen'), { name: 'home', address: '742 Evergreen Terrace, Abilene, TX 79601, United States' });
  assert.equal(h.store.places.get('home').lat, HOME.lat);
  assert.deepEqual(h.calls.geocode[0].opts, { near: { lat: CONFIG.location.lat, lon: CONFIG.location.lon } });
  assert.deepEqual(await h.svc.savePlace('School', '1 School Rd'), { name: 'School', address: '742 Evergreen Terrace, Abilene, TX 79601, United States' });
  assert.ok(h.store.places.get('school'));
  await assert.rejects(h.svc.savePlace('', 'x'), { code: 'INVALID' });
  const miss = harness({ geocodeFn: () => [] });
  await assert.rejects(miss.svc.saveHome('zzz'), { code: 'NOT_FOUND' });
  assert.equal(miss.store.places.get('home').address, HOME_ADDRESS, 'a failed save keeps the old home');
});

// ---------------------------------------------------------------- commute

const dentist = (startMs, where = '500 Oak St, Abilene, TX') => ({ title: 'Dentist', where, start: new Date(startMs).toISOString(), end: new Date(startMs + HOUR).toISOString(), allDay: false });
const fixedTravel = min => (points, opts) => ({ routes: [lineRoute(points, { departAt: opts.departAt ? Date.parse(opts.departAt) : T0, travelMin: min })] });

test('isPlaceText accepts addresses and rejects empty text, links and calls', () => {
  for (const ok of ['500 Oak St, Abilene, TX', 'Abilene Christian University', 'Meeting Room 4, Main Building', 'Callahan County Courthouse', 'Starbucks']) assert.equal(isPlaceText(ok), true, ok);
  for (const no of ['', '   ', undefined, null, 42, 'https://zoom.us/j/123', 'meet.google.com/abc-defg', 'www.example.com', 'Zoom', 'Microsoft Teams Meeting', 'Google Meet', 'Webex', 'Conference call', 'Phone', 'TBD', 'Online', 'Virtual', 'Remote']) assert.equal(isPlaceText(no), false, String(no));
});

test('upcomingPlaceEvents keeps timed events with a place in the next 12 h, soonest first', () => {
  const t = T0;
  const list = [
    dentist(t + 5 * HOUR), { ...dentist(t + 2 * HOUR), title: 'Early' },
    { ...dentist(t + 3 * HOUR), allDay: true }, dentist(t - HOUR), dentist(t + 13 * HOUR), dentist(t + HOUR, 'Zoom'), { title: 'x', where: 'Oak St', start: 'garbage' }, null,
  ];
  const out = upcomingPlaceEvents(list, t, 12 * HOUR);
  assert.deepEqual(out.map(e => e.title), ['Early', 'Dentist']);
  assert.equal(out[0].start, t + 2 * HOUR);
  assert.deepEqual(upcomingPlaceEvents('nope', t, HOUR), []);
});

test('calendar reader asks sysmon, times out in 3 s and gives null on any failure', async () => {
  const seen = [];
  const ok = createCalendarReader({ fetch: async (url, init) => { seen.push({ url, signal: init.signal }); return { ok: true, json: async () => [{ title: 'a' }] }; } });
  assert.deepEqual(await ok(), [{ title: 'a' }]);
  assert.equal(seen[0].url, `${SYSMON}/calendar`);
  assert.ok(seen[0].signal instanceof AbortSignal);
  // a failed read is null, never [] (an empty calendar is a real answer); 404 means no calendar is set up, which is empty
  assert.deepEqual(await createCalendarReader({ fetch: async () => ({ ok: true, json: async () => [] }) })(), []);
  assert.deepEqual(await createCalendarReader({ fetch: async () => ({ ok: false, status: 404 }) })(), []);
  assert.equal(await createCalendarReader({ fetch: async () => ({ ok: false, status: 500 }) })(), null);
  assert.equal(await createCalendarReader({ fetch: async () => { throw new Error('down'); } })(), null);
  assert.equal(await createCalendarReader({ fetch: async () => ({ ok: true, json: async () => ({ not: 'a list' }) }) })(), null);
  assert.equal(await createCalendarReader({ fetch: async () => ({ ok: true, json: async () => { throw new SyntaxError('bad'); } }) })(), null);
});

test('commute skips non-place locations', async () => {
  const cal = ['Zoom', 'https://meet.google.com/abc', '', 'TBD', 'Microsoft Teams Meeting'].map((w, i) => dentist(T0 + (i + 1) * HOUR, w));
  const h = harness({ calendar: cal });
  const c = await h.svc.refreshCommute();
  assert.equal(c.next, null);
  assert.equal(h.calls.geocode.length, 0);
  assert.equal(h.calls.route.length, 0);
});

test('commute leaveAt is start minus travel minus buffer', async () => {
  const start = T0 + 2 * HOUR;
  const h = harness({ calendar: [dentist(start)], routeFn: fixedTravel(18) });
  const c = await h.svc.refreshCommute();
  assert.deepEqual(c.next, { start, where: '500 Oak St, Abilene, TX', travelMin: 18, delayMin: 0, leaveAt: start - 18 * MIN - 5 * MIN });
  assert.equal(c.homeExact, true);
  assert.equal(c.checkedAt, T0);
  assert.equal(c.rev, 1);
  assert.deepEqual(h.events.at(-1), { type: 'commute', rev: 1 });
  assert.deepEqual(h.calls.geocode[0].text, '500 Oak St, Abilene, TX');
  assert.equal('title' in c.next, false);
  assert.deepEqual(h.svc.commute(), c);
  await h.svc.refreshCommute();
  assert.equal(h.calls.geocode.length, 1, 'the place is geocoded once (cached)');
  assert.equal(h.svc.commute().rev, 2);
});

test('commute without a home address says homeExact false and starts from the city', async () => {
  const h = harness({ home: false, calendar: [dentist(T0 + 2 * HOUR)], routeFn: fixedTravel(10) });
  const c = await h.svc.refreshCommute();
  assert.equal(c.homeExact, false);
  assert.equal(h.calls.route[0].points[0].lat, CONFIG.location.lat);
});

test('commute lists drive times to saved places, but not to home, and keeps them when a lookup fails', async () => {
  let fail = false;
  const h = harness({ routeFn: (points, opts) => { if (fail) throw new Error('net'); return { routes: [lineRoute(points, { departAt: T0, travelMin: points.at(-1).lat > 32.5 ? 30 : 12, })] }; } });
  h.store.places.put({ name: 'Work', address: 'w', lat: 32.45, lon: -99.74 });
  h.store.places.put({ name: 'School', address: 's', lat: 32.6, lon: -99.7 });
  const c = await h.svc.refreshCommute();
  assert.deepEqual(c.places.map(p => [p.name, p.travelMin]).sort(), [['School', 30], ['Work', 12]]);
  fail = true;
  const again = await h.svc.refreshCommute();
  assert.deepEqual(again.places.map(p => p.name).sort(), ['School', 'Work']);
});

test('commute keeps the last answer for the same event when a lookup fails', async () => {
  const start = T0 + 2 * HOUR;
  let fail = false;
  const h = harness({ calendar: [dentist(start)], routeFn: (points, opts) => { if (fail) throw quotaError(); return fixedTravel(18)(points, opts); } });
  await h.svc.refreshCommute();
  fail = true;
  const c = await h.svc.refreshCommute();
  assert.equal(c.next.travelMin, 18);
});

test('commute refresh is due every 3 min within 45 min of the event, every 10 min within 3 h, else every 30 min', async () => {
  const start = T0 + 5 * HOUR;
  const h = harness({ calendar: [dentist(start)], routeFn: fixedTravel(18) });
  const times = [];
  let rev = 0;
  while (h.clock.now() < start - 10 * MIN) {
    await h.svc.tick(h.clock.now());
    if (h.svc.commute().rev > rev) { rev = h.svc.commute().rev; times.push(h.clock.now()); }
    h.clock.add(MIN);
  }
  const every = t => ((start - t) <= 45 * MIN ? 3 : (start - t) <= 3 * HOUR ? 10 : 30);
  let last = null;
  for (const t of times) {
    if (last !== null) {
      const gap = (t - last) / MIN;   // ticks come once a minute, so a gap is the interval in force when it was due
      assert.ok(gap >= every(t) && gap <= every(last), `${(start - t) / MIN} min before the event: gap ${gap}`);
      if (every(t) === every(last)) assert.equal(gap, every(t));
    }
    last = t;
  }
  assert.deepEqual([...new Set(times.map(t => every(t)))].sort((a, b) => a - b), [3, 10, 30], 'all three speeds were seen');
  assert.ok(times.length > 20);
});

test('tick yields soon then now announcements once each, and none after ack', async () => {
  const start = T0 + HOUR;                       // leave-by = start - 18 - 5 = T0 + 37 min
  const mk = () => harness({ calendar: [dentist(start)], routeFn: fixedTravel(18) });
  const h = mk();
  const run = async (min, svc = h.svc, clock = h.clock) => { clock.set(T0 + min * MIN); return svc.tick(clock.now()); };
  assert.deepEqual(await run(0), []);
  assert.deepEqual(await run(26), []);
  const soon = await run(27);
  assert.deepEqual(soon, [{ key: `leave:${start}:soon`, text: 'Time to leave for Dentist in 10 minutes — 18 minutes to get there with traffic.' }]);
  assert.deepEqual(await run(28), [], 'not twice');
  assert.deepEqual(await run(36), []);
  const now = await run(37);
  assert.deepEqual(now, [{ key: `leave:${start}:now`, text: 'Time to leave for Dentist now — 18 minutes to get there with traffic.' }]);
  assert.deepEqual(await run(38), []);
  assert.deepEqual(await run(60), [], 'nothing once the event has started');

  const acked = mk();
  await run(0, acked.svc, acked.clock);
  assert.equal((await run(27, acked.svc, acked.clock)).length, 1);
  acked.svc.ack(`leave:${start}`);
  assert.deepEqual(await run(37, acked.svc, acked.clock), []);

  const early = mk();
  await run(0, early.svc, early.clock);
  early.svc.ack('leave:');
  assert.deepEqual(await run(27, early.svc, early.clock), []);
  assert.deepEqual(await run(37, early.svc, early.clock), []);
});

test('a missed soon is not announced late: a tick that first sees the event past leave-by says only now', async () => {
  const start = T0 + HOUR;
  const h = harness({ calendar: [dentist(start)], routeFn: fixedTravel(18) });
  h.clock.set(T0 + 40 * MIN);
  const items = await h.svc.tick(h.clock.now());
  assert.deepEqual(items.map(i => i.key), [`leave:${start}:now`]);
});

// ---------------------------------------------------------------- tiles

test('tile validates the layer, zoom and tile numbers before asking TomTom', async () => {
  const h = harness();
  assert.deepEqual(await h.svc.tile('road', 10, 200, 400), Buffer.from('png'));
  assert.deepEqual(h.calls.tile[0], ['road', 10, 200, 400]);
  await h.svc.tile('flow', 3, 7, 0);
  await h.svc.tile('road', 18, 2 ** 18 - 1, 2 ** 18 - 1);
  for (const [l, z, x, y] of [['sat', 10, 1, 1], ['road', 2, 0, 0], ['road', 19, 0, 0], ['road', 10, 1024, 0], ['road', 10, 0, 1024], ['road', 10, -1, 0], ['road', 10.5, 1, 1], ['road', '10', 1, 1]]) {
    await assert.rejects(h.svc.tile(l, z, x, y), RangeError, `${l} ${z} ${x} ${y}`);
  }
  assert.equal(h.calls.tile.length, 3);
});

// ---------------------------------------------------------------- fix round 1

test('a failed calendar read keeps the next event, so leave-by is still announced', async () => {
  const start = T0 + HOUR;                       // leave-by = T0 + 37 min
  let down = false;
  const h = harness({ readCalendar: async () => (down ? null : [dentist(start)]), routeFn: fixedTravel(18) });
  const run = async min => { h.clock.set(T0 + min * MIN); return h.svc.tick(h.clock.now()); };
  await run(0);
  down = true;
  const rev = h.svc.commute().rev;
  assert.deepEqual(await run(20), []);
  assert.equal(h.svc.commute().next.start, start, 'still there after a failed read');
  assert.equal(h.svc.commute().rev, rev, 'a failed read is no news');
  assert.deepEqual((await run(27)).map(i => i.key), [`leave:${start}:soon`]);
  assert.deepEqual((await run(37)).map(i => i.key), [`leave:${start}:now`]);
  // an empty calendar is an answer: the event is gone
  let n = 0;
  const gone = harness({ readCalendar: async () => (n++ ? [] : [dentist(start)]), routeFn: fixedTravel(18) });
  await gone.svc.refreshCommute();
  assert.ok(gone.svc.commute().next);
  gone.clock.add(MIN);
  await gone.svc.refreshCommute();
  assert.equal(gone.svc.commute().next, null);
});

test('a failed calendar read does not keep an event that has already started', async () => {
  const start = T0 + 10 * MIN;
  let down = false;
  const h = harness({ readCalendar: async () => (down ? null : [dentist(start)]), routeFn: fixedTravel(5) });
  await h.svc.refreshCommute();
  down = true;
  h.clock.set(start + MIN);
  assert.equal((await h.svc.refreshCommute()).next, null);
});

test('limits are defined once: the store limit and the 50-call floor drive both users', async () => {
  const shared = require('../src/core/trips/shared');
  const { LIMITS } = require('../src/core/trips/store');
  assert.equal(shared.TOMTOM_DAILY, LIMITS.tomtom.max);
  assert.equal(shared.QUOTA_FLOOR, 50);
  const at = used => harness({ storeWrap: s => ({ ...s, quota: { ...s.quota, used: () => used } }) });
  const ok = at(shared.TOMTOM_DAILY - 50);   // 50 left: samples run
  await ok.svc.planTrip({ to: 'Dallas', departAt: T0 + 3 * HOUR });
  assert.equal(ok.calls.route.length, 7);
  const low = at(shared.TOMTOM_DAILY - 49);  // 49 left: they do not
  await low.svc.planTrip({ to: 'Dallas', departAt: T0 + 3 * HOUR });
  assert.equal(low.calls.route.length, 1);
  // the same floor holds back the drive times to saved places
  const c = at(shared.TOMTOM_DAILY - 49);
  c.store.places.put({ name: 'Work', address: 'w', lat: 32.45, lon: -99.74 });
  assert.deepEqual((await c.svc.refreshCommute()).places, []);
  const c2 = at(shared.TOMTOM_DAILY - 50);
  c2.store.places.put({ name: 'Work', address: 'w', lat: 32.45, lon: -99.74 });
  assert.equal((await c2.svc.refreshCommute()).places.length, 1);
});

test('stopAt and via are capped at 3 names each; the rest are ignored and said', async () => {
  const h = harness({ alongFn: (points, opts) => (opts.query ? [{ name: opts.query, lat: 32.62, lon: -98.3, detourSec: 60 }] : []) });
  const plan = await h.svc.planTrip({ to: 'Dallas', via: ['A', 'B', 'C', 'D'], stopAt: ['s1', 's2', 's3', 's4', 's5'] });
  assert.equal(h.calls.route[0].points.length, 5, 'origin, 3 waypoints, destination');
  assert.deepEqual(h.calls.along.filter(c => c.opts.query).map(c => c.opts.query), ['s1', 's2', 's3']);
  assert.ok(!h.calls.geocode.some(g => g.text === 'D'));
  assert.ok(plan.missing.some(m => /only the first 3/.test(m)));
  const again = await h.svc.refresh();
  assert.ok(again.plan.missing.some(m => /only the first 3/.test(m)), 'a refresh keeps saying so');
  const few = await harness().svc.planTrip({ to: 'Dallas', via: ['A', 'B', 'C'], stopAt: ['x'] });
  assert.ok(!few.missing.some(m => /only the first/.test(m)));
});

test('a destination typed as the home address is named Home, never the address', async () => {
  const h = harness({ geocodeFn: () => [{ address: HOME_ADDRESS, lat: HOME.lat + 0.0005, lon: HOME.lon, score: 9 }] });   // about 55 m from the saved home
  const plan = await h.svc.planTrip({ to: '742 Evergreen Terrace' });
  assert.equal(plan.dest.name, 'Home');
  assert.equal(plan.dest.address, null);
  assert.equal(h.store.history.list()[0].dest, 'Home');
  const all = JSON.stringify([plan, h.events, h.logs]);
  assert.ok(!all.includes('Evergreen') && !all.includes('79601'));
  // 220 m away is another place
  const near = harness({ geocodeFn: () => [{ address: '800 Elm St', lat: HOME.lat + 0.002, lon: HOME.lon, score: 9 }] });
  assert.equal((await near.svc.planTrip({ to: '800 Elm St' })).dest.name, '800 Elm St');
  // the saved place called home
  assert.equal((await harness().svc.planTrip({ to: 'home' })).dest.name, 'Home');
});

test('an announcement for a trip to the home address says Home', async () => {
  let n = 0;
  const h = harness({
    geocodeFn: () => [{ address: HOME_ADDRESS, lat: HOME.lat, lon: HOME.lon, score: 9 }],
    routeFn: (points, opts) => ({ routes: [lineRoute([{ lat: 32.7, lon: -97 }, points.at(-1)], { departAt: opts.departAt ? Date.parse(opts.departAt) : T0, travelMin: ++n === 1 ? 60 : 90 })] }),
  });
  await h.svc.planTrip({ to: HOME_ADDRESS, departAt: T0 + 2 * HOUR });
  h.clock.set(T0 + 15 * MIN);
  const items = await h.svc.tick(h.clock.now());
  assert.ok(items.length >= 1);
  assert.ok(items.every(i => /^Trip to Home:/.test(i.text) && !i.text.includes('Evergreen')), items.map(i => i.text).join(' | '));
});

test('refreshCommute runs one at a time: a call during a tick shares it and emits no duplicate rev', async () => {
  let release, entered = 0;
  const gate = new Promise(r => { release = r; });
  const h = harness({ readCalendar: async () => { entered++; await gate; return [dentist(T0 + 2 * HOUR)]; }, routeFn: fixedTravel(18) });
  const a = h.svc.refreshCommute({ places: false });
  const b = h.svc.refreshCommute({ places: false });
  const c = h.svc.refreshCommute();   // wants the saved places, which the run in flight does not do
  release();
  await Promise.all([a, b, c]);
  assert.equal(entered, 2, 'two runs: the shared one, then the one that adds places');
  assert.deepEqual(h.events.filter(e => e.type === 'commute').map(e => e.rev), [1, 2]);
  assert.equal(h.svc.commute().rev, 2);
  await h.svc.refreshCommute({ places: false });   // not stuck behind a finished run
  assert.equal(h.svc.commute().rev, 3);
});

test('C-I4: with no home saved the spoken leave-by says it starts from the city centre; with a home it says nothing of the kind', async () => {
  const start = T0 + HOUR;
  const run = async (opts, min) => { const h = harness({ calendar: [dentist(start)], routeFn: fixedTravel(18), ...opts }); h.clock.set(T0); await h.svc.tick(T0); h.clock.set(T0 + min * MIN); return h.svc.tick(h.clock.now()); };
  const [soon] = await run({ home: false }, 27);
  assert.equal(soon.text, 'Time to leave for Dentist in 10 minutes — 18 minutes to get there with traffic, from central Abilene — set your home address for exact times.');
  const [now] = await run({ home: false }, 37);
  assert.equal(now.text, 'Time to leave for Dentist now — 18 minutes to get there with traffic, from central Abilene — set your home address for exact times.');
  const [exact] = await run({}, 27);
  assert.equal(exact.text, 'Time to leave for Dentist in 10 minutes — 18 minutes to get there with traffic.');
});

test('C-M3: when Google is set up but fails or is over its quota, meal stops come from TomTom food search and the plan says ratings are missing', async () => {
  for (const code of ['QUOTA', 'KEY', undefined]) {
    const places = { alongRoute: async (poly, kind) => { if (kind === 'food') throw Object.assign(new Error('x'), { code }); return []; } };
    const h = harness({ places });
    const plan = await h.svc.planTrip({ to: 'Dallas', departAt: T0 + 2 * HOUR });
    assert.ok(h.calls.along.some(c => c.opts.categorySet === 7315), `TomTom food search ran (${code})`);
    assert.ok(plan.missing.includes('food ratings (Google Places unavailable)'), code);
    assert.ok(!plan.missing.includes('food stops along the route'), code);
  }
  const ok = harness({ places: { alongRoute: async () => [] } });   // Google answering: TomTom is not asked for food
  await ok.svc.planTrip({ to: 'Dallas', departAt: T0 + 2 * HOUR });
  assert.ok(!ok.calls.along.some(c => c.opts.categorySet === 7315));
});
