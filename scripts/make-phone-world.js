// Builds the phone trip globe's world file (android/app/src/main/assets/world.bin) from Natural Earth 1:50m GeoJSON (public domain,
// https://github.com/nvkelso/natural-earth-vector/tree/master/geojson). Download these into one folder first:
//   ne_50m_land, ne_50m_lakes, ne_50m_admin_0_boundary_lines_land, ne_50m_admin_1_states_provinces_lines, ne_10m_populated_places_simple
// usage: node scripts/make-phone-world.js <folder with the .geojson files>
// Format (little endian): "JWG1", then sections: u8 kind (1 land, 2 lakes, 3 borders, 4 state lines, 5 cities), u32 count, items.
// Lines and rings: u16 n, then n pairs of i16 (lon / 180 * 32767, lat / 90 * 32767). Cities: i16 lon, i16 lat, u32 population, u8 len, utf8 name.
const fs = require('node:fs');
const path = require('node:path');

const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/make-phone-world.js <folder>'); process.exit(1); }
const read = n => JSON.parse(fs.readFileSync(path.join(dir, `${n}.geojson`), 'utf8'));
const q = (v, s) => Math.max(-32767, Math.min(32767, Math.round(v / s * 32767)));

// drop points closer than `tol` degrees to the last kept one (the 1:50m data is denser than a phone globe needs)
function thin(coords, tol) {
  const out = [];
  for (const c of coords) { const l = out[out.length - 1]; if (!l || Math.abs(c[0] - l[0]) + Math.abs(c[1] - l[1]) >= tol) out.push(c); }
  if (coords.length && out[out.length - 1] !== coords[coords.length - 1]) out.push(coords[coords.length - 1]);
  return out;
}
function lines(fc, polygons, tol) {
  const out = [];
  for (const f of fc.features) {
    const g = f.geometry; if (!g) continue;
    const parts = g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const ring of polygons ? parts : parts) {
      const t = thin(ring, tol);
      if (t.length < (polygons ? 4 : 2)) continue;
      for (let i = 0; i < t.length; i += 65000) out.push(t.slice(i, i + 65001));
    }
  }
  return out;
}

const chunks = [Buffer.from('JWG1')];
const u8 = v => { const b = Buffer.alloc(1); b.writeUInt8(v); return b; };
const u16 = v => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
function section(kind, list) {
  chunks.push(u8(kind), u32(list.length));
  for (const r of list) {
    const b = Buffer.alloc(2 + r.length * 4);
    b.writeUInt16LE(r.length, 0);
    r.forEach((c, i) => { b.writeInt16LE(q(c[0], 180), 2 + i * 4); b.writeInt16LE(q(c[1], 90), 4 + i * 4); });
    chunks.push(b);
  }
  return list.reduce((n, r) => n + r.length, 0);
}
const stats = {};
stats.land = section(1, lines(read('ne_50m_land'), true, 0.04));
stats.lakes = section(2, lines(read('ne_50m_lakes'), true, 0.04));
stats.borders = section(3, lines(read('ne_50m_admin_0_boundary_lines_land'), false, 0.04));
stats.states = section(4, lines(read('ne_50m_admin_1_states_provinces_lines'), false, 0.04));
// cities: every place of 150k+, plus smaller US ones (the owner drives in Texas) down to 25k
const cities = read('ne_10m_populated_places_simple').features
  .map(f => ({ name: String(f.properties.nameascii || f.properties.name || ''), pop: f.properties.pop_max | 0, us: f.properties.adm0_a3 === 'USA', c: f.geometry.coordinates }))
  .filter(c => c.name && (c.pop >= 150000 || (c.us && c.pop >= 25000)))
  .sort((a, b) => b.pop - a.pop);
chunks.push(u8(5), u32(cities.length));
for (const c of cities) { const nm = Buffer.from(c.name.slice(0, 40), 'utf8').subarray(0, 120); chunks.push(Buffer.from(new Int16Array([q(c.c[0], 180), q(c.c[1], 90)]).buffer), u32(c.pop), u8(nm.length), nm); }
stats.cities = cities.length;
const out = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'world.bin');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.concat(chunks));
console.log(out, fs.statSync(out).size, 'bytes', stats);
