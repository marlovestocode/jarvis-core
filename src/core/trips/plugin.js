'use strict';
// Trips and commute as a plugin: the store (trips.json), the providers (TomTom, optional Google Places and EIA), the service, its tools' group,
// the wallpaper's routes, a one-minute watch and the queue the two monitors (leaveBy, tripWatch) read from. Keys come from the environment only
// (TOMTOM_API_KEY, GOOGLE_PLACES_API_KEY, FOURSQUARE_API_KEY, EIA_API_KEY) and never go into a log, a route or the health snapshot (booleans only). Setup: docs/trips.md.
const path = require('node:path');

const TOOLS = ['vehicle_set', 'vehicle_show', 'place_save', 'place_list', 'place_forget', 'trip_plan', 'trip_history', 'trip_status', 'trip_show', 'trip_cancel', 'commute_time'];
const TICK_MS = 60000;
const PRUNE_EVERY_MS = 24 * 3600 * 1000;   // old map tiles are swept at start and then once a day (JARVIS can run for weeks)
const QUEUE_MAX = 20, QUEUE_TTL_MS = 10 * 60000;   // an announcement nobody took in 10 minutes is stale

// What the watch says, waiting for a monitor to take it: one item at a time, the oldest first, only keys that start with the prefix.
function createQueue({ now = Date.now } = {}) {
  let items = [];
  const live = () => { const t = now(); items = items.filter(i => t - i.at < QUEUE_TTL_MS); };
  return {
    push(list) {
      const t = now();
      for (const i of Array.isArray(list) ? list : []) if (i?.key && !items.some(x => x.key === i.key)) items.push({ key: String(i.key), text: String(i.text ?? ''), at: t });
      if (items.length > QUEUE_MAX) items.splice(0, items.length - QUEUE_MAX);
    },
    take(prefix) {
      live();
      const i = items.findIndex(x => x.key.startsWith(prefix));
      if (i < 0) return null;
      const [{ key, text }] = items.splice(i, 1);
      return { key, text };
    },
    size: () => items.length,
  };
}

const tripsPlugin = Object.freeze({
  id: 'trips',
  tools: TOOLS,
  groups: ['trips'],
  remotePolicy: ['trip_plan', 'trip_cancel', 'trip_status', 'trip_show', 'trip_history', 'commute_time', 'place_list', 'vehicle_set', 'vehicle_show'],   // mirrors REMOTE_TOOLS (owner OK 2026-12-05; the car from the paired phone only, 2026-12-06); place_save, place_forget stay PC-only
  events: ['trip', 'commute'],

  create(ctx) {
    const env = process.env;
    const { createTripStore } = require('./store');
    const { createTripService } = require('./service');
    const { createCalendarReader } = require('./calendar');
    const { createTomTom } = require('./providers/tomtom');
    const { createPlaces } = require('./providers/places');
    const { createEia } = require('./providers/eia');
    const { createVehicleLookup } = require('./providers/vehicle');
    const { createTileCache } = require('./tiles');

    const store = createTripStore({ file: path.join(ctx.dataDir, 'trips.json'), log: ctx.log });
    const tomtom = env.TOMTOM_API_KEY ? createTomTom({ fetcher: ctx.fetcher, key: env.TOMTOM_API_KEY, quota: store.quota }) : null;
    const { createFoursquare, eitherPlaces } = require('./providers/foursquare');
    const google = createPlaces({ fetcher: ctx.fetcher, key: env.GOOGLE_PLACES_API_KEY, quota: store.quota });   // null without a key
    const foursquare = createFoursquare({ fetcher: ctx.fetcher, key: env.FOURSQUARE_API_KEY, quota: store.quota });   // null without a key
    const places = eitherPlaces(google, foursquare);   // Google first; Foursquare when Google is missing, refused or out of quota
    const eia = createEia({ fetcher: ctx.fetcher, key: env.EIA_API_KEY });                                        // null without a key
    const vehicleLookup = createVehicleLookup({ fetcher: ctx.fetcher, web: ctx.web });
    const service = createTripService({ store, tomtom, places, eia, vehicleLookup, fetcher: ctx.fetcher, getConfig: ctx.getConfig, readCalendar: createCalendarReader(), bus: ctx.bus, log: ctx.log });
    const tiles = createTileCache({ dir: path.join(ctx.dataDir, 'tiles'), fetchTile: (...a) => service.tile(...a), log: ctx.log });
    // a resident's own trips (src/core/people): her own trips.json on the same providers (one key, one quota), with no calendar (the PC's
    // calendar is the owner's, so no commute) and no bus (her plan never shows on the owner's wallpaper)
    const forPerson = file => {
      const own = createTripStore({ file, log: ctx.log });
      const svc = createTripService({ store: own, tomtom, places, eia, vehicleLookup, fetcher: ctx.fetcher, getConfig: ctx.getConfig, readCalendar: async () => [], log: ctx.log });
      return { service: svc, store: own, vehicleLookup, hasKey: () => !!tomtom, getConfig: ctx.getConfig };
    };
    ctx.trips = { service, store, vehicleLookup, tiles, queue: createQueue(), hasKey: () => !!tomtom, keys: { tomtom: !!tomtom, google: !!google, foursquare: !!foursquare, eia: !!eia }, getConfig: ctx.getConfig, forPerson };
  },

  // the dependency the `trips` skill group takes
  catalog: ctx => (ctx.trips ? { trips: ctx.trips } : {}),

  // the wallpaper's trip view: the plan, the commute and map tiles (core/bridge.js); a commute not worked out yet is {}
  routes: {
    bridge: 'trips',
    build: ctx => (ctx.trips ? {
      plan: () => ctx.trips.service.current(),
      commute: () => { const c = ctx.trips.service.commute(); return c.checkedAt ? c : null; },
      tile: (layer, z, x, y) => ctx.trips.tiles.get(layer, z, x, y),
    } : null),
  },

  // which keys are set, never what they are
  health: ctx => (ctx.trips ? { ...ctx.trips.keys } : null),

  // the watch: once a minute the service re-plans the trip and the commute when due and returns what is worth saying. No TomTom key, nothing to watch.
  start(ctx) {
    const t = ctx.trips;
    if (!t || !t.hasKey()) return;
    setImmediate(() => t.tiles.prune());   // a walk of the tile folder is not part of boot
    let prunedAt = Date.now();
    let running = false;
    ctx.tripsTimer = setInterval(async () => {
      if (running) return;
      running = true;
      try {
        if (Date.now() - prunedAt >= PRUNE_EVERY_MS) { prunedAt = Date.now(); t.tiles.prune(); }
        // a monitor that is switched off hears nothing, so what it would announce is not worked out (no TomTom call spent on it)
        const on = ctx.getConfig?.()?.proactive?.monitors || {};
        t.queue.push(await t.service.tick(Date.now(), { plan: !!on.tripWatch?.enabled, commute: !!on.leaveBy?.enabled }));
      } catch (err) { ctx.log('trips watch failed:', err?.code || err?.name || 'error'); } finally { running = false; }
    }, TICK_MS);
    ctx.tripsTimer.unref?.();
  },

  stop(ctx) {
    if (ctx.tripsTimer) { clearInterval(ctx.tripsTimer); ctx.tripsTimer = null; }
  },
});

module.exports = { tripsPlugin, createQueue };
