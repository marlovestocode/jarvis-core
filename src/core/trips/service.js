'use strict';
// The trip service: turns a request into a stored Plan (providers -> planner -> store), keeps that plan fresh until departure, works
// out the commute (leave-by for the next calendar event with a place), and says what is worth announcing. The wiring (a one-minute
// timer that calls tick, the tools, the bridge) lives elsewhere; nothing here owns a timer.
// Privacy: the home address is read from the store and handed to TomTom only. Events carry an op, an id and a revision, never a place;
// log lines carry error codes, never a message that could quote an address.
const crypto = require('node:crypto');
const { createLegBuilder } = require('./leg');
const { diffPlans } = require('./planner/compose');
const { upcomingPlaceEvents } = require('./calendar');
const { distKm } = require('./geo');
const { TOMTOM_DAILY, QUOTA_FLOOR, norm } = require('./shared');

const MIN = 60000, HOUR = 3600000;
const WATCH_MS = 6 * HOUR;                       // a plan is watched while its departure is this close
const PLAN_EVERY_MS = 15 * MIN, PLAN_LAST_HOUR_EVERY_MS = 5 * MIN;
const KEEP_LEAVE_NOW_MS = 30 * MIN;              // a plan with no departure time ("now") stays up this long
const COMMUTE_HORIZON_MS = 12 * HOUR;
const COMMUTE_EVERY = [[45 * MIN, 3 * MIN], [3 * HOUR, 10 * MIN], [Infinity, 30 * MIN]];   // [event within, refresh every]
const COMMUTE_IDLE_EVERY_MS = 10 * MIN;          // nothing coming up: look at the calendar again this often
const PLACES_EVERY_MS = 30 * MIN;                // drive times to saved places are refreshed on a tick this often (on request, always)
const MAX_PLACES = 6;
const MAX_NAMES = 3;                             // stopAt and via names planned; extra ones are ignored
const HOME_SAME_PLACE_KM = 0.1;                  // a destination this close to home is called Home
const SOON_MS = 10 * MIN;
const TILE_Z = [3, 18];
const EXTRA_PHRASE = `only the first ${MAX_NAMES} stops and waypoints are planned`;
const STALE_PHRASE = 'live traffic (daily limit reached)';
const MAX_MEMORY = 200;                          // acknowledgements and announced keys kept

const fail = (code, message) => Object.assign(new Error(message), { code });
const codeOf = err => err?.code || err?.name || 'error';
const list = v => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
const publicPlan = plan => { if (!plan) return null; const { _req, ...rest } = plan; return rest; };   // _req (how the plan was asked for) stays in the store
const spoken = min => {
  const m = Math.max(1, Math.round(min));
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60), r = m % 60;
  return `${h} hour${h === 1 ? '' : 's'}${r ? ` ${r} minute${r === 1 ? '' : 's'}` : ''}`;
};

// A time the caller gave: epoch ms, a Date or text Date can read. Null when there is none.
function toMs(v) {
  if (v === undefined || v === null || v === '') return null;
  const t = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(t)) throw fail('BAD_TIME', 'I could not read that time');
  return t;
}

function createTripService({ store, tomtom, places = null, eia = null, vehicleLookup = null, fetcher = null, getConfig, readCalendar = async () => [], bus = null, now = Date.now, log = () => {} }) {
  void vehicleLookup;   // vehicles are set up by the tools (trims, tank size); planning only reads what the store holds
  let clockOverride = null;                         // tick(now) runs the whole watch at the time it was given
  const clock = () => clockOverride ?? now();
  const legs = createLegBuilder({ tomtom, places, eia, fetcher, quotaUsed: () => store.quota.used('tomtom'), now: clock, log });

  let reuse = null;                                 // stop candidates and fuel price of the current plan, so a refresh is one route call
  let lastRefreshAt = null;
  let busy = false;
  let commuteState = { rev: 0, checkedAt: null, homeExact: false, next: null, places: [] };
  let approxFrom = null;                            // where the commute starts when no home address is saved ('central Abilene'); null for an exact home
  let nextTitle = null;                             // kept here only: the Commute contract has no title
  let commuteAt = 0, placesAt = 0;
  let commuteRun = null;                            // { places, done } of the refresh in flight
  const announced = new Set();
  const suppressed = [];

  const emit = (type, payload) => { try { bus?.emit(type, payload); } catch (err) { log('trips event failed:', codeOf(err)); } };
  const emitTrip = (op, plan) => emit('trip', { op, id: plan.id, rev: plan.rev });
  const remember = (arr, v) => { arr.push(v); if (arr.length > MAX_MEMORY) arr.splice(0, arr.length - MAX_MEMORY); };

  // ---- places and geocoding
  function originOf(cfg) {
    const h = store.places.get('home');
    if (h && Number.isFinite(h.lat) && Number.isFinite(h.lon)) return { name: 'Home', lat: h.lat, lon: h.lon, exact: true };
    const l = cfg.location || {};
    if (!Number.isFinite(l.lat) || !Number.isFinite(l.lon)) throw fail('NO_ORIGIN', 'There is no home address or location to start from');
    return { name: l.city || 'your area', lat: l.lat, lon: l.lon, exact: false };
  }
  // where the trip starts: the paired phone's own location when it sent one (owner OK 2026-12-06), else home, else the city
  const startOf = (cfg, from) => (from && Number.isFinite(from.lat) && Number.isFinite(from.lon) ? { name: 'Your location', lat: from.lat, lon: from.lon, exact: true, live: true } : originOf(cfg));
  const homePoint = () => { const h = store.places.get('home'); return h && Number.isFinite(h.lat) ? { lat: h.lat, lon: h.lon } : null; };

  async function geocodeText(text, near) {
    const t = String(text ?? '').trim();
    if (!t) throw fail('NOT_FOUND', 'No place was given');
    let hit = store.geocache.get(t);
    if (hit === undefined) {
      hit = (await tomtom.geocode(t, near ? { near: { lat: near.lat, lon: near.lon } } : {}))[0] || null;
      store.geocache.put(t, hit);
    }
    if (!hit) throw fail('NOT_FOUND', 'I could not find that place');
    return hit;
  }

  // A saved place by name, else a geocoded address. The home place never carries its address on into a plan.
  async function resolve(text, origin) {
    const t = String(text ?? '').trim();
    const saved = store.places.get(t);
    if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lon)) {
      const isHome = norm(saved.name) === 'home';
      return { name: isHome ? 'Home' : saved.name, address: isHome ? null : saved.address ?? null, lat: saved.lat, lon: saved.lon };
    }
    const hit = await geocodeText(t, origin);
    const home = homePoint();
    // The home address typed out is still home: it is named Home and its address goes no further than the store.
    if (home && distKm(home, hit) < HOME_SAME_PLACE_KM) return { name: 'Home', address: null, lat: hit.lat, lon: hit.lon };
    return { name: t, address: hit.address, lat: hit.lat, lon: hit.lon };
  }

  async function savePlace(name, address) {
    const nm = String(name ?? '').trim();
    if (!nm) throw fail('INVALID', 'A place needs a name');
    const hit = await geocodeText(address, originOf(getConfig()));
    store.places.put({ name: nm, address: hit.address, lat: hit.lat, lon: hit.lon });
    if (norm(nm) === 'home') { commuteAt = 0; placesAt = 0; }   // the commute starts from home, so it is worked out again
    return { name: nm, address: hit.address };
  }
  const saveHome = address => savePlace('home', address);

  // ---- planning
  const vehicleFor = id => {
    if (!id) return store.vehicles.current();
    const v = store.vehicles.get(id);
    if (!v) throw fail('NO_VEHICLE', 'I do not know that vehicle');
    return v;
  };

  // Stops the user asked for on an earlier trip to the same place (history keeps them flagged), offered again.
  function usualStops(destName) {
    const out = [], seen = new Set();
    for (const h of store.history.list()) {
      if (norm(h.dest) !== norm(destName)) continue;
      for (const s of h.stops || []) {
        if (!s.asked || seen.has(norm(s.name)) || !Number.isFinite(s.lat)) continue;
        seen.add(norm(s.name));
        out.push({ name: s.name, lat: s.lat, lon: s.lon, reason: 'your usual stop' });
      }
    }
    return out.slice(0, 3);
  }

  async function planTrip(req = {}) {
    if (!tomtom) throw fail('KEY', 'TomTom key missing or refused');
    const cfg = getConfig(), t = clock();
    const departMs = toMs(req.departAt), arriveMs = toMs(req.arriveBy), returnMs = toMs(req.returnAt);
    if (arriveMs !== null && arriveMs <= t + MIN) throw fail('BAD_TIME', 'That arrival time has already passed');
    const vehicle = vehicleFor(req.vehicleId);
    const origin = startOf(cfg, req.from);
    const dest = await resolve(req.to, origin);
    const viaNames = list(req.via).map(s => String(s).trim()).filter(Boolean), allAsked = list(req.stopAt).map(s => String(s).trim()).filter(Boolean);
    const via = [];
    for (const v of viaNames.slice(0, MAX_NAMES)) via.push(await resolve(v, origin));
    const askedNames = allAsked.slice(0, MAX_NAMES);
    const future = departMs !== null && departMs > t + 2 * MIN ? departMs : null;
    const leaveNow = future === null && arriveMs === null;
    const request = {
      dest, via, askedNames, extraIgnored: viaNames.length > MAX_NAMES || allAsked.length > MAX_NAMES, departAt: future, arriveAt: arriveMs, avoidTolls: !!req.avoidTolls, avoidHighways: !!req.avoidHighways,
      startFuel: req.startFuel ?? 'full', vehicleId: vehicle?.id ?? null, leaveNow, chosen: usualStops(dest.name),
      from: origin.live ? { lat: origin.lat, lon: origin.lon } : null,   // a refresh starts from the same place the plan did
    };
    const id = `t${crypto.randomBytes(4).toString('hex')}`;
    const spec = specOf(request, { id, rev: 1, createdAt: t, origin, vehicle, cfg, sample: !leaveNow });
    const built = await legs.build(spec);
    const plan = built.plan;
    if (request.extraIgnored) plan.missing.push(EXTRA_PHRASE);
    request.asked = built.reuse.asked;
    if (returnMs !== null) plan.returnLeg = await returnLeg(plan, request, returnMs, { origin, vehicle, cfg });
    plan._req = request;
    store.plans.set(plan);
    store.history.add({
      at: t, dest: dest.name, km: plan.summary.km, travelMin: plan.summary.travelMin,
      stops: plan.stops.map(s => ({ name: s.name, lat: s.lat, lon: s.lon, kinds: s.kinds, asked: /^you asked/.test(s.reason) })),
    });
    reuse = built.reuse;
    lastRefreshAt = plan.checkedAt;
    emitTrip('plan', plan);
    return publicPlan(plan);
  }

  function specOf(request, { id, rev, createdAt, origin, vehicle, cfg, sample = false, advice = null }) {
    return {
      origin, dest: request.dest, waypoints: request.via, departAt: request.departAt, arriveAt: request.arriveAt,
      avoidTolls: request.avoidTolls, avoidHighways: request.avoidHighways, startFuel: request.startFuel, vehicle, config: cfg, home: request.from || homePoint(),   // a live start is kept from Google and Foursquare like home
      sample, advice, askedNames: request.askedNames, asked: request.asked, chosen: request.chosen, id, rev, createdAt,
    };
  }

  // The way back, planned like the way there but smaller: no route drawing, weather marks or alternatives.
  async function returnLeg(out, request, returnMs, { origin, vehicle, cfg }) {
    if (returnMs <= out.arrive.at) { out.missing.push('return trip (that time is before you arrive)'); return null; }
    try {
      const back = await legs.build({
        origin: request.dest, dest: origin.exact ? { ...origin, address: null } : origin, waypoints: [...request.via].reverse(),
        departAt: returnMs > clock() + 2 * MIN ? returnMs : null, arriveAt: null, avoidTolls: request.avoidTolls, avoidHighways: request.avoidHighways,
        alternatives: 0, startFuel: 'full', vehicle, config: cfg, home: homePoint(), sample: false, askedNames: [], asked: [], chosen: [],
        id: out.id, rev: out.rev, createdAt: out.createdAt,
      });
      const plan = { ...back.plan };
      delete plan.returnLeg;
      return { ...plan, alternatives: [], weather: [], route: { points: [], traffic: [], tolls: [] } };
    } catch (err) {
      log('trips return leg failed:', codeOf(err));
      out.missing.push('return trip (could not be planned)');
      return null;
    }
  }

  const stored = () => store.plans.current();
  const current = () => publicPlan(stored());

  // Re-routes the current plan. Over the daily limit the plan is kept as it was and marked stale, never changed to a guess.
  async function refresh() {
    const prev = stored();
    if (!prev || !prev._req) throw fail('NO_PLAN', 'There is no trip to check');
    lastRefreshAt = clock();
    const cfg = getConfig();
    let built;
    try {
      built = await legs.build(specOf(prev._req, { id: prev.id, rev: prev.rev + 1, createdAt: prev.createdAt, origin: startOf(cfg, prev._req.from), vehicle: vehicleFor(prev._req.vehicleId), cfg, advice: prev.depart?.advice ?? null }), reuse || {});
    } catch (err) {
      if (err?.code !== 'QUOTA') throw err;
      if (prev.stale && prev.missing.includes(STALE_PHRASE)) return { plan: publicPlan(prev), changes: [] };
      const plan = { ...prev, rev: prev.rev + 1, stale: true, missing: [...prev.missing, STALE_PHRASE] };
      if (stored()?.id === prev.id) { store.plans.set(plan); emitTrip('update', plan); }
      return { plan: publicPlan(plan), changes: [] };
    }
    if (prev._req.extraIgnored) built.plan.missing.push(EXTRA_PHRASE);
    const plan = { ...built.plan, _req: prev._req, ...(prev.returnLeg ? { returnLeg: prev.returnLeg } : {}) };
    if (stored()?.id !== prev.id) return { plan: publicPlan(plan), changes: [] };   // replaced or cancelled while the answer was on its way
    // A leave-now plan leaves when it is checked, so time passing is not a change: compare how long the drive takes, not the clock.
    const before = publicPlan(prev);
    if (prev._req.leaveNow) before.arrive = { ...before.arrive, at: before.arrive.at + (plan.depart.at - prev.depart.at) };
    const changes = diffPlans(before, publicPlan(plan), { clock24: (cfg.location?.units ?? 'F') !== 'F' });
    store.plans.set(plan);
    reuse = built.reuse;
    emitTrip('update', plan);
    return { plan: publicPlan(plan), changes };
  }

  function cancel() {
    const plan = stored();
    if (!plan) return false;
    store.plans.clear();
    reuse = null;
    emitTrip('clear', plan);
    return true;
  }

  function show(kind) {
    if (kind !== 'frame' && kind !== 'fly') throw new RangeError("show kind must be 'frame' or 'fly'");
    const plan = stored();
    if (!plan) throw fail('NO_PLAN', 'There is no trip to show');
    emitTrip(kind === 'fly' ? 'fly' : 'show', plan);
  }

  // ---- commute
  const intervalFor = untilStart => COMMUTE_EVERY.find(([within]) => untilStart <= within)[1];

  async function routeTo(origin, dest) {
    const { routes } = await tomtom.route([origin, dest], { alternatives: 0 });
    return routes[0];
  }

  // One refresh at a time: a call made while another runs waits for it (and runs its own only if it wants the saved places and that one did not).
  async function refreshCommute({ places: withPlaces = true } = {}) {
    while (commuteRun) {
      const run = commuteRun;
      await run.done;
      if (run.places || !withPlaces) return commute();
    }
    const run = { places: withPlaces };
    run.done = runCommute(withPlaces).catch(err => log('trips commute failed:', codeOf(err)));
    commuteRun = run;
    try { await run.done; } finally { if (commuteRun === run) commuteRun = null; }
    return commute();
  }

  async function runCommute(withPlaces) {
    const t = clock(), cfg = getConfig();
    commuteAt = t;
    let origin;
    try { origin = originOf(cfg); } catch { return; }
    const prev = commuteState;
    const buffer = cfg.trips?.leaveBufferMin ?? 5;
    let raw = null;
    try { raw = await readCalendar(); } catch { raw = null; }
    // A calendar that could not be read says nothing: the next event is still coming, so it is kept (an empty calendar is different).
    if (!Array.isArray(raw) && prev.next && prev.next.start > t) return;
    const events = upcomingPlaceEvents(raw, t, COMMUTE_HORIZON_MS);
    let next = null, title = null;
    if (tomtom) {
      for (const ev of events.slice(0, 3)) {   // the first event whose place can be found and driven to
        try {
          const r = await routeTo(origin, await resolve(ev.where, origin));
          next = { start: ev.start, where: ev.where, travelMin: r.travelMin, delayMin: r.delayMin, leaveAt: ev.start - r.travelMin * MIN - buffer * MIN };
          title = ev.title;
          break;
        } catch (err) {
          log('trips commute lookup failed:', codeOf(err));
          if (prev.next && prev.next.start === ev.start && prev.next.where === ev.where) { next = prev.next; title = nextTitle; break; }
        }
      }
    }
    let placeList = prev.places;
    if (withPlaces && tomtom && TOMTOM_DAILY - store.quota.used('tomtom') >= QUOTA_FLOOR) {
      placeList = await placeTimes(origin, prev.places);
      placesAt = t;
    }
    nextTitle = title;
    approxFrom = origin.exact ? null : /^your area$/i.test(origin.name) ? 'the middle of your area' : `central ${String(origin.name).split(',')[0].trim()}`;
    commuteState = { rev: prev.rev + 1, checkedAt: t, homeExact: origin.exact, next, places: placeList };
    emit('commute', { rev: commuteState.rev });
  }

  async function placeTimes(origin, before) {
    const saved = store.places.list().filter(p => norm(p.name) !== 'home' && Number.isFinite(p.lat)).slice(0, MAX_PLACES);
    const out = await Promise.all(saved.map(async p => {
      try {
        const r = await routeTo(origin, p);
        return { name: p.name, travelMin: r.travelMin, delayMin: r.delayMin };
      } catch (err) { log('trips commute lookup failed:', codeOf(err)); return before.find(b => b.name === p.name) || null; }
    }));
    return out.filter(Boolean);
  }

  const commute = () => structuredClone(commuteState);

  // ---- the watch: called once a minute. Re-plans and re-checks the commute when they are due and returns the announcements, once each.
  function offer(items, key, text) {
    if (announced.has(key) || suppressed.some(p => key.startsWith(p))) return;
    announced.add(key);
    if (announced.size > MAX_MEMORY) announced.delete(announced.values().next().value);
    items.push({ key, text });
  }

  async function watchPlan(t, items, replan) {
    const plan = stored();
    if (!plan) return;
    const leaveNow = !!plan._req?.leaveNow;
    if (t >= (leaveNow ? plan.createdAt + KEEP_LEAVE_NOW_MS : plan.depart.at)) { cancel(); return; }   // the departure has passed
    if (!plan._req || !replan) return;   // not made by this service (nothing to re-plan from), or nobody listens for changes
    const until = leaveNow ? 0 : plan.depart.at - t;
    if (until > WATCH_MS) return;
    if (t - (lastRefreshAt ?? plan.checkedAt ?? 0) < (until <= HOUR ? PLAN_LAST_HOUR_EVERY_MS : PLAN_EVERY_MS)) return;
    const { plan: next, changes } = await refresh();
    for (const c of changes) offer(items, `trip:${next.id}:${c.kind}:${next.rev}`, `Trip to ${next.dest.name}: ${c.text}`);
  }

  async function watchCommute(t) {
    const n = commuteState.next;
    const due = !commuteAt || (n ? n.start <= t || t - commuteAt >= intervalFor(n.start - t) : t - commuteAt >= COMMUTE_IDLE_EVERY_MS);
    if (due) await refreshCommute({ places: t - placesAt >= PLACES_EVERY_MS });
  }

  function leaveItems(t, items) {
    const n = commuteState.next;
    if (!n) return;
    const what = nextTitle || 'your event', drive = `${spoken(n.travelMin)} to get there with traffic${approxFrom ? `, from ${approxFrom} — set your home address for exact times` : ''}`;
    if (t >= n.leaveAt - SOON_MS && t < n.leaveAt) offer(items, `leave:${n.start}:soon`, `Time to leave for ${what} in ${spoken((n.leaveAt - t) / MIN)} — ${drive}.`);
    if (t >= n.leaveAt && t < n.start) offer(items, `leave:${n.start}:now`, `Time to leave for ${what} now — ${drive}.`);
  }

  // plan: false skips re-planning the trip, commute: false skips the calendar and drive-time checks and the leave-by items; for a feature that is switched off
  // (no TomTom call is spent on it). Clearing a plan whose departure has passed always runs.
  async function tick(at = now(), { plan = true, commute: watchTheCommute = true } = {}) {
    if (busy) return [];
    busy = true;
    clockOverride = at;
    const items = [];
    try {
      for (const step of [() => watchPlan(at, items, plan), () => (watchTheCommute ? watchCommute(at) : null)]) {
        try { await step(); } catch (err) { log('trips watch failed:', codeOf(err), err?.status ?? ''); }
      }
      if (watchTheCommute) leaveItems(at, items);
    } catch (err) { log('trips watch failed:', codeOf(err)); }
    finally { busy = false; clockOverride = null; }
    return items;
  }

  // The user has dealt with it: no more announcements whose key starts with this.
  const ack = prefix => { if (typeof prefix === 'string' && prefix) remember(suppressed, prefix); };

  // ---- map tiles (the bridge caches them on disk)
  async function tile(layer, z, x, y) {
    if (layer !== 'road' && layer !== 'flow') throw new RangeError('unknown tile layer');
    if (![z, x, y].every(Number.isInteger) || z < TILE_Z[0] || z > TILE_Z[1] || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw new RangeError('tile out of range');
    if (!tomtom) throw fail('KEY', 'TomTom key missing or refused');
    return tomtom.tile(layer, z, x, y);
  }

  return { planTrip, refresh, current, cancel, show, saveHome, savePlace, commute, refreshCommute, tick, ack, tile };
}

module.exports = { createTripService, STALE_PHRASE };
