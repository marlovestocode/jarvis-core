'use strict';
// A resident's own data (plan docs/superpowers/plans/2026-12-05-phone-resident.md, owner-approved 2026-12-05). Mom on her own paired phone
// gets her own lists (notes are a list), timers, alarms and reminders, trips and chat history, each in <data>/people/<person>/, through the same
// store code as the owner's. Nothing here reads or writes the owner's files; the owner's stores are not touched.
//   createPeople({ dataDir, notify, trips, log })
//     notify(text, kind, person)   where a person's timer goes when it fires: her phone's inbox only (no PC speech, no desktop pop-up)
//     trips()                      ctx.trips (the trips plugin) or null, read at first use: forPerson(file) builds her trip service on the shared providers
//   for(person) → { person, lists, scheduler, trips, sessions, tools: Map name → her copy of the tool } (made on first use, then kept)
//   start(persons)  arms the timers of each paired resident at boot, so a reminder rings even before she opens the app
//   stop()
const path = require('node:path');
const { createListStore } = require('../lists/store');
const { createTimerStore } = require('../timers/store');
const { createScheduler } = require('../timers/scheduler');
const { createSessionStore } = require('../session');
const { createListTools } = require('../tools/lists');
const { createTimerTools } = require('../tools/timers');
const { createTripTools } = require('../tools/trips');
const { timerText } = require('../proactive/engine');

const PERSON_RE = /^[a-z][a-z0-9-]{0,23}$/;

function createPeople({ dataDir, notify = () => false, trips = () => null, log = () => {} }) {
  if (!dataDir) throw new TypeError('people need the data folder');
  const made = new Map();

  function make(person) {
    const dir = path.join(dataDir, 'people', person);
    const lists = createListStore({ file: path.join(dir, 'lists.json'), log });
    // a fired timer goes to her phone only: the bus here is her own, so the proactive engine (the PC's voice) never hears it
    // one her phone already has rang there (timers/sync.js): no second notice in her inbox
    const timerBus = { emit: (_ev, t) => { if (t.phones?.length) return; try { notify(timerText(t), t.kind, person); } catch (err) { log(`people: ${person}'s timer notice failed: ${err.message}`); } } };
    const scheduler = createScheduler({ store: createTimerStore({ file: path.join(dir, 'timers.json'), log }), bus: timerBus, log });
    const plugin = trips();
    const own = plugin?.forPerson ? plugin.forPerson(path.join(dir, 'trips.json')) : null;
    const tools = new Map();
    for (const t of createListTools({ lists, confirm: null })) tools.set(t.name, t);
    for (const t of createTimerTools({ scheduler })) tools.set(t.name, t);
    if (own) for (const t of createTripTools(own)) tools.set(t.name, t);
    const sessions = createSessionStore(dir);
    return { person, lists, scheduler, trips: own, sessions, tools, started: false };
  }

  function get(person) {
    const p = String(person || '');
    if (!PERSON_RE.test(p) || p === 'owner') throw new Error('not a resident');
    if (!made.has(p)) made.set(p, make(p));
    const m = made.get(p);
    if (!m.started) { m.started = true; m.scheduler.start(); }
    return m;
  }

  return {
    for: get,
    start: persons => { for (const p of persons || []) { try { get(p); } catch (err) { log(`people: ${p} not started (${err.message})`); } } },
    stop: () => { for (const m of made.values()) m.scheduler.stop(); },
  };
}

module.exports = { createPeople, PERSON_RE };
