'use strict';
// Trips and commute for the model: the car, saved places, drive plans with stops and fuel, and "when do I leave". The numbers come from
// the trip service (providers -> planner); these tools only ask and say. Nothing here invents a figure: a missing input is named.
// Privacy: a saved home address is read back once, when it is saved, and never listed again. The tool results carry no key.
const { planText, planFacts } = require('../trips/planner/text');
const { fmtTime, fmtDur, fmtDist } = require('../trips/planner/format');
const { norm } = require('../trips/shared');

const obj = (properties, required) => ({ type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false });
const str = description => ({ type: 'string', description });
const strings = description => ({ type: 'array', items: { type: 'string' }, description });

const KEY_HELP = 'Trips need a TomTom key, and none is set. Get a free one at developer.tomtom.com, set it as the Windows user environment variable TOMTOM_API_KEY, and restart JARVIS. The steps are in docs/trips.md.';
const TIME_HELP = 'Give the time as a local date and time like 2026-12-02T14:30 (year-month-day, T, 24-hour time).';
// 2026-12-02T14:30 (local), with seconds and an offset or Z when the zone is known. A bare date is refused: JavaScript would read it as UTC midnight.
const ISO_LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

const MESSAGES = {
  KEY: KEY_HELP,
  QUOTA: "TomTom's daily limit for this key is used up, so I cannot plan more drives until tomorrow.",
  RATE: 'TomTom is busy right now (too many requests a second). Try again in a moment.',
  NO_ROUTE: 'TomTom found no driving route to there (an ocean or closed border in the way?). Trips are drives only; flights are not planned.',
  NOT_FOUND: 'I could not find that place.',
  NO_VEHICLE: 'I do not know that car. Say vehicle_show to see the cars I have, or set one up with vehicle_set.',
  NO_PLAN: 'There is no trip planned right now.',
  NO_ORIGIN: 'I have nowhere to start from. Save your home with place_save (name "home"), or set your location in Settings.',
};
// What the user is told for an error from a provider or the service: a fixed phrase for a known code, never the error's own text for an unknown one.
function say(err) {
  if (MESSAGES[err?.code]) return new Error(MESSAGES[err.code]);
  if (['BAD_TIME', 'INVALID'].includes(err?.code) && err.message) return new Error(err.message);
  return new Error(`The trip service failed (${String(err?.code || err?.name || 'error').slice(0, 30)}). Try again in a moment.`);
}

// The runner's default is 10 s. A plan chains a route, candidate searches, weather along the way, up to eight NWS calls and a fuel price (twice with a return leg),
// so it gets longer. trip_plan and trip_cancel are idempotent (planning or cancelling again lands in the same state): a timeout then does not make the ledger
// refuse the retry for a day, and plan X, cancel, plan X is not answered "Already done" while nothing is planned.
const PLAN_MS = 45000, SLOW_MS = 30000;

const list = v => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(s => String(s ?? '').trim()).filter(Boolean);

function createTripTools({ service, store, vehicleLookup = null, getConfig = () => ({}), hasKey = () => false, now = Date.now }) {
  const opts = () => ({ miles: (getConfig()?.location?.units ?? 'F') === 'F', clock24: false });   // no 24-hour setting exists yet
  const needKey = () => { if (!hasKey()) throw new Error(KEY_HELP); };
  const guarded = async fn => { try { return await fn(); } catch (err) { throw err instanceof Error && !err.code ? err : say(err); } };

  // a local date-time the model wrote, as epoch ms; null when none was given
  function when(v, name) {
    if (v === undefined || v === null || v === '') return null;
    const s = String(v).trim();
    const ms = ISO_LOCAL.test(s) ? Date.parse(s) : NaN;
    if (!Number.isFinite(ms)) throw new Error(`I could not read ${name} "${s.slice(0, 40)}". ${TIME_HELP}`);
    return ms;
  }
  function startFuel(v) {
    if (v === undefined || v === null || v === '' || v === 'full') return 'full';
    let n = Number(v);
    if (n > 1 && n <= 100) n /= 100;   // "40" means 40 percent
    if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error('fuelLevel is how full the tank is when you leave: a fraction from 0 to 1 (0.5 is half), or leave it out for a full tank.');
    return n;
  }
  function vehicleId(name) {
    const want = norm(name);
    if (!want) return undefined;
    const all = store.vehicles.list();
    const hits = all.filter(v => norm(v.label).includes(want) || norm(v.trim).includes(want));
    if (hits.length === 1) return hits[0].id;
    throw new Error(hits.length ? `Which car: ${hits.map(v => v.label).join('; ')}?` : `I do not have a car called "${name}". Cars: ${all.map(v => v.label).join('; ') || 'none saved'}.`);
  }

  // ---- the car
  const vehicleSet = {
    name: 'vehicle_set', risk: 'safe', effect: 'write', idempotent: true, needsClean: true, timeoutMs: SLOW_MS, journalRedact: ['vin'],   // a VIN names one car: not kept in the action journal
    examples: ['my car is a 2019 Honda Accord', 'set my vehicle to a 2021 Toyota Camry', 'my tank holds 14 gallons', 'use this VIN for my car'],
    hint: "vehicle_set / vehicle_show: the user's car, for fuel use and fuel stops. Give year, make and model (or a VIN). If more than one version exists it asks which; pass the answer as trim. Say where the tank size came from.",
    description: "Set the user's car so trips can work out fuel use and fuel stops. Looks up the trims and MPG from the EPA (fueleconomy.gov), and the tank size when two web pages agree on it. Saves it as the default car. With only tankGal it sets the tank size of the current car.",
    params: obj({
      year: { type: 'number', description: 'model year, e.g. 2019' },
      make: str('make, e.g. Honda'),
      model: str('model, e.g. Accord'),
      vin: str('17-character VIN instead of year, make and model; it is decoded and never stored'),
      trim: str('which version, as the EPA words it (e.g. "2.5 L"), when there is more than one; use the answer to the question this tool asked'),
      tankGal: { type: 'number', description: 'fuel tank size in US gallons, when the user says it (5 to 60)' },
    }),
    async run({ year, make, model, vin, trim, tankGal } = {}) {
      return guarded(async () => {
        let tank = null;
        if (tankGal !== undefined && tankGal !== null && tankGal !== '') {
          tank = Number(tankGal);
          if (!Number.isFinite(tank) || tank < 5 || tank > 60) throw new Error('A fuel tank holds between 5 and 60 gallons. What size is it?');
        }
        const naming = vin || year || make || model;
        if (!naming) {
          // only a tank size: it belongs to the car already saved
          const cur = store.vehicles.current();
          if (tank === null) throw new Error('Which car? Give the year, make and model, or a VIN.');
          if (!cur) throw new Error('I have no car saved yet. Give the year, make and model first.');
          store.vehicles.put({ ...cur, tankGal: tank, tankSource: 'you told me' });
          return `Set the tank of your ${cur.label} to ${tank} gallons (you told me).`;
        }
        if (!vehicleLookup) throw new Error('Car lookups are not available right now.');
        let y = year, mk = make, md = model, tr = trim;
        if (vin) {
          const d = await vehicleLookup.decodeVin(vin);
          ({ year: y, make: mk, model: md } = d);
          tr = trim || d.trim;
        }
        if (!y || !String(mk || '').trim() || !String(md || '').trim()) throw new Error('I need the year, make and model (or a VIN).');
        const trims = await vehicleLookup.models({ year: y, make: mk, model: md });
        if (!trims.length) throw new Error(`The EPA lists no ${y} ${mk} ${md} with fuel economy figures. Check the spelling, or tell me the year, make and model again.`);
        let pick = trims;
        if (tr) { const hit = trims.filter(t => norm(t.label).includes(norm(tr))); if (hit.length) pick = hit; }
        if (pick.length > 1) {
          return `The EPA lists ${trims.length} versions of the ${y} ${mk} ${md}. Which one is yours (say it as written)? ${trims.map(t => t.label).join('; ')}.`;
        }
        const t = pick[0];
        const label = `${y} ${mk} ${md}`.replace(/\s+/g, ' ').trim();
        const old = store.vehicles.list().find(v => norm(v.label) === norm(label));
        let tankSource = null;
        if (tank !== null) tankSource = 'you told me';
        else if (old?.tankGal) { tank = old.tankGal; tankSource = old.tankSource ?? null; }
        else {
          const found = await vehicleLookup.tankSize(label);
          if (found) { tank = found.gallons; try { tankSource = `two web pages agree (${new URL(found.sourceUrl).hostname.replace(/^www\./, '')})`; } catch { tankSource = 'two web pages agree'; } }
        }
        store.vehicles.put({ ...(old ? { id: old.id } : {}), label, year: Number(y), make: String(mk).trim(), model: String(md).trim(), trim: t.label, epaId: t.epaId, cityMpg: t.cityMpg, hwyMpg: t.hwyMpg, combMpg: t.combMpg, fuelGrade: t.fuelGrade, tankGal: tank, tankSource, isDefault: true });
        const saved = store.vehicles.current();
        if (!saved || saved.label !== label) throw new Error('The car did not end up saved.');
        const mpg = [['city', t.cityMpg], ['highway', t.hwyMpg], ['combined', t.combMpg]].filter(([, v]) => v !== null).map(([k, v]) => `${v} ${k}`).join(', ');
        return `Saved your ${label} (${t.label}) as your default car. EPA fuel economy: ${mpg} mpg, ${t.fuelGrade} fuel. `
          + (tank !== null ? `Tank: ${tank} gallons (${tankSource || 'source not recorded'}).` : 'Tank size not confirmed: I could not find two sources that agree. Ask the user for the size in gallons and call vehicle_set with tankGal; until then fuel stops are not planned.');
      });
    },
  };

  const vehicleShow = {
    name: 'vehicle_show', risk: 'safe', effect: 'read',
    hint: 'vehicle_show: see vehicle_set.',
    description: "Show the cars JARVIS has saved, which one is the default, their MPG and tank size and where the tank size came from.",
    params: obj({}),
    async run() {
      const all = store.vehicles.list();
      if (!all.length) return 'I have no car saved. Tell me the year, make and model and I will set it up.';
      return all.map(v => {
        const mpg = [['city', v.cityMpg], ['highway', v.hwyMpg], ['combined', v.combMpg]].filter(([, n]) => Number.isFinite(n)).map(([k, n]) => `${n} ${k}`).join(', ');
        return `${v.label}${v.isDefault ? ' (default)' : ''}${v.trim ? `, ${v.trim}` : ''}: ${mpg || 'no MPG figures'} mpg; `
          + (Number.isFinite(v.tankGal) ? `tank ${v.tankGal} gal (${v.tankSource || 'source not recorded'})` : 'tank size not confirmed');
      }).join('\n');
    },
  };

  // ---- saved places
  const placeSave = {
    name: 'place_save', risk: 'safe', effect: 'write', idempotent: true, timeoutMs: SLOW_MS,
    // What decides where every later trip starts, so a turn that read outside text (trip results carry provider text) cannot run it. The address
    // is kept out of the action journal (journalRedact), and summaryExclude keeps the assistant's read-back out of the chat summary. Not `untrusted`: the
    // result is the user's own data, and an untrusted result would not count as done, so the reply "I saved your home" would be rewritten as "I haven't done that".
    needsClean: true, summaryExclude: true, journalRedact: ['address'],
    examples: ['my home address is 12 Oak Street, Abilene', 'save the office as 500 Main Street', 'remember the gym at 9 Elm Road'],
    hint: 'place_save / place_list / place_forget: named places for trips. The name "home" is the home address. Say the address it matched, so the user can correct it.',
    description: 'Save a named place (home, work, gym...) from an address. The name "home" sets the home address trips start from. Reads back the address it matched.',
    params: obj({ name: str('what to call it, e.g. "home" or "work"'), address: str('street address or place, as the user said it') }, ['name', 'address']),
    async run({ name, address } = {}) {
      const nm = String(name ?? '').trim();
      if (!nm) throw new Error('What should I call this place?');
      if (!String(address ?? '').trim()) throw new Error('What is the address?');
      needKey();   // finding the place is a TomTom lookup
      return guarded(async () => {
        await service.savePlace(nm, String(address));
        const saved = store.places.get(nm);
        if (!saved?.address) throw new Error('The place did not end up saved.');
        return norm(nm) === 'home' ? `Saved your home. I matched it to: ${saved.address}. Say so if that is not right.` : `Saved ${saved.name}. I matched it to: ${saved.address}.`;
      });
    },
  };

  const placeList = {
    name: 'place_list', risk: 'safe', effect: 'read',
    hint: 'place_list: see place_save.',
    description: 'List the saved places by name. The home address itself is not read out.',
    params: obj({}),
    async run() {
      const all = store.places.list();
      if (!all.length) return 'No places are saved yet.';
      return `Saved places: ${all.map(p => (norm(p.name) === 'home' ? 'home (saved)' : `${p.name} (${p.address})`)).join('; ')}.`;
    },
  };

  const placeForget = {
    name: 'place_forget', risk: 'safe', effect: 'write', idempotent: true, needsClean: true,
    hint: 'place_forget: see place_save.',
    description: 'Forget a saved place by name ("home" removes the home address).',
    params: obj({ name: str('the saved place to forget') }, ['name']),
    async run({ name } = {}) {
      const nm = String(name ?? '').trim();
      if (!nm) throw new Error('Which place?');
      if (!store.places.remove(nm)) throw new Error(`I have no place called "${nm}". Saved: ${store.places.list().map(p => p.name).join(', ') || 'none'}.`);
      if (store.places.get(nm)) throw new Error('The place is still saved.');
      return `Forgot ${nm}.`;
    },
  };

  // ---- trips
  const tripPlan = {
    name: 'trip_plan', risk: 'safe', effect: 'write', idempotent: true, untrusted: true, timeoutMs: PLAN_MS, journalRedact: ['to', 'via', 'stopAt'],   // where the user goes is not kept in the action journal
    examples: ['how long to drive to Dallas', 'plan a trip to Austin leaving at 3', 'route to the airport avoiding tolls', 'where should I stop for gas on the way to Houston', 'I need to be in Lubbock by 9 am tomorrow'],
    hint: 'trip_plan / trip_status / trip_show / trip_cancel / trip_history: drive plans from home with live traffic, stops and fuel. Speak from the facts it returns, never add numbers. After a plan, answer in two or three short sentences: when to leave, arrival, drive time and the stops; the screen shows the written plan, so do not read it out, and name at most one "Not known" item. Times are local ISO date-times you work out from the Now line.',
    description: 'Plan a drive from home (or the current location) to a place with live traffic: drive time, when to leave or arrive, stops for gas, food and breaks, fuel use and cost, weather and road warnings. Returns the facts and the written plan. The plan is kept and kept fresh until departure.',
    params: obj({
      to: str('destination: a saved place name or an address'),
      via: strings('places to drive through on the way, in order (at most 3)'),
      stopAt: strings('stops the user wants, e.g. "Buc-ee\'s" or "a coffee shop" (at most 3)'),
      depart: str('when to leave, as a local ISO 8601 date-time like 2026-12-02T14:30; omit to leave now'),
      arriveBy: str('when to arrive by, as a local ISO 8601 date-time like 2026-12-02T09:00'),
      returnAt: str('when to drive back, as a local ISO 8601 date-time, to plan the return as well'),
      avoidTolls: { type: 'boolean', description: 'avoid toll roads' },
      avoidHighways: { type: 'boolean', description: 'avoid highways' },
      fuelLevel: { type: 'number', description: 'how full the tank is at departure, 0 to 1 (0.5 is half); omit for a full tank' },
      vehicle: str('which saved car, when the user has more than one; omit for the default'),
    }, ['to']),
    async run(a = {}, ctx = {}) {
      needKey();
      if (!String(a.to ?? '').trim()) throw new Error('Where to?');
      const req = {
        from: ctx.turn?.here || null,   // the paired phone's location when it sent one (registry/orchestrator: phone channel only)
        to: String(a.to).trim(), via: list(a.via), stopAt: list(a.stopAt),
        departAt: when(a.depart, 'the departure time'), arriveBy: when(a.arriveBy, 'the arrival time'), returnAt: when(a.returnAt, 'the return time'),
        avoidTolls: a.avoidTolls === true, avoidHighways: a.avoidHighways === true, startFuel: startFuel(a.fuelLevel), vehicleId: vehicleId(a.vehicle),
      };
      return guarded(async () => {
        const plan = await service.planTrip(req);
        const o = opts();
        const back = plan.returnLeg ? `\nReturn: leave ${fmtTime(plan.returnLeg.depart.at, { tz: plan.returnLeg.origin?.tz, clock24: o.clock24 })}, arrive about ${fmtTime(plan.returnLeg.arrive.at, { tz: plan.returnLeg.dest?.tz, clock24: o.clock24 })} (${fmtDur(plan.returnLeg.summary.travelMin)}, ${fmtDist(plan.returnLeg.summary.km, o.miles)}).` : '';
        return `${planFacts(plan, o).join('\n')}${back}\n\nWritten plan:\n${planText(plan, o)}`;
      });
    },
  };

  const tripHistory = {
    name: 'trip_history', risk: 'safe', effect: 'read',
    hint: 'trip_history: see trip_plan. It counts trips that were planned, not drives that were made.',
    description: 'How often trips to a place (or any place) were planned, and the last planned estimate. These are plans, never recorded drive times.',
    params: obj({ to: str('a destination to look up; omit for all places') }),
    async run({ to } = {}) {
      const year = new Date(now()).getFullYear();
      const all = store.history.list();
      const mine = all.filter(h => new Date(h.at).getFullYear() === year);
      const when = ms => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      if (String(to ?? '').trim()) {
        const hits = mine.filter(h => norm(h.dest) === norm(to) || norm(h.dest).includes(norm(to)));
        if (!hits.length) return `You have not planned a trip to ${String(to).trim()} this year.`;
        const last = hits[0];
        return `You planned ${last.dest} ${hits.length} time${hits.length === 1 ? '' : 's'} this year. The last one was on ${when(last.at)}, with a planned drive of about ${fmtDur(last.travelMin)} (an estimate made then, not a recorded drive).`;
      }
      if (!mine.length) return 'You have not planned any trips this year.';
      const counts = new Map();
      for (const h of mine) counts.set(h.dest, (counts.get(h.dest) || 0) + 1);
      return `Trips planned this year (${mine.length}): ${[...counts].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([d, n]) => `${d} ${n}`).join('; ')}. These are plans, not recorded drives.`;
    },
  };

  const tripStatus = {
    name: 'trip_status', risk: 'safe', effect: 'read', volatile: true, untrusted: true, timeoutMs: PLAN_MS,
    hint: 'trip_status: see trip_plan. Re-checks the planned trip with live traffic and says what changed.',
    description: 'Re-check the current planned trip with live traffic, then say what changed (arrival time, a faster route, new warnings) and the up to date facts.',
    params: obj({}),
    async run() {
      needKey();
      return guarded(async () => {
        const { plan, changes } = await service.refresh();
        service.ack(`trip:${plan.id}:`);   // the user has just been told
        const head = changes.length ? `What changed: ${changes.map(c => c.text).join('; ')}.` : 'Nothing important has changed.';
        return `${head}\n${planFacts(plan, opts()).join('\n')}`;
      });
    },
  };

  const tripShow = {
    name: 'trip_show', risk: 'safe', effect: 'read', volatile: true,
    examples: ['show me the route', 'fly me along the route'],
    hint: 'trip_show: see trip_plan. Shows the planned trip on the wallpaper map; fly:true flies along it.',
    description: 'Show the planned trip on the wallpaper map, or fly along the route with fly:true.',
    params: obj({ fly: { type: 'boolean', description: 'fly along the route instead of framing it' } }),
    async run({ fly } = {}) {
      return guarded(async () => {
        service.show(fly === true ? 'fly' : 'frame');
        return fly === true ? 'Asked the wallpaper to fly along the route.' : 'Asked the wallpaper to show the route.';
      });
    },
  };

  const tripCancel = {
    name: 'trip_cancel', risk: 'safe', effect: 'write', idempotent: true,
    hint: 'trip_cancel: see trip_plan. Drops the planned trip and its watch.',
    description: 'Cancel the planned trip: it is removed and no longer watched.',
    params: obj({}),
    async run() {
      const dest = service.current()?.dest?.name;
      if (!service.cancel()) throw new Error(MESSAGES.NO_PLAN);
      if (service.current()) throw new Error('The trip is still planned.');
      return `Cancelled the trip${dest ? ` to ${dest}` : ''}.`;
    },
  };

  const commuteTime = {
    name: 'commute_time', risk: 'safe', effect: 'read', volatile: true, untrusted: true, timeoutMs: SLOW_MS,
    examples: ['when do I need to leave', 'how long to get to work', 'how is traffic to the gym'],
    hint: 'commute_time: when to leave for the next calendar event that has a place, or the drive time to a saved place. Live traffic.',
    description: 'When to leave for the next calendar event that has a place (drive time now, leave-by time), or with place the current drive time from home to a saved place.',
    params: obj({ place: str('a saved place name such as "work"; omit for the next calendar event') }),
    async run({ place } = {}) {
      needKey();
      return guarded(async () => {
        const o = opts();
        const c = await service.refreshCommute({ places: true });
        const from = c.homeExact ? 'from home' : 'from your city-level location (no home address saved)';
        const nm = String(place ?? '').trim();
        if (nm) {
          const p = c.places.find(x => norm(x.name) === norm(nm));
          if (!p) throw new Error(`I have no saved place called "${nm}"${c.places.length ? ` (saved: ${c.places.map(x => x.name).join(', ')})` : ''}. Save it with place_save first.`);
          return `Driving to ${p.name} ${from}: about ${fmtDur(p.travelMin)} with traffic${p.delayMin >= 5 ? `, ${fmtDur(p.delayMin)} of it traffic delay` : ''}.`;
        }
        const n = c.next;
        if (!n) return `No calendar event with a place is coming up in the next 12 hours, so there is nothing to leave for.${c.places.length ? ` Drive times ${from}: ${c.places.map(p => `${p.name} ${fmtDur(p.travelMin)}`).join('; ')}.` : ''}`;
        service.ack(`leave:${n.start}:soon`);   // the user has just asked
        return `Next event with a place: ${n.where} at ${fmtTime(n.start, { clock24: o.clock24 })}. Driving ${from} takes about ${fmtDur(n.travelMin)} with traffic${n.delayMin >= 5 ? ` (${fmtDur(n.delayMin)} of it delay)` : ''}, so leave by ${fmtTime(n.leaveAt, { clock24: o.clock24 })} (${getConfig()?.trips?.leaveBufferMin ?? 5} minutes to spare).`;
      });
    },
  };

  return [vehicleSet, vehicleShow, placeSave, placeList, placeForget, tripPlan, tripHistory, tripStatus, tripShow, tripCancel, commuteTime];
}

module.exports = { createTripTools, KEY_HELP };
