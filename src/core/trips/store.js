// Trips store: vehicles, saved places (including the home address), the current plan, trip history, a geocode cache and
// the persistent quota counters, all in one JSON file (trips.json in the data dir). Writes are atomic (temp file + rename).
// Privacy: places hold the home address, so nothing here ever logs file contents, place data or parse-error text.
// A file that cannot be read (a lock from a virus scanner at boot) is tried twice; one that still cannot be read, or is corrupt, is moved aside to
// trips.json.bad-<time> (or copied, when only some fields were bad) before the store starts empty, so the first write never destroys the real file.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_HISTORY = 200, MAX_GEOCACHE = 500;
const HIT_MS = 30 * 86400e3, MISS_MS = 86400e3;
// Provider quotas. 'day' and 'month' are the local calendar day and month.
const LIMITS = { tomtom: { max: 2000, per: 'day' }, 'tomtom-tiles': { max: 40000, per: 'day' }, google: { max: 300, per: 'month' }, foursquare: { max: 1500, per: 'month' } };
const BATCHED = { 'tomtom-tiles': 16 };   // a burst of tile fetches writes the counter every 16th take; any other save flushes it too

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const mapOf = ok => v => isObj(v) && Object.values(v).every(ok);
const listOf = ok => v => Array.isArray(v) && v.every(ok);
// Shape check per field of the file; a field that fails is replaced by its empty value, the rest is kept.
const VALID = {
  vehicles: listOf(isObj),
  places: mapOf(isObj),
  plan: v => v === null || isObj(v),
  history: listOf(isObj),
  geocache: mapOf(e => isObj(e) && Number.isFinite(e.at) && (e.hit === null || isObj(e.hit))),
  quota: mapOf(e => isObj(e) && typeof e.period === 'string' && Number.isFinite(e.n) && e.n >= 0),
};

const copy = v => (v === undefined ? v : structuredClone(v));
const key = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const pad = n => String(n).padStart(2, '0');

const pause = ms => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no wait available: retry at once */ } };
const RETRY_MS = 50;

function createTripStore({ file, log = () => {}, now = Date.now, sleep = pause }) {
  let data = null;   // { vehicles: [], places: { [key]: place }, plan, history: [], geocache: { [key]: { at, hit } }, quota: { [name]: { period, n } } }

  const empty = () => ({ vehicles: [], places: {}, plan: null, history: [], geocache: {}, quota: {} });
  // keep what is on disk before an empty store can overwrite it; best effort, never throws
  function setAside(move) {
    try { (move ? fs.renameSync : fs.copyFileSync)(file, `${file}.bad-${now()}`); } catch { /* it stays where it is */ }
  }
  function readOnce() {
    try { return { raw: fs.readFileSync(file, 'utf8') }; } catch (err) { return { err }; }
  }
  function load() {
    if (data) return data;
    data = empty();
    let { raw, err: readErr } = readOnce();
    if (readErr && readErr.code !== 'ENOENT') { sleep(RETRY_MS); ({ raw, err: readErr } = readOnce()); }   // a transient lock: once more
    if (readErr) {
      if (readErr.code !== 'ENOENT') { log('trips store unreadable, starting empty:', readErr.code || readErr.name); setAside(true); }
      return data;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError('shape');
      data = empty();
      let bad = false;
      for (const [f, ok] of Object.entries(VALID)) {
        if (!(f in parsed)) continue;
        if (ok(parsed[f])) data[f] = parsed[f]; else bad = true;
      }
      if (bad) { log('trips store unreadable, starting empty:', 'unexpected content in some fields'); setAside(false); }
    } catch (err) {
      // JSON.parse errors can quote a snippet of the file (which may hold the home address), so only a fixed phrase is logged.
      log('trips store unreadable, starting empty:', err instanceof SyntaxError ? 'invalid JSON' : 'unexpected content');
      data = empty();
      setAside(true);
    }
    return data;
  }
  function save() {
    const d = load();
    const t = now();
    for (const [k, e] of Object.entries(d.geocache)) if (t - e.at >= (e.hit ? HIT_MS : MISS_MS)) delete d.geocache[k];
    const over = Object.keys(d.geocache).length - MAX_GEOCACHE;
    if (over > 0) for (const k of Object.keys(d.geocache).sort((a, b) => d.geocache[a].at - d.geocache[b].at).slice(0, over)) delete d.geocache[k];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d, null, 1));
    try { fs.renameSync(tmp, file); } catch (err) { try { fs.unlinkSync(tmp); } catch { /* already gone */ } throw err; }
  }

  // ---- vehicles
  const vehicles = {
    list: () => copy(load().vehicles),
    get: id => copy(load().vehicles.find(v => v.id === id) || null),
    current() { const l = load().vehicles; return copy(l.find(v => v.isDefault) || l[0] || null); },
    put(v) {
      if (!v || typeof v !== 'object') throw new TypeError('vehicle required');
      const l = load().vehicles;
      const rec = { ...copy(v), id: v.id || `veh-${crypto.randomUUID().slice(0, 8)}` };
      const i = l.findIndex(x => x.id === rec.id);
      rec.isDefault = rec.isDefault === true || (i >= 0 ? l[i].isDefault === true && rec.isDefault !== false : l.length === 0);
      if (i >= 0) l[i] = rec; else l.push(rec);
      if (rec.isDefault) for (const x of l) if (x !== rec) x.isDefault = false;
      save();
      return copy(rec);
    },
    setDefault(id) {
      const l = load().vehicles;
      const hit = l.find(v => v.id === id);
      if (!hit) return null;
      for (const v of l) v.isDefault = v === hit;
      save();
      return copy(hit);
    },
    remove(id) {
      const d = load();
      const i = d.vehicles.findIndex(v => v.id === id);
      if (i < 0) return false;
      const [gone] = d.vehicles.splice(i, 1);
      if (gone.isDefault && d.vehicles.length) d.vehicles[0].isDefault = true;
      save();
      return true;
    },
  };

  // ---- places ('home' is the reserved name of the home address)
  const places = {
    get: name => copy(load().places[key(name)] || null),
    list: () => copy(Object.values(load().places)),
    put({ name, address, lat, lon }) {
      const k = key(name);
      if (!k) throw new Error('A place needs a name');
      const rec = { name: String(name).trim().replace(/\s+/g, ' '), address, lat, lon };
      load().places[k] = rec;
      save();
      return copy(rec);
    },
    remove(name) {
      const d = load(), k = key(name);
      if (!d.places[k]) return false;
      delete d.places[k];
      save();
      return true;
    },
  };

  // ---- the current plan
  const plans = {
    current: () => copy(load().plan),
    set(plan) { load().plan = copy(plan) ?? null; save(); },
    clear() { load().plan = null; save(); },
  };

  // ---- history, most recent first
  const history = {
    add({ at, dest, km, travelMin, stops }) {
      const h = load().history;
      h.unshift({ at, dest, km, travelMin, stops });
      if (h.length > MAX_HISTORY) h.length = MAX_HISTORY;
      save();
    },
    list: () => copy(load().history),
  };

  // ---- geocode cache: get() is the hit, null for a remembered miss, undefined when unknown or expired
  const geocache = {
    get(text) {
      const e = load().geocache[key(text)];
      if (!e || now() - e.at >= (e.hit ? HIT_MS : MISS_MS)) return undefined;
      return copy(e.hit ?? null);
    },
    put(text, hit) {
      const k = key(text);
      if (!k) return;
      load().geocache[k] = { at: now(), hit: hit ? copy(hit) : null };
      save();
    },
  };

  // ---- quotas: the in-memory count decides; the file only carries it across restarts
  const periodOf = per => { const d = new Date(now()); return per === 'month' ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}` : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const used = name => {
    const lim = LIMITS[name], e = load().quota[name];
    return lim && e && e.period === periodOf(lim.per) ? e.n : 0;
  };
  const quota = {
    used,
    take(name) {
      const lim = LIMITS[name];
      if (!lim) return false;
      const n = used(name);
      if (n >= lim.max) return false;
      load().quota[name] = { period: periodOf(lim.per), n: n + 1 };
      if (!BATCHED[name] || (n + 1) % BATCHED[name] === 0) {
        try { save(); } catch (err) { log('trips store write failed:', err.code || err.name); }   // the limit holds even if the disk refuses
      }
      return true;
    },
  };

  return { vehicles, places, plans, history, geocache, quota };
}

module.exports = { createTripStore, LIMITS };
