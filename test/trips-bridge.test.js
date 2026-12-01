const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createBus } = require('../src/core/bus');
const { startBridge } = require('../src/core/bridge');
const { createTileCache, TTL_MS } = require('../src/core/trips/tiles');

const KEY = 'tt-secret-key-123';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function freePort() {
  return new Promise(res => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
}
function req(port, { path: p = '/', headers = {} } = {}) {
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, method: 'GET', path: p, headers }, resp => {
      const chunks = [];
      resp.on('data', d => chunks.push(d));
      resp.on('end', () => res({ status: resp.statusCode, headers: resp.headers, buf: Buffer.concat(chunks), body: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', rej);
    r.end();
  });
}
function stream(port, until) {
  return new Promise((res, rej) => {
    const events = [];
    const r = http.get({ host: '127.0.0.1', port, path: '/ai/stream' }, resp => {
      let buf = '';
      resp.on('data', d => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block), data = /^data: (.+)$/m.exec(block);
          if (ev && data) events.push({ event: ev[1], data: JSON.parse(data[1]) });
        }
        if (until(events)) { r.destroy(); res(events); }
      });
    });
    r.on('error', e => (e.code === 'ECONNRESET' ? null : rej(e)));
  });
}
async function boot(trips) {
  const p = await freePort();
  const bus = createBus();
  const br = await startBridge({ bus, version: '9.9.9', ports: [p, p + 1], trips });
  return { bus, br };
}
const PLAN = { id: 't1a2b3c4d', rev: 3, dest: { name: 'Dallas' }, summary: { km: 290, travelMin: 195 } };
const COMMUTE = { rev: 2, checkedAt: 1, homeExact: true, next: null, places: [] };
const fake = (over = {}) => ({ plan: () => PLAN, commute: () => COMMUTE, tile: async () => PNG, ...over });

test('trip event passes the bridge allow-list with only op, id and rev', async () => {
  const { bus, br } = await boot(fake());
  try {
    const got = stream(br.port, evs => evs.some(e => e.event === 'trip') && evs.some(e => e.event === 'commute'));
    await new Promise(r => setTimeout(r, 50));
    bus.emit('trip', { op: 'plan', id: 't1a2b3c4d', rev: 1, dest: 'Dallas', address: '742 Evergreen Terrace', text: 'free text', home: { lat: 32.5, lon: -99.8 } });
    bus.emit('commute', { rev: 4, where: '500 Main St', title: 'Dentist' });
    const evs = await got;
    const trip = evs.find(e => e.event === 'trip').data, commute = evs.find(e => e.event === 'commute').data;
    assert.deepEqual(Object.keys(trip).sort(), ['id', 'op', 'rev', 't', 'type']);
    assert.deepEqual([trip.op, trip.id, trip.rev], ['plan', 't1a2b3c4d', 1]);
    assert.deepEqual(Object.keys(commute).sort(), ['rev', 't', 'type']);
    assert.equal(commute.rev, 4);
    // an op that is not on the list, or an id that is a sentence, is dropped
    const odd = stream(br.port, e => e.some(x => x.event === 'trip'));
    await new Promise(r => setTimeout(r, 50));
    bus.emit('trip', { op: 'delete everything', id: 'a sentence with spaces', rev: 'x' });
    const o = (await odd).find(e => e.event === 'trip').data;
    assert.deepEqual(Object.keys(o).sort(), ['t', 'type']);
  } finally { await br.close(); }
});

test('GET /ai/trip and /ai/commute return the plan and the commute, or {} when there is none', async () => {
  const { br } = await boot(fake());
  try {
    const t = await req(br.port, { path: '/ai/trip' });
    assert.equal(t.status, 200);
    assert.match(t.headers['content-type'], /application\/json/);
    assert.equal(t.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(t.body), PLAN);
    assert.deepEqual(JSON.parse((await req(br.port, { path: '/ai/commute', headers: { Origin: 'file://' } })).body), COMMUTE);
  } finally { await br.close(); }
  const none = await boot(fake({ plan: () => null, commute: () => null }));
  try {
    assert.deepEqual(JSON.parse((await req(none.br.port, { path: '/ai/trip' })).body), {});
    assert.deepEqual(JSON.parse((await req(none.br.port, { path: '/ai/commute' })).body), {});
  } finally { await none.br.close(); }
  const off = await boot(null);
  try { assert.equal((await req(off.br.port, { path: '/ai/trip' })).status, 404); } finally { await off.br.close(); }
});

test('/ai/trip refuses a foreign origin like /ai/activity', async () => {
  const { br } = await boot(fake());
  const act = await boot(null);
  try {
    for (const origin of ['http://evil.example', 'https://evil.example', 'null', 'http://localhost:3000', 'http://127.0.0.1:8080']) {
      for (const p of ['/ai/trip', '/ai/commute', '/ai/trip/tiles/road/5/10/12.png']) {
        const r = await req(br.port, { path: p, headers: { Origin: origin } });
        assert.equal(r.status, 403, `${origin} ${p}`);
        assert.equal(r.body, '');
      }
    }
    // a foreign Host (DNS rebinding) is refused as everywhere
    assert.equal((await req(br.port, { path: '/ai/trip', headers: { Host: 'evil.example' } })).status, 403);
    // no Origin and file:// are let in, and the CORS header echoes the allowed origin only
    assert.equal((await req(br.port, { path: '/ai/trip' })).status, 200);
    const f = await req(br.port, { path: '/ai/trip', headers: { Origin: 'file://' } });
    assert.equal(f.status, 200);
    assert.equal(f.headers['access-control-allow-origin'], 'file://');
  } finally { await br.close(); await act.br.close(); }
});

test('tile route rejects z 19 and a bad layer, and serves image/png for a good one', async () => {
  const asked = [];
  const { br } = await boot(fake({ tile: async (...a) => { asked.push(a); return PNG; } }));
  try {
    for (const p of ['/ai/trip/tiles/road/19/0/0.png', '/ai/trip/tiles/road/2/0/0.png', '/ai/trip/tiles/sat/5/10/12.png', '/ai/trip/tiles/road/5/32/0.png', '/ai/trip/tiles/flow/5/0/32.png']) {
      const r = await req(br.port, { path: p });
      assert.equal(r.status, 400, p);
    }
    for (const p of ['/ai/trip/tiles/road/5/10/12.jpg', '/ai/trip/tiles/road/5/10.png', '/ai/trip/tiles/road/5/10/12.png/x', '/ai/trip/tiles/../../etc/passwd', '/ai/trip/tiles/']) assert.equal((await req(br.port, { path: p })).status, 404, p);
    assert.deepEqual(asked, [], 'a bad tile never reaches the provider');
    const ok = await req(br.port, { path: '/ai/trip/tiles/road/5/10/12.png' });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['content-type'], 'image/png');
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(ok.buf, PNG);
    assert.equal((await req(br.port, { path: '/ai/trip/tiles/flow/18/262143/262143.png' })).status, 200);
    assert.equal((await req(br.port, { path: '/ai/trip/tiles/flow/3/0/0.png' })).status, 200);
    assert.deepEqual(asked, [['road', 5, 10, 12], ['flow', 18, 262143, 262143], ['flow', 3, 0, 0]]);
  } finally { await br.close(); }
});

test('a tile that is missing is a 404 and a failing provider is a 503 with no message', async () => {
  let mode = 'none';
  const { br } = await boot(fake({ tile: async () => { if (mode === 'none') return null; throw Object.assign(new Error(`HTTP 403 https://api.tomtom.com/map?key=${KEY}`), { code: 'KEY' }); } }));
  try {
    assert.equal((await req(br.port, { path: '/ai/trip/tiles/road/5/10/12.png' })).status, 404);
    mode = 'fail';
    const r = await req(br.port, { path: '/ai/trip/tiles/road/5/10/12.png' });
    assert.equal(r.status, 503);
    assert.deepEqual(JSON.parse(r.body), { error: 'failed' });
  } finally { await br.close(); }
});

test('no bridge response body contains the key', async () => {
  const leak = () => { throw new Error(`failed for key=${KEY}`); };
  const { br } = await boot(fake({ plan: leak, commute: leak, tile: async () => { throw new Error(`HTTP 401 key=${KEY}`); } }));
  try {
    for (const p of ['/ai/trip', '/ai/commute', '/ai/trip/tiles/road/5/10/12.png', '/ai/trip/tiles/nope/5/10/12.png', '/ai/trip/tiles/road/19/1/1.png', '/ai/trip/x']) {
      const r = await req(br.port, { path: p });
      assert.ok(!r.body.includes(KEY) && !JSON.stringify(r.headers).includes(KEY), p);
    }
    assert.equal((await req(br.port, { path: '/ai/trip' })).status, 503);
  } finally { await br.close(); }
});

test('tile cache: stored under layer/z/x/y.png, road kept a day, flow two minutes, one fetch for concurrent asks, failures not cached', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trips-tiles-'));
  let t = Date.now();
  let fetches = 0, fail = false;
  const cache = createTileCache({ dir, now: () => t, fetchTile: async (...a) => { fetches++; await new Promise(r => setImmediate(r)); if (fail) throw new Error(`HTTP 500 key=${KEY}`); return Buffer.from(`tile ${a.join('/')} #${fetches}`); } });
  assert.deepEqual(TTL_MS, { road: 86400000, flow: 120000 });
  const [a, b] = await Promise.all([cache.get('road', 5, 10, 12), cache.get('road', 5, 10, 12)]);
  assert.equal(fetches, 1);
  assert.deepEqual(a, b);
  assert.ok(fs.existsSync(path.join(dir, 'road', '5', '10', '12.png')));
  assert.ok(!fs.readdirSync(path.join(dir, 'road', '5', '10')).some(f => f.endsWith('.tmp')));
  // cached: the file's own age decides (the clock moves, the file's mtime is real)
  const age = ms => { const f = path.join(dir, 'road', '5', '10', '12.png'); const when = new Date(t - ms); fs.utimesSync(f, when, when); };
  age(23 * 3600e3);
  assert.equal((await cache.get('road', 5, 10, 12)).toString(), a.toString());
  assert.equal(fetches, 1);
  age(25 * 3600e3);
  assert.notEqual((await cache.get('road', 5, 10, 12)).toString(), a.toString());
  assert.equal(fetches, 2);
  // flow: fresh at 1 minute, stale at 3
  await cache.get('flow', 6, 1, 1);
  const flow = path.join(dir, 'flow', '6', '1', '1.png');
  const setAge = ms => { const when = new Date(t - ms); fs.utimesSync(flow, when, when); };
  setAge(60e3); await cache.get('flow', 6, 1, 1); assert.equal(fetches, 3);
  setAge(3 * 60e3); await cache.get('flow', 6, 1, 1); assert.equal(fetches, 4);
  // a failure is thrown to the caller and nothing is cached for it
  fail = true;
  await assert.rejects(cache.get('road', 7, 2, 2), /HTTP 500/);
  assert.ok(!fs.existsSync(path.join(dir, 'road', '7', '2', '2.png')));
  fail = false;
  assert.ok(await cache.get('road', 7, 2, 2));
  // an empty answer is no tile
  const empty = createTileCache({ dir, now: () => t, fetchTile: async () => Buffer.alloc(0) });
  assert.equal(await empty.get('road', 9, 9, 9), null);
  // a path can only be made of whole numbers and a known layer
  await assert.rejects(cache.get('road', '5/../..', 1, 1), RangeError);
  await assert.rejects(cache.get('../x', 5, 1, 1), RangeError);
  await assert.rejects(cache.get('road', 5, -1, 1), RangeError);
});

test('tile cache prune deletes tiles older than two days and keeps the rest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trips-tiles-'));
  const mk = (rel, ageMs) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); const w = new Date(Date.now() - ageMs); fs.utimesSync(f, w, w); return f; };
  const old = mk('road/5/1/1.png', 3 * 86400e3), young = mk('road/5/1/2.png', 3600e3);
  createTileCache({ dir, fetchTile: async () => null }).prune();
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(young));
  createTileCache({ dir: path.join(dir, 'missing'), fetchTile: async () => null }).prune();   // a folder that is not there is fine
});
