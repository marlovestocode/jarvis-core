// Core's read path to the wallpaper's local bridges (spec: jarvis-desktop docs/jarvis-core-globe-link-routes.md §1).
// It is NOT the public fetcher: that one refuses 127.0.0.1 by design (policy.js, public-fetch.js) and stays as it is.
// This client has no URL input. A bridge name picks a fixed port, a fixed table picks the path and its query parameters.
//   createLocalBridges({ fetch, now, enabled }) → { get(name, path, query?), health(name) }
//   get(...)    → { ok: true, body }  |  { ok: false, reason }  |  { ok: false, status, reason: 'HTTP <status>' }
//   health(name) → { ok: true, body } |  { ok: false, reason }
// ok means HTTP 200 and a strict-JSON body. It never throws. A non-200 answer is reduced to its status number: a bridge's
// error text can carry an upstream failure, so it is never passed on. enabled() is core's master switch (online.enabled).
// With it off, every call returns 'online lookups are off' and nothing is requested. No cache, no disk, no bus event.
const HOST = '127.0.0.1';
const TIMEOUT_MS = 2000;
const TIMEOUT_ROUTE_MS = 9000;   // plan 23: a first route takes an upstream round trip (the bridge's own limit is 6 s); every other route is a local read
const HEALTH_RECHECK_MS = 60 * 1000;
const CAP_DEFAULT = 512 * 1024;
const CAP_ROUTE = 64 * 1024;   // plan 23: a route answer: 200 points
const CAP_SNAPSHOT = 2 * 1024 * 1024;   // /flights /ships /lightning /x/sst /transit (spec §1.3: /ships alone is 1.1 MB; a big city's /transit is up to 1.5 MB)

const HEX6 = /^[0-9a-f]{6}$/i;
const CALLSIGN = /^[A-Z0-9]{3,8}$/i;
const MMSI = /^\d{9}$/;
const MILLIS = /^\d{1,15}$/;
// /world/radio (radio spec, "The bridge endpoints"): seven optional keys. `id` is NOT here on purpose: it is the only key that makes the bridge answer a stream address.
const RADIO_GENRES = ['pop', 'rock', 'news', 'oldies', 'electronic', 'jazz', 'talk', 'chill', 'latin', 'country', 'religious', 'hiphop', 'soul', 'classical', 'metal', 'sports', 'folk', 'world', 'blues', 'reggae'];
const COORD = /^-?\d{1,3}(\.\d{1,3})?$/;
const LATLON = /^-?\d{1,3}(\.\d{1,4})?,-?\d{1,3}(\.\d{1,4})?$/;   // plan 23: one end of a route, 'lat,lon' with at most 4 decimals

const isBool = v => typeof v === 'boolean';
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isStr = v => typeof v === 'string';
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.hasOwn(o, k);
// A /health body passes when ok === true, each typed key has its type and each "present" key exists (any value).
const shape = (types, present = []) => b => isObj(b) && b.ok === true
  && Object.entries(types).every(([k, ok]) => has(b, k) && ok(b[k])) && present.every(k => has(b, k));

// Only the keys that identify the bridge (spec §1.2); extra keys are ignored. `sleep` routes are not here on purpose.
const BRIDGES = new Map([
  ['flights', {
    port: 47807, health: '/flights/health',
    shape: shape({ configured: isBool, paused: isBool, planes: isNum, routes: isNum }),
    routes: {
      '/flights': { cap: CAP_SNAPSHOT },
      '/flights/route': { query: { callsign: { re: CALLSIGN } } },
      '/flights/aircraft': { query: { icao24: { re: HEX6 } } },
      '/flights/state': { query: { icao24: { re: HEX6 } } },
      '/flights/health': {},
    },
  }],
  ['ships', {
    port: 47808, health: '/ships/health',
    shape: shape({ configured: isBool, connected: isBool, asleep: isBool, ships: isNum, messages: isNum }),
    routes: { '/ships': { cap: CAP_SNAPSHOT }, '/ships/info': { query: { mmsi: { re: MMSI } } }, '/ships/health': {} },
  }],
  // plan 17: the transit bridge (the one agency the user set up). A bare GET /transit never wakes its poll (only the wallpaper's ?on=1 does, and core's table has no `on` key), so a voice
  // question never makes the bridge ask the agency. `/transit/sleep` is not here, like the other sleep routes.
  ['transit', {
    port: 47816, health: '/transit/health',
    shape: shape({ configured: isBool, state: isStr, asleep: isBool, vehicles: isNum }),
    routes: { '/transit': { cap: CAP_SNAPSHOT }, '/transit/health': {} },
  }],
  ['lightning', {
    port: 47809, health: '/lightning/health',
    shape: shape({ asleep: isBool, ready: isBool, source: isStr, bucket: isStr, files: isNum, strikes: isNum }),
    routes: { '/lightning': { cap: CAP_SNAPSHOT, query: { since: { re: MILLIS, optional: true } } }, '/lightning/health': {} },
  }],
  ['world', {
    port: 47814, health: '/world/health',
    shape: b => shape({ paused: isBool, sources: isObj })(b) && has(b.sources, 'quakes') && has(b.sources, 'news'),
    routes: {
      '/world': {}, '/world/health': {},
      '/world/layer': { query: { name: { re: /^launches$/ } } },   // the lazy launches source only (globe_launches); no other layer name
      // the radio slice (radio_play): every key optional, no key at all is the top stations by rank; lat and lon come together, km needs them, cc does not mix with them
      '/world/radio': {
        query: {
          cc: { re: /^[A-Za-z]{2}$/, optional: true }, lat: { re: COORD, optional: true }, lon: { re: COORD, optional: true }, km: { re: /^\d{1,4}$/, optional: true },
          genre: { re: new RegExp(`^(?:${RADIO_GENRES.join('|')})$`), optional: true }, q: { re: /^[a-z0-9 .'&-]{2,40}$/i, optional: true }, n: { re: /^\d{1,2}$/, optional: true },
        },
        check: q => {
          const has = k => q[k] !== undefined;
          if (has('lat') !== has('lon') || (has('km') && !has('lat')) || (has('cc') && has('lat'))) return false;
          if (has('lat') && !(Math.abs(Number(q.lat)) <= 90 && Math.abs(Number(q.lon)) <= 180)) return false;
          if (has('km') && !(Number(q.km) >= 1 && Number(q.km) <= 3000)) return false;
          return !has('n') || (Number(q.n) >= 1 && Number(q.n) <= 40);
        },
      },
    },
  }],
  ['ocean', {
    port: 47812, health: '/x/health',
    shape: shape({ busy: isBool }, ['date', 'source', 'fetchedAt', 'stale']),
    routes: { '/x/sst': { cap: CAP_SNAPSHOT }, '/x/health': {} },
  }],
  // plan 23: the routes bridge (OSRM on the OpenStreetMap routing servers, two given points only). The one route whose query carries coordinates; core never asks it for home (globe_route refuses before any call)
  ['routes', {
    port: 47817, health: '/routes/health',
    shape: shape({ v: isNum }, ['last']),
    routes: {
      '/routes/route': {
        cap: CAP_ROUTE, timeoutMs: TIMEOUT_ROUTE_MS,
        query: { mode: { re: /^(drive|walk|bike)$/ }, from: { re: LATLON }, to: { re: LATLON } },
        check: q => [q.from, q.to].every(v => { const [la, lo] = String(v).split(',').map(Number); return Math.abs(la) <= 90 && Math.abs(lo) <= 180; }),
      },
      '/routes/health': {},
    },
  }],
  ['smoke', {
    port: 47813, health: '/smoke/health',
    shape: shape({ have: isBool, paused: isBool, count: isNum }, ['analysis']),
    routes: { '/smoke': {}, '/smoke/health': {} },
  }],
]);
for (const def of BRIDGES.values()) def.routes = new Map(Object.entries(def.routes));
// The allowed paths per bridge, read-only, so a test can hold them against the spec §1.1 table.
const ROUTES = Object.freeze(Object.fromEntries([...BRIDGES].map(([name, def]) => [name, Object.freeze([...def.routes.keys()])])));

const fail = (reason, status) => (status === undefined ? { ok: false, reason } : { ok: false, status, reason });
const OFF = 'online lookups are off';

// The query string for a route, or null when anything is off: an unlisted key, a value that is not a string or a number,
// a value that fails its pattern, or a required parameter that is missing. An undefined value counts as not given.
function buildQuery(route, query) {
  const allowed = route.query || {};
  if (query === undefined || query === null) query = {};
  if (typeof query !== 'object' || Array.isArray(query)) return null;
  const keys = Object.keys(query).filter(k => query[k] !== undefined);
  for (const k of keys) {
    if (!has(allowed, k)) return null;
    const v = query[k];
    if (typeof v !== 'string' && typeof v !== 'number') return null;
    if (!allowed[k].re.test(String(v))) return null;
  }
  for (const [k, p] of Object.entries(allowed)) if (!p.optional && !keys.includes(k)) return null;
  if (route.check && !route.check(Object.fromEntries(keys.map(k => [k, query[k]])))) return null;   // a rule across keys (radio: lat with lon)
  return keys.length ? `?${new URLSearchParams(keys.map(k => [k, String(query[k])]))}` : '';
}

function createLocalBridges({ fetch: doFetch = (...a) => globalThis.fetch(...a), now = Date.now, enabled = () => false } = {}) {
  const healthy = new Map();    // name → when its /health last passed
  const probing = new Map();    // name → the /health check in flight, so a burst of calls asks once

  const on = () => { try { return enabled() === true; } catch { return false; } };   // a broken switch counts as off

  // One request: 2000 ms for the whole answer, no redirects, a body cap read while streaming, strict JSON.
  async function request(url, cap, timeoutMs = TIMEOUT_MS) {
    const ac = new AbortController();
    let timer;
    const timeout = new Promise((_res, rej) => { timer = setTimeout(() => { ac.abort(); rej(new Error('timed out')); }, timeoutMs); });
    const stop = res => { try { Promise.resolve(res?.body?.cancel?.()).catch(() => {}); } catch { /* already closed */ } };
    async function work() {
      let res;
      try {
        res = await doFetch(url, { method: 'GET', redirect: 'manual', signal: ac.signal, headers: { accept: 'application/json' } });
      } catch { return fail(ac.signal.aborted ? 'timed out' : 'not running'); }
      try {
        if (res.status !== 200) { stop(res); return fail(`HTTP ${res.status}`, res.status); }
        if (!/^application\/json\s*(;|$)/i.test(res.headers.get('content-type') || '')) { stop(res); return fail('not JSON'); }
        const len = Number(res.headers.get('content-length'));
        if (len > cap) { stop(res); return fail('too large'); }
        const reader = res.body.getReader();
        const parts = []; let n = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          n += value.byteLength;
          if (n > cap) { Promise.resolve(reader.cancel()).catch(() => {}); return fail('too large'); }   // not awaited: a cancel can wait on another reader
          parts.push(Buffer.from(value));
        }
        try { return { ok: true, body: JSON.parse(Buffer.concat(parts).toString('utf8')) }; } catch { return fail('not JSON'); }
      } catch { return fail(ac.signal.aborted ? 'timed out' : 'failed'); }   // the port answered, so an error here is not "not running"
    }
    try { return await Promise.race([work(), timeout]); } catch { return fail('timed out'); } finally { clearTimeout(timer); }
  }

  // Is this port our bridge? Only a refused port and a slow one keep their own reason; anything else that answers is not ours.
  async function checkHealth(name, def) {
    const r = await request(`http://${HOST}:${def.port}${def.health}`, CAP_DEFAULT);
    if (!r.ok) return r.reason === 'not running' || r.reason === 'timed out' ? r : fail('not ours');
    return def.shape(r.body) ? r : fail('not ours');
  }
  function probe(name, def) {
    let p = probing.get(name);
    if (!p) {
      p = checkHealth(name, def).then(r => {
        if (r.ok) healthy.set(name, now()); else healthy.delete(name);   // a failure is not remembered
        return r;
      }).finally(() => probing.delete(name));
      probing.set(name, p);
    }
    return p;
  }

  async function health(name) {
    try {
      if (!on()) return fail(OFF);
      const def = typeof name === 'string' && BRIDGES.get(name);
      if (!def) return fail('unknown bridge');
      return await probe(name, def);
    } catch { return fail('failed'); }
  }

  async function get(name, path, query) {
    try {
      if (!on()) return fail(OFF);
      const def = typeof name === 'string' && BRIDGES.get(name);
      if (!def) return fail('unknown bridge');
      const route = typeof path === 'string' ? def.routes.get(path) : undefined;
      if (!route) return fail('path not allowed');
      const qs = buildQuery(route, query);
      if (qs === null) return fail('bad query');
      if (path === def.health) return await probe(name, def);   // same check, so one request
      const at = healthy.get(name), t = now();
      if (at === undefined || t - at >= HEALTH_RECHECK_MS || t < at) {
        const h = await probe(name, def);
        if (!h.ok) return h;
      }
      if (!on()) return fail(OFF);   // the switch may have been turned off while /health was in flight
      return await request(`http://${HOST}:${def.port}${path}${qs}`, route.cap || CAP_DEFAULT, route.timeoutMs || TIMEOUT_MS);
    } catch { return fail('failed'); }
  }

  return { get, health };
}

module.exports = { createLocalBridges, ROUTES };
