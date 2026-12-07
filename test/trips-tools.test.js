const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTripStore } = require('../src/core/trips/store');
const { createTripTools } = require('../src/core/tools/trips');
const { createGroup } = require('../src/core/skills/trips');
const { tripsPlugin, createQueue } = require('../src/core/trips/plugin');
const { validateManifest } = require('../src/core/plugins/manifest');
const { createLeaveByMonitor } = require('../src/core/proactive/monitors/leave-by');
const { createTripWatchMonitor } = require('../src/core/proactive/monitors/trip-watch');
const { DEFAULT_MONITORS } = require('../src/core/proactive/monitor-config');
const { selectGroups } = require('../src/core/skills/select');
const { loadGroups, buildCatalog } = require('../src/core/skills');
const { toolDeps } = require('./helpers/tool-deps');
const { createLedger } = require('../src/core/tools/ledger');
const { createToolRunner } = require('../src/core/tools/registry');
const { isUntrustedTool, isSummaryExcluded, unbackedClaim, UNBACKED_FIX } = require('../src/core/brain/guard');
const { createOrchestrator } = require('../src/core/orchestrator');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { DEFAULTS } = require('../src/core/config');
const { createFakeProvider } = require('./helpers/fake-provider');
const { createExtractor } = require('../src/core/memory/extract');
const { createTripService } = require('../src/core/trips/service');

const MIN = 60000, HOUR = 3600000;
const T0 = Date.UTC(2026, 11, 1, 14, 0);
const KEY = 'tt-secret-key-123';

// a Plan shaped like composePlan's, written by hand
function plan(over = {}) {
  return {
    id: 't1a2b3c4d', rev: 1, createdAt: T0, checkedAt: T0, stale: false,
    origin: { name: 'Home', lat: 32.5, lon: -99.8, exact: true, tz: 'America/Chicago' }, dest: { name: 'Dallas', address: 'Dallas, TX', lat: 32.78, lon: -96.8, tz: 'America/Chicago' },
    summary: { km: 290, travelMin: 195, noTrafficMin: 180, delayMin: 15 }, depart: { at: T0, advice: null }, arrive: { at: T0 + 195 * MIN },
    stops: [], fuel: { gallons: 9.1, costUsd: 27.3, priceSource: 'regional', infeasible: [] }, vehicle: { label: '2019 Honda Accord', mpg: 32, mpgEstimated: true, tankGal: 14.8, tankSource: 'you told me', startFuel: 'full', fuelGrade: 'regular' },
    warnings: [], alternatives: [], missing: [], weather: [], route: { points: [], traffic: [], tolls: [] }, ...over,
  };
}

function rig({ hasKey = true, lookup = null, svc = {}, config = { location: { units: 'F' } } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trips-tools-'));
  const file = path.join(dir, 'trips.json');
  const store = createTripStore({ file, now: () => T0 });
  const calls = [];
  const service = {
    planTrip: async r => { calls.push(['planTrip', r]); return plan(); },
    refresh: async () => { calls.push(['refresh']); return { plan: plan({ rev: 2 }), changes: [{ kind: 'arrive', text: 'arrival moved 12 minutes later' }] }; },
    current: () => null, cancel: () => false, show: () => {}, ack: p => calls.push(['ack', p]),
    savePlace: async (name, address) => { calls.push(['savePlace', name, address]); store.places.put({ name, address: '742 Evergreen Terrace, Abilene, TX 79601, United States', lat: 32.5, lon: -99.8 }); return { name }; },
    refreshCommute: async () => ({ rev: 1, checkedAt: T0, homeExact: true, next: null, places: [] }),
    ...svc,
  };
  const tools = Object.fromEntries(createTripTools({ service, store, vehicleLookup: lookup, getConfig: () => config, hasKey: () => hasKey, now: () => T0 }).map(t => [t.name, t]));
  return { tools, service, store, calls, file };
}

const ACCORD_TRIMS = [
  { epaId: '1', label: 'Auto (S6), 4 cyl, 2.5 L', cityMpg: 29, hwyMpg: 35, combMpg: 32, fuelGrade: 'regular' },
  { epaId: '2', label: 'Auto (S10), 4 cyl, 2.0 L, Turbo', cityMpg: 22, hwyMpg: 32, combMpg: 26, fuelGrade: 'regular' },
];

test('trip_plan returns facts and the written plan', async () => {
  const { tools, calls } = rig();
  const out = await tools.trip_plan.run({ to: 'Dallas', depart: '2026-12-02T14:30', stopAt: ['coffee'], avoidTolls: true, fuelLevel: 0.5 });
  assert.match(out, /Destination Dallas: 180 mi/);   // facts, in miles (config units F)
  assert.match(out, /Written plan:\nTrip to Dallas: 180 mi/);
  const [, req] = calls[0];
  assert.equal(req.to, 'Dallas');
  assert.equal(req.departAt, new Date(2026, 11, 2, 14, 30).getTime());   // an ISO local time without an offset is local
  assert.deepEqual(req.stopAt, ['coffee']);
  assert.equal(req.avoidTolls, true);
  assert.equal(req.startFuel, 0.5);
});

test('trip_plan uses kilometres when units are not F and plans the way back when asked', async () => {
  const back = plan({ depart: { at: T0 + 5 * HOUR }, arrive: { at: T0 + 8 * HOUR }, origin: { tz: 'America/Chicago' }, dest: { tz: 'America/Chicago' } });
  const { tools } = rig({ config: { location: { units: 'C' } }, svc: { planTrip: async () => plan({ returnLeg: back }) } });
  const out = await tools.trip_plan.run({ to: 'Dallas', returnAt: '2026-12-03T09:00' });
  assert.match(out, /290 km/);
  assert.match(out, /\nReturn: leave 1:00 PM, arrive about 4:00 PM \(3 h 15 min, 290 km\)\./);   // 19:00 and 22:00 UTC in Chicago
});

test('trip_plan without TOMTOM_API_KEY says how to set it and makes no request', async () => {
  const { tools, calls } = rig({ hasKey: false });
  for (const [name, args] of [['trip_plan', { to: 'Dallas' }], ['trip_status', {}], ['commute_time', {}], ['place_save', { name: 'home', address: '1 Main St' }]]) {
    await assert.rejects(tools[name].run(args), e => /TOMTOM_API_KEY/.test(e.message) && /docs\/trips\.md/.test(e.message), name);
  }
  assert.deepEqual(calls, []);
});

test('trip_plan refuses a time it cannot read, and a bare date, before any request', async () => {
  const { tools, calls } = rig();
  await assert.rejects(tools.trip_plan.run({ to: 'Dallas', depart: 'tomorrow at 2' }), /local date and time like 2026-12-02T14:30/);
  await assert.rejects(tools.trip_plan.run({ to: 'Dallas', arriveBy: '2026-12-02' }), /arrival time/);
  await assert.rejects(tools.trip_plan.run({ to: 'Dallas', fuelLevel: 'lots' }), /fuelLevel/);
  assert.deepEqual(calls, []);
});

test('trip_plan turns a service error into plain words and never echoes an unknown error message', async () => {
  for (const [code, want] of [['QUOTA', /daily limit/], ['NO_ROUTE', /no driving route/], ['NOT_FOUND', /could not find that place/], ['KEY', /TOMTOM_API_KEY/], ['RATE', /busy right now/], ['BAD_TIME', /already passed/]]) {
    const { tools } = rig({ svc: { planTrip: async () => { throw Object.assign(new Error('That arrival time has already passed'), { code }); } } });
    await assert.rejects(tools.trip_plan.run({ to: 'x' }), want, code);
  }
  const { tools } = rig({ svc: { planTrip: async () => { throw Object.assign(new Error(`HTTP 500 for 742 Evergreen Terrace key=${KEY}`), { code: 'WEIRD' }); } } });
  await assert.rejects(tools.trip_plan.run({ to: 'x' }), e => /failed \(WEIRD\)/.test(e.message) && !/Evergreen|tt-secret/.test(e.message));
});

test('trip_plan picks a saved car by name and refuses an unknown one', async () => {
  const { tools, store, calls } = rig();
  store.vehicles.put({ label: '2019 Honda Accord', combMpg: 32 });
  const truck = store.vehicles.put({ label: '2015 Ford F-150', combMpg: 18 });
  await tools.trip_plan.run({ to: 'Dallas', vehicle: 'f-150' });
  assert.equal(calls[0][1].vehicleId, truck.id);
  await assert.rejects(tools.trip_plan.run({ to: 'Dallas', vehicle: 'tesla' }), /do not have a car called "tesla".*2019 Honda Accord/);
});

test('vehicle_set with two trims asks which, and saves nothing', async () => {
  const lookup = { models: async () => ACCORD_TRIMS, tankSize: async () => { throw new Error('not reached'); } };
  const { tools, store } = rig({ lookup });
  const out = await tools.vehicle_set.run({ year: 2019, make: 'Honda', model: 'Accord' });
  assert.match(out, /Which one is yours/);
  assert.match(out, /2\.5 L/);
  assert.match(out, /Turbo/);
  assert.deepEqual(store.vehicles.list(), []);
  // a trim that matches neither asks again, it never guesses
  assert.match(await tools.vehicle_set.run({ year: 2019, make: 'Honda', model: 'Accord', trim: 'Sport' }), /Which one is yours/);
  assert.deepEqual(store.vehicles.list(), []);
});

test('vehicle_set with a trim saves the default car, with MPG and the tank size and where it came from', async () => {
  const lookup = { models: async () => ACCORD_TRIMS, tankSize: async () => ({ gallons: 14.8, sourceUrl: 'https://www.caranddriver.com/honda/accord' }) };
  const { tools, store } = rig({ lookup });
  const out = await tools.vehicle_set.run({ year: 2019, make: 'Honda', model: 'Accord', trim: '2.5 L' });
  assert.match(out, /Saved your 2019 Honda Accord/);
  assert.match(out, /32 combined/);
  assert.match(out, /Tank: 14\.8 gallons \(two web pages agree \(caranddriver\.com\)\)/);
  const v = store.vehicles.current();
  assert.deepEqual([v.label, v.combMpg, v.tankGal, v.isDefault, v.epaId], ['2019 Honda Accord', 32, 14.8, true, '1']);
  assert.match(v.tankSource, /caranddriver\.com/);
});

test('vehicle_set with a tank size nobody confirmed says so, and a told size is kept as told', async () => {
  const lookup = { models: async () => [ACCORD_TRIMS[0]], tankSize: async () => null };
  const { tools, store } = rig({ lookup });
  const out = await tools.vehicle_set.run({ year: 2019, make: 'Honda', model: 'Accord' });   // one trim: no question
  assert.match(out, /Tank size not confirmed/);
  assert.equal(store.vehicles.current().tankGal, null);
  assert.match(await tools.vehicle_set.run({ tankGal: 14.8 }), /tank of your 2019 Honda Accord to 14\.8 gallons \(you told me\)/);
  assert.deepEqual([store.vehicles.current().tankGal, store.vehicles.current().tankSource], [14.8, 'you told me']);
  await assert.rejects(tools.vehicle_set.run({ tankGal: 2 }), /between 5 and 60/);
  assert.match(await tools.vehicle_show.run({}), /2019 Honda Accord \(default\).*29 city, 35 highway, 32 combined mpg; tank 14\.8 gal \(you told me\)/);
  // setting the car again keeps the size that was told, and does not make a second car
  await tools.vehicle_set.run({ year: 2019, make: 'Honda', model: 'Accord' });
  assert.equal(store.vehicles.list().length, 1);
  assert.equal(store.vehicles.current().tankGal, 14.8);
});

test('vehicle_set decodes a VIN, does not store it, and answers an unknown car in plain words', async () => {
  const seen = [];
  const lookup = { decodeVin: async v => { seen.push(v); return { year: 2019, make: 'Honda', model: 'Accord', trim: 'LX', engine: '2.5 L' }; }, models: async () => [ACCORD_TRIMS[0]], tankSize: async () => null };
  const { tools, store, file } = rig({ lookup });
  await tools.vehicle_set.run({ vin: '1HGCV1F34KA000000' });
  assert.deepEqual(seen, ['1HGCV1F34KA000000']);
  assert.equal(store.vehicles.list().length, 1);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /1HGCV1F34KA000000/);
  const none = rig({ lookup: { models: async () => [] } });
  await assert.rejects(none.tools.vehicle_set.run({ year: 2019, make: 'Honda', model: 'Nope' }), /lists no 2019 Honda Nope/);
  await assert.rejects(rig().tools.vehicle_set.run({ year: 2019, make: 'Honda', model: 'Accord' }), /not available/);
});

test('place_save home reads back the matched address, and place_list does not read the home address out', async () => {
  const { tools, store, calls } = rig();
  const out = await tools.place_save.run({ name: 'home', address: '742 evergreen ter abilene' });
  assert.deepEqual(calls[0], ['savePlace', 'home', '742 evergreen ter abilene']);
  assert.match(out, /Saved your home\. I matched it to: 742 Evergreen Terrace, Abilene, TX 79601, United States/);
  store.places.put({ name: 'work', address: '500 Main Street, Abilene, TX', lat: 32.4, lon: -99.7 });
  const list = await tools.place_list.run({});
  assert.match(list, /home \(saved\)/);
  assert.match(list, /work \(500 Main Street, Abilene, TX\)/);
  assert.doesNotMatch(list, /Evergreen/);
  assert.equal(tools.place_save.effect, 'write');
});

test('place_save fails loudly when the place did not end up saved, and place_forget forgets', async () => {
  const { tools, store } = rig({ svc: { savePlace: async () => ({}) } });
  await assert.rejects(tools.place_save.run({ name: 'gym', address: '9 Elm Road' }), /did not end up saved/);
  await assert.rejects(tools.place_save.run({ name: '', address: 'x' }), /What should I call/);
  store.places.put({ name: 'gym', address: '9 Elm Road', lat: 1, lon: 2 });
  assert.equal(await tools.place_forget.run({ name: 'Gym' }), 'Forgot Gym.');
  assert.equal(store.places.get('gym'), null);
  await assert.rejects(tools.place_forget.run({ name: 'gym' }), /no place called "gym"/);
});

test('trip_history counts planned trips this year and never claims a drive time', async () => {
  const { tools, store } = rig();
  for (const [at, dest, min] of [[T0 - 60 * 86400e3, 'Dallas', 190], [T0 - 30 * 86400e3, 'Dallas', 200], [T0 - 2 * 86400e3, 'Dallas', 210], [T0 - 3 * 86400e3, 'Austin', 240], [Date.UTC(2025, 5, 1), 'Dallas', 100]]) store.history.add({ at, dest, km: 300, travelMin: min, stops: [] });
  const one = await tools.trip_history.run({ to: 'dallas' });
  assert.match(one, /planned Dallas 3 times this year/);
  assert.match(one, /planned drive of about 3 h 30 min \(an estimate made then, not a recorded drive\)/);   // the newest of this year's three
  assert.match(await tools.trip_history.run({}), /Dallas 3; Austin 1\. These are plans, not recorded drives/);
  assert.match(await tools.trip_history.run({ to: 'Houston' }), /not planned a trip to Houston this year/);
});

test('trip_status re-plans, says what changed and marks the announcement as heard', async () => {
  const { tools, calls } = rig();
  const out = await tools.trip_status.run({});
  assert.match(out, /^What changed: arrival moved 12 minutes later\./);
  assert.match(out, /Destination Dallas/);
  assert.deepEqual(calls.at(-1), ['ack', 'trip:t1a2b3c4d:']);
  const calm = rig({ svc: { refresh: async () => ({ plan: plan(), changes: [] }) } });
  assert.match(await calm.tools.trip_status.run({}), /^Nothing important has changed\./);
  const none = rig({ svc: { refresh: async () => { throw Object.assign(new Error('x'), { code: 'NO_PLAN' }); } } });
  await assert.rejects(none.tools.trip_status.run({}), /no trip planned/);
});

test('trip_show, trip_cancel and their no-plan answers', async () => {
  const shown = [];
  let have = true;
  const { tools } = rig({ svc: { show: k => { if (!have) throw Object.assign(new Error('x'), { code: 'NO_PLAN' }); shown.push(k); }, current: () => (have ? plan() : null), cancel: () => { const was = have; have = false; return was; } } });
  assert.match(await tools.trip_show.run({}), /show the route/);
  assert.match(await tools.trip_show.run({ fly: true }), /fly along/);
  assert.deepEqual(shown, ['frame', 'fly']);
  assert.equal(await tools.trip_cancel.run({}), 'Cancelled the trip to Dallas.');
  await assert.rejects(tools.trip_cancel.run({}), /no trip planned/);
  await assert.rejects(tools.trip_show.run({}), /no trip planned/);
});

test('commute_time: the next event, a saved place, and nothing coming', async () => {
  const start = T0 + 3 * HOUR;
  const c = { rev: 2, checkedAt: T0, homeExact: true, next: { start, where: '500 Main St', travelMin: 18, delayMin: 6, leaveAt: start - 23 * MIN }, places: [{ name: 'work', travelMin: 12, delayMin: 0 }] };
  const { tools, calls } = rig({ svc: { refreshCommute: async () => c } });
  const next = await tools.commute_time.run({});
  assert.match(next, /500 Main St at \d+:\d\d (AM|PM)\. Driving from home takes about 18 min with traffic \(6 min of it delay\), so leave by/);
  assert.deepEqual(calls.at(-1), ['ack', `leave:${start}:soon`]);
  assert.match(await tools.commute_time.run({ place: 'Work' }), /Driving to work from home: about 12 min with traffic\./);
  await assert.rejects(tools.commute_time.run({ place: 'gym' }), /no saved place called "gym" \(saved: work\)/);
  const idle = rig({ svc: { refreshCommute: async () => ({ ...c, next: null, homeExact: false }) } });
  const none = await idle.tools.commute_time.run({});
  assert.match(none, /nothing to leave for/);
  assert.match(none, /from your city-level location \(no home address saved\)/);
});

test('the trips group lists exactly the plugin tools, is picked for drive questions, and reports the missing key', async () => {
  const g = createGroup({ trips: { service: {}, store: {}, getConfig: () => ({}), hasKey: () => false } });
  assert.deepEqual(g.tools.map(t => t.name).sort(), [...tripsPlugin.tools].sort());
  assert.deepEqual(g.status(), { ok: false, detail: 'no TOMTOM_API_KEY set (see docs/trips.md)' });
  assert.equal(createGroup({ trips: { hasKey: () => true } }).status().ok, true);
  assert.equal(createGroup({}), null);
  for (const t of g.tools.filter(t => ['trip_plan', 'trip_status', 'commute_time'].includes(t.name))) assert.equal(t.untrusted, true, t.name);
  const catalog = buildCatalog(loadGroups(toolDeps()));
  assert.ok(catalog.ids.indexOf('trips') > catalog.ids.indexOf('knowledge'));
  for (const q of ['how long to drive to Dallas', 'when do I need to leave for my appointment', 'where should I stop for gas on the way to Austin', 'what is the traffic like to work', 'my car is a 2019 Honda Accord',
    // said on the phone 2026-12-06 and routed to plain chat (no trip tools): the car and distance questions
    "I'm in a buick lesabre 1996", 'I drive a 2012 Ford F-150', 'how far am I from hendricks', 'how far is Midland from here', 'distance to Austin']) {
    assert.ok(selectGroups(q, { lastGroups: [], source: 'text' }, catalog).includes('trips'), q);
  }
  assert.ok(!selectGroups('how far along is the download', { lastGroups: [], source: 'text' }, catalog).includes('trips'));
  assert.ok(!selectGroups('add milk to my grocery list', { lastGroups: [], source: 'text' }, catalog).includes('trips'));
});

test('trips plugin manifest validates, names its events and builds nothing without a context', () => {
  assert.deepEqual(validateManifest(tripsPlugin), []);
  assert.deepEqual(tripsPlugin.events, ['trip', 'commute']);
  assert.equal(tripsPlugin.routes.bridge, 'trips');
  assert.equal(tripsPlugin.routes.build({}), null);
  assert.deepEqual(tripsPlugin.catalog({}), {});
  assert.equal(tripsPlugin.health({}), null);
  tripsPlugin.start({});   // no context: nothing to start
  tripsPlugin.stop({});
});

test('plugin create makes the service from the environment; health says which keys are set, never what they are', () => {
  const saved = { TOMTOM_API_KEY: process.env.TOMTOM_API_KEY, GOOGLE_PLACES_API_KEY: process.env.GOOGLE_PLACES_API_KEY, EIA_API_KEY: process.env.EIA_API_KEY, FOURSQUARE_API_KEY: process.env.FOURSQUARE_API_KEY };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trips-plug-'));
  const make = () => { const ctx = { dataDir: dir, log: () => {}, fetcher: { getJson: async () => ({}) }, web: {}, getConfig: () => ({}), bus: { emit() {} } }; tripsPlugin.create(ctx); return ctx; };
  try {
    for (const k of Object.keys(saved)) delete process.env[k];
    let ctx = make();
    assert.deepEqual(tripsPlugin.health(ctx), { tomtom: false, google: false, foursquare: false, eia: false });
    assert.equal(ctx.trips.hasKey(), false);
    tripsPlugin.start(ctx);
    assert.equal(ctx.tripsTimer, undefined, 'no key, no watch');
    process.env.TOMTOM_API_KEY = KEY; process.env.EIA_API_KEY = 'eia-secret-456';
    ctx = make();
    assert.deepEqual(tripsPlugin.health(ctx), { tomtom: true, google: false, foursquare: false, eia: true });
    assert.doesNotMatch(JSON.stringify(tripsPlugin.health(ctx)), /secret/);
    assert.deepEqual(Object.keys(tripsPlugin.catalog(ctx)), ['trips']);
    assert.equal(typeof tripsPlugin.routes.build(ctx).tile, 'function');
    assert.equal(tripsPlugin.routes.build(ctx).commute(), null, 'no commute worked out yet');
    assert.equal(tripsPlugin.routes.build(ctx).plan(), null);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('plugin start runs the service tick once a minute into the queue, and stop clears the timer', async () => {
  const realSet = global.setInterval, realClear = global.clearInterval;
  const timers = [], cleared = [];
  global.setInterval = (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; };
  global.clearInterval = t => cleared.push(t);
  try {
    const queue = createQueue();
    const ticks = [];
    const ctx = { log: () => {}, trips: { hasKey: () => true, tiles: { prune() {} }, queue, service: { tick: async at => { ticks.push(at); return [{ key: 'leave:1:soon', text: 'go' }]; } } } };
    tripsPlugin.start(ctx);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 60000);
    await timers[0].fn();
    assert.equal(ticks.length, 1);
    assert.deepEqual(queue.take('leave:'), { key: 'leave:1:soon', text: 'go' });
    tripsPlugin.stop(ctx);
    assert.deepEqual(cleared, [timers[0]]);
    assert.equal(ctx.tripsTimer, null);
  } finally { global.setInterval = realSet; global.clearInterval = realClear; }
});

test('the queue hands over one item per take by prefix, oldest first, once, and drops stale ones', () => {
  let t = 1000;
  const q = createQueue({ now: () => t });
  q.push([{ key: 'leave:1:soon', text: 'a' }, { key: 'trip:x:arrive:2', text: 'b' }, { key: 'leave:1:now', text: 'c' }, { key: 'leave:1:soon', text: 'dup' }]);
  assert.equal(q.size(), 3);
  assert.equal(q.take('leave:').text, 'a');
  assert.equal(q.take('leave:').text, 'c');
  assert.equal(q.take('leave:'), null);
  assert.equal(q.take('trip:').text, 'b');
  q.push([{ key: 'trip:y', text: 'old' }]);
  t += 11 * MIN;
  assert.equal(q.take('trip:'), null);
  q.push([null, {}, { text: 'no key' }]);
  assert.equal(q.size(), 0);
});

test('leaveBy and tripWatch monitors hand over one queued item per check, cleaned, and are on by default', async () => {
  assert.deepEqual(DEFAULT_MONITORS.leaveBy, { enabled: true });
  assert.deepEqual(DEFAULT_MONITORS.tripWatch, { enabled: true });
  const q = createQueue();
  const leave = createLeaveByMonitor({ take: () => q.take('leave:') });
  const watch = createTripWatchMonitor({ take: () => q.take('trip:') });
  assert.equal(leave.enabled({ leaveBy: { enabled: true } }), true);
  assert.equal(leave.enabled({ leaveBy: { enabled: false } }), false);
  assert.equal(watch.enabled({}), false);
  assert.throws(() => createLeaveByMonitor({}), /take/);
  assert.throws(() => createTripWatchMonitor({}), /take/);
  assert.equal(await leave.check({}, {}, {}, 0), null);
  q.push([{ key: 'leave:9:soon', text: 'Time to leave for Dentist in 10 minutes — 18 minutes to get there with traffic.' }, { key: 'leave:9:now', text: 'now' }, { key: 'trip:t1:arrive:3', text: 'Trip to Dallas: arrival moved 12 minutes later.' }]);
  assert.deepEqual(await leave.check({}, {}, {}, 0), { kind: 'info', key: 'leave:9:soon', text: 'Time to leave for Dentist in 10 minutes - 18 minutes to get there with traffic.' });
  assert.deepEqual(await watch.check({}, {}, {}, 0), { kind: 'info', key: 'trip:t1:arrive:3', text: 'Trip to Dallas: arrival moved 12 minutes later.' });
  assert.equal((await leave.check({}, {}, {}, 0)).key, 'leave:9:now');
  assert.equal(await leave.check({}, {}, {}, 0), null);
});

test('main.js lists the trips plugin and both monitors', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(src, /\.use\(require\('\.\.\/core\/trips\/plugin'\)\.tripsPlugin\)/);
  assert.match(src, /createLeaveByMonitor\(\{ take: \(\) => ctx\.trips\?\.queue\.take\('leave:'\) \?\? null \}\)/);
  assert.match(src, /createTripWatchMonitor\(\{ take: \(\) => ctx\.trips\?\.queue\.take\('trip:'\) \?\? null \}\)/);
});

// ---- fix round 1: journal redaction, needsClean, the summary extractor, and watches for switched-off monitors
const HOME_TEXT = '742 Evergreen Terrace, Abilene, TX 79601, United States';

test('ledger: a tool without journalRedact journals its arguments and text exactly as before', async () => {
  const journal = [];
  const runner = createToolRunner([{ name: 'send', description: 's', params: {}, effect: 'write', async run() { return 'sent to bob'; } }]);
  await runner.run('send', { to: 'bob' }, { turn: { tainted: false }, ledger: createLedger({ journal: { call: e => journal.push(e) } }), sessionId: 's1', turnId: 't1' });
  assert.equal(journal.length, 1);
  assert.equal(journal[0].k, 'send|{"to":"bob"}');
  assert.equal(journal[0].text, 'sent to bob');
});

test('ledger: journalRedact writes the named arguments as [redacted] and no result text, while the live ledger still works', async () => {
  const journal = [];
  const ran = { n: 0 };
  const runner = createToolRunner([{ name: 'save', description: 's', params: {}, effect: 'write', idempotent: true, journalRedact: ['address'], async run() { ran.n++; return `saved ${HOME_TEXT}`; } }]);
  const ledger = createLedger({ journal: { call: e => journal.push(e) } });
  const ctx = { turn: { tainted: false }, ledger, sessionId: 's1', turnId: 't1' };
  const r = await runner.run('save', { name: 'home', address: '742 evergreen ter' }, ctx);
  assert.match(r.text, /Evergreen/);   // the model still gets the real answer
  assert.equal(journal.length, 1);
  assert.equal(journal[0].k, 'save|{"address":"[redacted]","name":"home"}');
  assert.equal(journal[0].text, '[redacted]');
  assert.doesNotMatch(JSON.stringify(journal), /evergreen/i);
  const again = await runner.run('save', { name: 'home', address: '742 evergreen ter' }, ctx);   // an immediate repeat is still recognised
  assert.match(again.text, /^Already done/);
  assert.equal(ran.n, 1);
});

test('the trips tools declare what they hide from the journal and need a clean turn', () => {
  const { tools } = rig();
  assert.deepEqual(tools.place_save.journalRedact, ['address']);
  assert.equal(tools.place_save.summaryExclude, true);
  assert.notEqual(tools.place_save.untrusted, true);
  assert.deepEqual(tools.vehicle_set.journalRedact, ['vin']);
  assert.deepEqual(tools.trip_plan.journalRedact, ['to', 'via', 'stopAt']);
  for (const n of ['place_save', 'place_forget', 'vehicle_set']) { assert.equal(tools[n].effect, 'write', n); assert.equal(tools[n].needsClean, true, n); }
});

test('a tainted turn cannot run place_save, vehicle_set or place_forget', async () => {
  const { tools, calls } = rig({ lookup: { models: async () => [ACCORD_TRIMS[0]], tankSize: async () => null } });
  const runner = createToolRunner([tools.place_save, tools.vehicle_set, tools.place_forget]);
  const tainted = { turn: { tainted: true }, ledger: createLedger({}), sessionId: 's1', turnId: 't1' };
  for (const [name, args] of [['place_save', { name: 'home', address: '1 Attacker Way' }], ['vehicle_set', { year: 2019, make: 'Honda', model: 'Accord' }], ['place_forget', { name: 'home' }]]) {
    const r = await runner.run(name, args, tainted);
    assert.equal(r.ok, false, name);
    assert.equal(r.denied, true, name);
  }
  assert.deepEqual(calls, [], 'nothing ran');
  const clean = await runner.run('place_save', { name: 'home', address: '12 Oak Street' }, { ...tainted, turn: { tainted: false } });
  assert.equal(clean.ok, true);
});

test('place_save A, B, A runs all three times (a write bumps the epoch)', async () => {
  const { tools, calls } = rig();
  const runner = createToolRunner([tools.place_save]);
  const ctx = { turn: { tainted: false }, ledger: createLedger({}), sessionId: 's1', turnId: 't1' };
  for (const a of ['A street', 'B street', 'A street']) assert.equal((await runner.run('place_save', { name: 'home', address: a }, ctx)).ok, true);
  assert.deepEqual(calls.map(c => c[2]), ['A street', 'B street', 'A street']);
});

test('the chat-summary extractor drops the assistant read-back of a place_save turn', async () => {
  const catalog = buildCatalog(loadGroups(toolDeps()));
  assert.equal(isUntrustedTool('place_save', catalog), false, 'not untrusted: it would not count as done');
  assert.equal(isSummaryExcluded('place_save', catalog), true);
  assert.equal(isSummaryExcluded('place_list', catalog), false);
  const seen = [];
  const extractor = createExtractor({ complete: async messages => { seen.push(messages.map(m => m.content).join('\n')); return ''; }, memory: { propose: () => ({}) }, chats: { markTried() {}, upsertSummary: () => null, mentions() {} }, isUntrusted: name => isUntrustedTool(name, catalog) || isSummaryExcluded(name, catalog) });   // the callback main.js hands the extractor
  await extractor.run({ id: 's', title: 't', messages: [
    { role: 'user', content: 'my home address is 742 Evergreen Terrace' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'place_save', args: { name: 'home', address: '742 Evergreen Terrace' } }] },
    { role: 'tool', name: 'place_save', content: `Saved your home. I matched it to: ${HOME_TEXT}.` },
    { role: 'assistant', content: `Done. I matched your home to ${HOME_TEXT}.` },
  ] });
  assert.equal(seen.length > 0, true);
  assert.doesNotMatch(seen.join('\n'), /matched your home/);
  assert.doesNotMatch(seen.join('\n'), /United States/);
});

test('tick runs only what its monitors listen for', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trips-tick-'));
  const store = createTripStore({ file: path.join(dir, 'trips.json'), now: () => T0 });
  const seen = [];
  const tomtom = { route: async () => { seen.push('route'); throw new Error('no route in this test'); }, geocode: async () => [], alongRoute: async () => [], tile: async () => null };
  store.places.put({ name: 'home', address: 'x', lat: 32.5, lon: -99.8 });
  const svc = createTripService({ store, tomtom, getConfig: () => ({ location: { city: 'Abilene, TX', lat: 32.4, lon: -99.7, units: 'F' } }), readCalendar: async () => { seen.push('calendar'); return []; }, now: () => T0 });
  await svc.tick(T0, { plan: false, commute: false });
  assert.deepEqual(seen, [], 'nothing asked for a switched-off feature');
  await svc.tick(T0, { plan: false, commute: true });
  assert.deepEqual(seen, ['calendar']);
  seen.length = 0;
  await svc.tick(T0 + 11 * MIN);   // defaults: both on
  assert.deepEqual(seen, ['calendar']);
});

test('plugin start hands the monitor switches to the service tick, and defers the tile prune', async () => {
  const realSet = global.setInterval, realImmediate = global.setImmediate;
  const timers = [], later = [];
  global.setInterval = (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; };
  global.setImmediate = fn => { later.push(fn); return {}; };
  try {
    const got = [];
    let pruned = 0;
    const mk = monitors => ({ log: () => {}, getConfig: () => ({ proactive: { monitors } }), trips: { hasKey: () => true, tiles: { prune() { pruned++; } }, queue: createQueue(), service: { tick: async (at, o) => { got.push(o); return []; } } } });
    tripsPlugin.start(mk({ tripWatch: { enabled: true }, leaveBy: { enabled: false } }));
    assert.equal(pruned, 0, 'the prune waits for a later turn of the loop');
    later.forEach(f => f());
    assert.equal(pruned, 1);
    await timers[0].fn();
    tripsPlugin.start(mk({ tripWatch: { enabled: false }, leaveBy: { enabled: true } }));
    await timers[1].fn();
    assert.deepEqual(got, [{ plan: true, commute: false }, { plan: false, commute: true }]);
  } finally { global.setInterval = realSet; global.setImmediate = realImmediate; }
});

test('ledger: a repeated non-idempotent write is still "Already done" after another write (only idempotent writes re-run)', async () => {
  const ran = [];
  const mk = idempotent => createToolRunner([{ name: 'w', description: 'w', params: {}, effect: 'write', idempotent, async run(a) { ran.push(a.v); return `did ${a.v}`; } }]);
  for (const [idempotent, want] of [[false, ['A', 'B']], [true, ['A', 'B', 'A']]]) {
    ran.length = 0;
    const runner = mk(idempotent);
    const ctx = { turn: { tainted: false }, ledger: createLedger({}), sessionId: 's1', turnId: 't1' };
    for (const v of ['A', 'B', 'A']) await runner.run('w', { v }, ctx);
    assert.deepEqual(ran, want, `idempotent ${idempotent}`);
  }
});

test('a place_save success counts as done: the natural confirmation is not rewritten, through the real orchestrator', async () => {
  for (const sentence of ['I saved your home as 742 Evergreen Terrace, Abilene.', 'I have set your home address.', 'Done. I matched your home to 742 Evergreen Terrace.']) {
    const { tools } = rig();
    const fp = createFakeProvider([
      [{ type: 'tool_call', id: 'a', name: 'place_save', args: { name: 'home', address: '742 Evergreen Terrace' } }, { type: 'done' }],
      [{ type: 'token', text: sentence }, { type: 'done' }],
    ]);
    const providers = createRegistry();
    providers.add(NullProvider); providers.add(fp);
    const sessions = createSessionStore(fs.mkdtempSync(path.join(os.tmpdir(), 'trips-orch-')));
    const o = createOrchestrator({ bus: createBus(), sessions, providers, tools: createToolRunner([tools.place_save]), ledger: createLedger({}), getConfig: () => ({ ...DEFAULTS, provider: fp.id }) });
    const sess = sessions.create(); sessions.save(sess);
    const res = await o.send(sess.id, 'my home address is 742 Evergreen Terrace', { source: 'text' });
    assert.equal(res.reply, sentence);
    assert.ok(!res.reply.includes(UNBACKED_FIX), sentence);
  }
});

test('typical trip_plan confirmations are not read as an unbacked claim, and trip_plan keeps its untrusted flag', () => {
  const { tools } = rig();
  assert.equal(tools.trip_plan.untrusted, true);   // its stop names come from outside, so the turn is tainted; such a result does not count toward okTools (0 below)
  for (const reply of ["I've planned your drive to Dallas — about 3 hours 10 minutes.", 'Your trip is planned: leave by 6:40.', 'The drive to Dallas takes about 3 hours 10 minutes. Leave by 6:40.']) {
    assert.equal(unbackedClaim(reply, 0), false, reply);
  }
});

// ---- final review fixes
test('C-I1: the slow trips tools ask for more than the runner default of 10 s, and trip_plan / trip_cancel are idempotent', () => {
  const { tools } = rig();
  for (const n of ['trip_plan', 'trip_status', 'commute_time', 'vehicle_set', 'place_save']) assert.ok(tools[n].timeoutMs >= 30000 && tools[n].timeoutMs <= 45000, `${n} timeoutMs ${tools[n].timeoutMs}`);
  assert.equal(tools.trip_plan.idempotent, true);
  assert.equal(tools.trip_cancel.idempotent, true);
});

test('C-I1: plan X, cancel, plan X again within a minute plans again; plan, cancel, plan, cancel cancels again', async () => {
  const state = { planned: null };
  const { tools, calls } = rig({ svc: {
    planTrip: async r => { calls.push(['planTrip', r.to]); state.planned = plan(); return state.planned; },
    current: () => state.planned, cancel: () => { calls.push(['cancel']); const had = !!state.planned; state.planned = null; return had; },
  } });
  const runner = createToolRunner([tools.trip_plan, tools.trip_cancel]);
  const ctx = { turn: { tainted: false }, ledger: createLedger({}), sessionId: 's1', turnId: 't1' };
  for (const [name, args] of [['trip_plan', { to: 'Dallas' }], ['trip_cancel', {}], ['trip_plan', { to: 'Dallas' }], ['trip_cancel', {}]]) {
    const r = await runner.run(name, args, ctx);
    assert.equal(r.ok, true, name);
    assert.doesNotMatch(r.text, /^Already done/, name);
  }
  assert.deepEqual(calls.map(c => c[0]), ['planTrip', 'cancel', 'planTrip', 'cancel']);
});

test('C-I1: a trip_plan that timed out is not refused on the retry (it is idempotent), where a plain write would be', async () => {
  const { tools } = rig();
  let n = 0;
  const slow = { ...tools.trip_plan, timeoutMs: 20, async run() { n++; if (n === 1) await new Promise(r => setTimeout(r, 200)); return 'planned'; } };
  const runner = createToolRunner([slow]);
  const ctx = { turn: { tainted: false }, ledger: createLedger({}), sessionId: 's1', turnId: 't1' };
  const first = await runner.run('trip_plan', { to: 'Dallas' }, ctx);
  assert.equal(first.ok, false);
  const again = await runner.run('trip_plan', { to: 'Dallas' }, ctx);
  assert.equal(again.ok, true);
  assert.equal(again.text, 'planned');
});

test('C-M1: commute_time names the configured leave buffer, not a fixed five minutes', async () => {
  const start = T0 + 3 * HOUR;
  const c = { rev: 2, checkedAt: T0, homeExact: true, next: { start, where: '500 Main St', travelMin: 18, delayMin: 0, leaveAt: start - 28 * MIN }, places: [] };
  for (const [cfg, want] of [[{ location: { units: 'F' }, trips: { leaveBufferMin: 10 } }, /\(10 minutes to spare\)/], [{ location: { units: 'F' } }, /\(5 minutes to spare\)/]]) {
    const { tools } = rig({ svc: { refreshCommute: async () => c }, config: cfg });
    assert.match(await tools.commute_time.run({}), want);
  }
});

test('C-I2: a turn that ran a private tool leaves the cortex: the user\'s own line and its facts too', async () => {
  const seen = [];
  const mk = () => createExtractor({ complete: async messages => { seen.push(messages.map(m => m.content).join('\n')); return ''; }, memory: { propose: () => ({}) }, chats: { markTried() {}, upsertSummary: () => null, mentions() {} }, isPrivate: name => name === 'place_save' });
  await mk().run({ id: 's', title: 't', messages: [
    { role: 'user', content: 'my home address is 742 Evergreen Terrace' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'place_save', args: { name: 'home', address: '742 Evergreen Terrace' } }] },
    { role: 'tool', name: 'place_save', content: `Saved your home. I matched it to: ${HOME_TEXT}.` },
    { role: 'assistant', content: 'Done.' },
  ] });
  assert.deepEqual(seen, [], 'nothing left to summarize: the model was never asked');
  seen.length = 0;
  await mk().run({ id: 's', title: 't', messages: [
    { role: 'user', content: 'I love hiking on weekends' },
    { role: 'assistant', content: 'Nice.' },
    { role: 'user', content: 'my home address is 742 Evergreen Terrace' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'place_save', args: { name: 'home', address: '742 Evergreen Terrace' } }] },
    { role: 'tool', name: 'place_save', content: 'Saved.' },
    { role: 'assistant', content: 'Done.' },
    { role: 'user', content: 'what is the capital of France' },
  ] });
  const text = seen.join('\n');
  assert.match(text, /hiking/);
  assert.match(text, /capital of France/);
  assert.doesNotMatch(text, /Evergreen|home address/);
});

test('C-I2: main.js hands the extractor and the activity journal the private-tool lookups', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(src, /isPrivate: name => isSummaryExcluded\(name, ctx\.catalog\)/);
  assert.match(src, /createActivityJournal\(\{[^}]*toolPrivacy:/);
});

test('C-M2: the tile prune also runs from the watch tick once a day', async () => {
  const realSet = global.setInterval, realImmediate = global.setImmediate, realNow = Date.now;
  const timers = [];
  global.setInterval = (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; };
  global.setImmediate = fn => { fn(); return {}; };
  let clock = realNow(), pruned = 0;
  Date.now = () => clock;
  try {
    const ctx = { log: () => {}, getConfig: () => ({ proactive: { monitors: {} } }), trips: { hasKey: () => true, tiles: { prune() { pruned++; } }, queue: createQueue(), service: { tick: async () => [] } } };
    tripsPlugin.start(ctx);
    assert.equal(pruned, 1, 'at start');
    clock += 23 * HOUR; await timers[0].fn();
    assert.equal(pruned, 1, 'not yet');
    clock += 2 * HOUR; await timers[0].fn();
    assert.equal(pruned, 2, 'a day on');
    clock += 3 * HOUR; await timers[0].fn();
    assert.equal(pruned, 2, 'and then a day after that');
  } finally { global.setInterval = realSet; global.setImmediate = realImmediate; Date.now = realNow; }
});

test('C-I6: Settings has a switch for each trips monitor, wired to the monitor config keys the plugin reads', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/ui/settings.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../src/ui/settings.js'), 'utf8');
  for (const [id, key] of [['monLeave', 'leaveBy'], ['monTrip', 'tripWatch']]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
    assert.ok(js.includes(`$('${id}').checked = !!mon.${key}?.enabled;`), `${id} shows the config`);
    assert.ok(js.includes(`$('${id}').addEventListener('change', e => save({ proactive: { monitors: { ${key}: { enabled: e.target.checked } } } }));`), `${id} saves it`);
  }
  const { applyPatch } = require('../src/core/settings');
  const { config } = applyPatch({ ...DEFAULTS, proactive: { ...DEFAULTS.proactive } }, { proactive: { monitors: { leaveBy: { enabled: false } } } }, {});
  assert.equal(config.proactive.monitors.leaveBy.enabled, false);
  assert.equal(config.proactive.monitors.tripWatch.enabled, true);
});
