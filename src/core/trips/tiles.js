'use strict';
// Map tiles for the wallpaper, cached on disk so panning and flying the route do not spend TomTom's tile quota again: <dir>/<layer>/<z>/<x>/<y>.png,
// kept 1 day for the road map and 2 minutes for the traffic flow (it moves). A tile holds no key and no address. Concurrent asks for one
// tile share one fetch. A failed fetch is not cached; the error goes to the caller.
const fs = require('node:fs');
const path = require('node:path');

const TTL_MS = { road: 24 * 3600 * 1000, flow: 2 * 60 * 1000 };
const PRUNE_AFTER_MS = 2 * 24 * 3600 * 1000;

function createTileCache({ dir, fetchTile, now = Date.now, log = () => {} }) {
  const inflight = new Map();
  const fileOf = (layer, z, x, y) => path.join(dir, layer, String(z), String(x), `${y}.png`);

  function fresh(file, layer) {
    try {
      const st = fs.statSync(file);
      return now() - st.mtimeMs < TTL_MS[layer] ? fs.readFileSync(file) : null;
    } catch { return null; }
  }
  function store(file, buf) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, file);
    } catch (err) { log('trips tile cache write failed:', err.code || err.name); }   // the tile is still served
  }

  async function get(layer, z, x, y) {
    if (!TTL_MS[layer] || ![z, x, y].every(n => Number.isInteger(n) && n >= 0)) throw new RangeError('bad tile');
    const file = fileOf(layer, z, x, y);
    const hit = fresh(file, layer);
    if (hit) return hit;
    if (inflight.has(file)) return inflight.get(file);
    const p = (async () => {
      const buf = await fetchTile(layer, z, x, y);
      if (!Buffer.isBuffer(buf) || !buf.length) return null;
      store(file, buf);
      return buf;
    })().finally(() => inflight.delete(file));
    inflight.set(file, p);
    return p;
  }

  // Deletes tiles older than two days; called once at start. Never throws.
  function prune() {
    const walk = d => {
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) walk(f);
        else { try { if (now() - fs.statSync(f).mtimeMs > PRUNE_AFTER_MS) fs.unlinkSync(f); } catch { /* gone or busy */ } }
      }
    };
    walk(dir);
  }

  return { get, prune };
}

module.exports = { createTileCache, TTL_MS };
