const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTomTom } = require('../src/core/trips/providers/tomtom');

const KEY = 'TESTKEY-0123456789abcdef';
const ABILENE = { lat: 32.4487, lon: -99.7331 };
const DALLAS = { lat: 32.7767, lon: -96.797 };
const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'trips', name), 'utf8'));

// A fetcher that never touches the network: it records every call and answers with what the test hands it.
function fakeFetcher({ get, post, bytes } = {}) {
  const calls = [];
  const run = async (kind, handler, args) => {
    calls.push({ kind, source: args[0], url: args[1], body: kind === 'post' ? args[2] : undefined, opts: kind === 'post' ? args[3] : args[2] });
    if (!handler) throw new Error(`unexpected ${kind}`);
    return { data: await handler(args[1]), cached: false, ageMs: 0 };
  };
  return {
    calls,
    getJson: (...a) => run('get', get, a),
    postJson: (...a) => run('post', post, a),
    getBytes: (...a) => run('bytes', bytes, a),
  };
}
const httpError = (status, message = `HTTP ${status} from api.tomtom.com`) => Object.assign(new Error(message), { status });
const allow = { take: () => true };
const make = (fetcher, opts = {}) => createTomTom({ fetcher, key: KEY, quota: allow, ...opts });

test('geocode prefers the nearest match and reports the address', async () => {
  const f = fakeFetcher({ get: () => fixture('tomtom-geocode-dallas.json') });
  const r = await make(f).geocode('Dallas', { near: ABILENE });
  assert.equal(r[0].address, 'Dallas, TX');   // same score as Dallas, GA, but 290 km away instead of 1,900
  assert.deepEqual(r.map(x => x.address), ['Dallas, TX', 'Dallas, GA', 'Dallas, OR']);
  assert.deepEqual({ lat: r[0].lat, lon: r[0].lon }, DALLAS);
  assert.equal(r[0].score, 9.9);
  const { url, source } = f.calls[0];
  assert.equal(source, 'maps');
  assert.match(url, /^https:\/\/api\.tomtom\.com\/search\/2\/geocode\/Dallas\.json\?/);
  assert.doesNotMatch(url, /countrySet/);   // any country: the owner plans drives anywhere (2026-12-06); near-home still breaks ties
  assert.match(url, /limit=5/);
  assert.match(url, /lat=32\.4487&lon=-99\.7331/);
  assert.match(url, new RegExp(`key=${KEY}`));
});

test('geocode puts a better score ahead of a nearer place', async () => {
  const f = fakeFetcher({ get: () => ({ results: [
    { score: 5, address: { freeformAddress: 'Near, TX' }, position: { lat: 32.45, lon: -99.73 } },
    { score: 9, address: { freeformAddress: 'Far, TX' }, position: { lat: 40, lon: -100 } },
  ] }) });
  const r = await make(f).geocode('x', { near: ABILENE });
  assert.deepEqual(r.map(x => x.address), ['Far, TX', 'Near, TX']);
});

test('route parses travel, no-traffic and delay minutes and two alternatives', async () => {
  const f = fakeFetcher({ get: () => fixture('tomtom-route-abilene-dallas.json') });
  const { routes } = await make(f).route([ABILENE, DALLAS], { departAt: '2026-12-02T08:00:00-06:00' });
  assert.equal(routes.length, 2);
  const [a, b] = routes;
  assert.equal(a.lengthKm, 301.4);
  assert.equal(a.travelMin, 190);
  assert.equal(a.noTrafficMin, 181);
  assert.equal(a.delayMin, 9);
  assert.equal(a.departAt, Date.parse('2026-12-02T08:00:00-06:00'));
  assert.equal(a.arriveAt, Date.parse('2026-12-02T11:10:00-06:00'));
  assert.equal(a.points.length, 15);
  assert.deepEqual(a.points[0], ABILENE);
  assert.deepEqual(a.points[14], DALLAS);
  assert.deepEqual(a.legs, [{ lengthKm: 301.4, travelMin: 190, fromIdx: 0, toIdx: 14 }]);
  assert.equal(b.travelMin, 196);
  assert.equal(b.noTrafficMin, 194);
  assert.equal(b.delayMin, 2);
  const url = f.calls[0].url;
  assert.match(url, /\/routing\/1\/calculateRoute\/32\.4487,-99\.7331:32\.7767,-96\.797\/json\?/);
  for (const part of ['traffic=true', 'routeType=fastest', 'travelMode=car', 'computeTravelTimeFor=all', 'sectionType=traffic', 'sectionType=toll', 'maxAlternatives=2', 'departAt=2026-12-02T08%3A00%3A00-06%3A00']) {
    assert.ok(url.includes(part), `missing ${part} in ${url.replace(KEY, '<key>')}`);
  }
  assert.ok(!url.includes('avoid='));
});

test('route asks to avoid tolls and highways and can arrive by a time', async () => {
  const f = fakeFetcher({ get: () => fixture('tomtom-route-abilene-dallas.json') });
  await make(f).route([ABILENE, DALLAS], { arriveAt: '2026-12-02T12:00:00-06:00', departAt: '2026-12-02T08:00:00-06:00', avoidTolls: true, avoidHighways: true, alternatives: 0 });
  const url = f.calls[0].url;
  assert.ok(url.includes('avoid=tollRoads') && url.includes('avoid=motorways'));
  assert.ok(url.includes('arriveAt=') && !url.includes('departAt='));   // TomTom takes only one of them
  assert.ok(url.includes('maxAlternatives=0'));
});

test('route maps JAM to jam and SLOW_TRAFFIC to slow, with point indexes', async () => {
  const f = fakeFetcher({ get: () => fixture('tomtom-route-abilene-dallas.json') });
  const { routes } = await make(f).route([ABILENE, DALLAS]);
  assert.deepEqual(routes[0].traffic, [
    { fromIdx: 9, toIdx: 10, kind: 'slow', delayMin: 2.5 },
    { fromIdx: 11, toIdx: 12, kind: 'jam', delayMin: 5 },
    { fromIdx: 12, toIdx: 13, kind: 'roadwork', delayMin: 1.5 },
  ]);
  // No category at all and a small magnitude is slow traffic as well.
  assert.deepEqual(routes[1].traffic, [{ fromIdx: 12, toIdx: 13, kind: 'slow', delayMin: 2 }]);
});

test('route maps closures, magnitude 3 without a category, and keeps each leg index', async () => {
  const pts = n => Array.from({ length: n }, (_, i) => ({ latitude: 32 + i * 0.01, longitude: -99 }));
  const f = fakeFetcher({ get: () => ({ routes: [{
    summary: { lengthInMeters: 20000, travelTimeInSeconds: 1800, noTrafficTravelTimeInSeconds: 1500, trafficDelayInSeconds: 300 },
    legs: [
      { summary: { lengthInMeters: 8000, travelTimeInSeconds: 600 }, points: pts(4) },
      { summary: { lengthInMeters: 12000, travelTimeInSeconds: 1200 }, points: pts(5) },
    ],
    sections: [
      { startPointIndex: 1, endPointIndex: 2, sectionType: 'TRAFFIC', simpleCategory: 'ROAD_CLOSURE', delayInSeconds: 0, magnitudeOfDelay: 4 },
      { startPointIndex: 5, endPointIndex: 7, sectionType: 'TRAFFIC', delayInSeconds: 240, magnitudeOfDelay: 3 },
    ],
  }] }) });
  const { routes: [r] } = await make(f).route([ABILENE, DALLAS, ABILENE]);
  assert.deepEqual(r.legs, [
    { lengthKm: 8, travelMin: 10, fromIdx: 0, toIdx: 3 },
    { lengthKm: 12, travelMin: 20, fromIdx: 4, toIdx: 8 },
  ]);
  assert.deepEqual(r.traffic.map(t => t.kind), ['closed', 'jam']);
  assert.equal(r.points.length, 9);
});

test('route marks toll sections', async () => {
  const f = fakeFetcher({ get: () => fixture('tomtom-route-abilene-dallas.json') });
  const { routes } = await make(f).route([ABILENE, DALLAS]);
  assert.deepEqual(routes[0].tolls, []);
  assert.deepEqual(routes[1].tolls, [{ fromIdx: 11, toIdx: 13 }]);
});

test('route 400 becomes a plain NO_ROUTE error', async () => {
  const body = fixture('tomtom-route-400.json');
  const f = fakeFetcher({ get: () => { throw Object.assign(httpError(400), { body }); } });
  await assert.rejects(make(f).route([ABILENE, DALLAS]), e => {
    assert.equal(e.code, 'NO_ROUTE');
    assert.match(e.message, /no route/i);
    assert.ok(!e.message.includes('api.tomtom.com') && !e.message.includes('http'));
    return true;
  });
  assert.equal(f.calls.length, 1);
});

test('429 becomes QUOTA and is not retried', async () => {
  const f = fakeFetcher({ get: () => { throw httpError(429); } });
  await assert.rejects(make(f).route([ABILENE, DALLAS]), { code: 'QUOTA' });
  assert.equal(f.calls.length, 1);
  await assert.rejects(make(f).geocode('Dallas'), { code: 'QUOTA' });
  assert.equal(f.calls.length, 2);
});

test('403 and a missing key become KEY, and a missing key makes no request', async () => {
  const f = fakeFetcher({ get: () => { throw httpError(403); } });
  await assert.rejects(make(f).route([ABILENE, DALLAS]), { code: 'KEY' });
  const g = fakeFetcher({ get: () => ({}) });
  const noKey = make(g, { key: '' });
  await assert.rejects(noKey.route([ABILENE, DALLAS]), { code: 'KEY' });
  await assert.rejects(noKey.geocode('Dallas'), { code: 'KEY' });
  await assert.rejects(noKey.tile('road', 5, 7, 12), { code: 'KEY' });
  assert.throws(() => noKey.tileUrl('road', 5, 7, 12), { code: 'KEY' });
  assert.equal(g.calls.length, 0);
});

test('quota refusal makes no request', async () => {
  const f = fakeFetcher({ get: () => ({}), post: () => ({}), bytes: () => Buffer.alloc(0) });
  const asked = [];
  const tt = make(f, { quota: { take: name => { asked.push(name); return false; } } });
  await assert.rejects(tt.geocode('Dallas'), { code: 'QUOTA' });
  await assert.rejects(tt.route([ABILENE, DALLAS]), { code: 'QUOTA' });
  await assert.rejects(tt.alongRoute([ABILENE, DALLAS], { categorySet: 7311 }), { code: 'QUOTA' });
  await assert.rejects(tt.tile('flow', 5, 7, 12), { code: 'QUOTA' });
  assert.equal(f.calls.length, 0);
  assert.deepEqual(asked, ['tomtom', 'tomtom', 'tomtom', 'tomtom-tiles']);
});

test('no error message or thrown object contains the key', async () => {
  // Fetchers say only the host, but a leaky one must not get through: its message carries the whole URL here.
  const leaky = status => (url => { throw Object.assign(new Error(`HTTP ${status} from ${url}`), { status, url }); });
  const leakyNoStatus = url => { throw new Error(`could not reach api.tomtom.com: ${url}`); };
  const cases = [leaky(429), leaky(403), leaky(400), leaky(500), leakyNoStatus];
  const seen = [];
  for (const h of cases) {
    const f = fakeFetcher({ get: h, post: h, bytes: h });
    const tt = make(f);
    for (const call of [() => tt.route([ABILENE, DALLAS]), () => tt.geocode('Dallas'), () => tt.alongRoute([ABILENE, DALLAS], { categorySet: 7311 }), () => tt.tile('road', 5, 7, 12)]) {
      try { await call(); assert.fail('should have thrown'); } catch (e) { seen.push(e); }
    }
  }
  assert.equal(seen.length, cases.length * 4);
  for (const e of seen) {
    const dump = [e.message, e.stack, JSON.stringify(e), ...Object.getOwnPropertyNames(e).map(k => String(e[k]))].join('\n');
    assert.ok(!dump.includes(KEY), `key leaked: ${e.code} ${e.message}`);
    assert.ok(!dump.includes('TESTKEY'), 'key leaked');
  }
  // The 500 and the plain network failure keep their meaning, minus the key.
  assert.ok(seen.some(e => e.status === 500 && e.message.includes('***')));
});

test('a stale answer is refused for a route but fine for an address', async () => {
  const stale = data => ({ getJson: async () => ({ data, stale: true, cached: true, ageMs: 3600e3, error: 'HTTP 429 from api.tomtom.com' }) });
  const tt = createTomTom({ fetcher: stale(fixture('tomtom-route-abilene-dallas.json')), key: KEY, quota: allow });
  await assert.rejects(tt.route([ABILENE, DALLAS]), { code: 'QUOTA' });
  const gc = createTomTom({ fetcher: stale(fixture('tomtom-geocode-dallas.json')), key: KEY, quota: allow });
  assert.equal((await gc.geocode('Dallas')).length, 3);
});

test('alongRoute posts simplified points and returns detour seconds', async () => {
  const f = fakeFetcher({ post: () => fixture('tomtom-along-route-fuel.json') });
  // 2,000 points along a gentle curve from Abilene to Dallas.
  const line = Array.from({ length: 2000 }, (_, i) => {
    const t = i / 1999;
    return { lat: ABILENE.lat + (DALLAS.lat - ABILENE.lat) * t + Math.sin(t * 20) * 0.01, lon: ABILENE.lon + (DALLAS.lon - ABILENE.lon) * t };
  });
  const out = await make(f).alongRoute(line, { categorySet: 7311, maxDetourSec: 300, limit: 10 });
  const c = f.calls[0];
  assert.equal(c.kind, 'post');
  assert.equal(c.source, 'maps');
  assert.match(c.url, /^https:\/\/api\.tomtom\.com\/search\/2\/searchAlongRoute\/gas%20station\.json\?/);
  assert.ok(c.url.includes('categorySet=7311') && c.url.includes('maxDetourTime=300') && c.url.includes('limit=10'));
  assert.ok(c.url.includes(`key=${KEY}`));
  const sent = c.body.route.points;
  assert.ok(sent.length <= 500 && sent.length > 50, `sent ${sent.length}`);
  assert.deepEqual(Object.keys(sent[0]).sort(), ['lat', 'lon']);
  assert.deepEqual(sent[0], line[0]);
  assert.deepEqual(sent[sent.length - 1], line[1999]);
  assert.deepEqual(out.map(p => [p.name, p.brand, p.detourSec]), [['Buc-ee\'s', 'Buc-ee\'s', 96], ['Loves Travel Stop', 'Loves', 142], ['Corner Fuel and Food', null, 410]]);
  assert.deepEqual({ lat: out[0].lat, lon: out[0].lon }, { lat: 32.7609, lon: -97.7589 });
  assert.equal(out[0].category, 'petrol station');
});

test('alongRoute searches by a brand name when given one', async () => {
  const f = fakeFetcher({ post: () => ({ results: [] }) });
  assert.deepEqual(await make(f).alongRoute([ABILENE, DALLAS], { query: 'Buc-ee\'s' }), []);
  assert.match(f.calls[0].url, /searchAlongRoute\/Buc-ee's\.json/);
  assert.ok(!f.calls[0].url.includes('categorySet'));
  await assert.rejects(make(f).alongRoute([ABILENE, DALLAS], {}), /query or a known categorySet/);
});

test('tiles use the road and flow paths, count against tomtom-tiles, and return bytes', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const f = fakeFetcher({ bytes: () => png });
  const asked = [];
  const tt = make(f, { quota: { take: n => { asked.push(n); return true; } } });
  assert.equal(tt.tileUrl('road', 5, 7, 12), `https://api.tomtom.com/map/1/tile/basic/night/5/7/12.png?key=${KEY}`);
  assert.equal(tt.tileUrl('flow', 5, 7, 12), `https://api.tomtom.com/traffic/map/4/tile/flow/relative0-dark/5/7/12.png?key=${KEY}`);
  assert.deepEqual(await tt.tile('flow', 5, 7, 12), png);
  assert.deepEqual(asked, ['tomtom-tiles']);
  assert.equal(f.calls[0].source, 'maps');
  assert.throws(() => tt.tileUrl('sat', 5, 7, 12), /unknown tile layer/);
  assert.throws(() => tt.tileUrl('road', 5, '7/../x', 12), /bad tile/);
  const e429 = make(fakeFetcher({ bytes: () => { throw httpError(429); } }));
  await assert.rejects(e429.tile('road', 1, 0, 0), { code: 'QUOTA' });
});

test('fixtures carry no key', () => {
  const dir = path.join(__dirname, 'fixtures', 'trips');
  for (const f of fs.readdirSync(dir).filter(n => n.startsWith('tomtom-'))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!/[?&]key=|api[_-]?key|tomtom-key/i.test(text), f);
  }
});

test('every request keeps out of the fetcher disk cache (the URL carries the key and the addresses)', async () => {
  const png = Buffer.from([1]);
  const f = fakeFetcher({ get: () => fixture('tomtom-route-abilene-dallas.json'), post: () => ({ results: [] }), bytes: () => png });
  const tt = make(f);
  await tt.geocode('Dallas');
  await tt.route([ABILENE, DALLAS]);
  await tt.alongRoute([ABILENE, DALLAS], { categorySet: 7311 });
  await tt.tile('road', 1, 0, 0);
  assert.deepEqual(f.calls.map(c => c.kind), ['get', 'get', 'post', 'bytes']);
  for (const c of f.calls) assert.equal(c.opts.disk, false, `${c.kind} ${c.url.split('?')[0]}`);
});

// ---- final review: long routes and TomTom's per-second limit
test('C-I5: a route asks for a larger response cap; "too large" with alternatives is asked again without them', async () => {
  const seenParams = [];
  const f = fakeFetcher({ get: url => {
    seenParams.push(url);
    if (/maxAlternatives=2/.test(url)) throw new Error('response too large');
    return fixture('tomtom-route-abilene-dallas.json');
  } });
  const { routes } = await make(f).route([ABILENE, DALLAS], { alternatives: 2 });
  assert.ok(routes.length >= 1);
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[0].url, /maxAlternatives=2/);
  assert.match(f.calls[1].url, /maxAlternatives=0/);
  for (const c of f.calls) assert.equal(c.opts.maxBytes, 8 * 1024 * 1024);
  // geocode keeps the fetcher's own cap, and a route that asked for no alternatives does not retry
  const g = fakeFetcher({ get: () => { throw new Error('response too large'); } });
  await assert.rejects(make(g).route([ABILENE, DALLAS], { alternatives: 0 }), /too large/);
  assert.equal(g.calls.length, 1);
  const h = fakeFetcher({ get: () => fixture('tomtom-geocode-dallas.json') });
  await make(h).geocode('Dallas');
  assert.equal(h.calls[0].opts.maxBytes, undefined);
});

test('C-I5: no more than two non-tile calls are in flight, and they go first come first served', async () => {
  let flying = 0, peak = 0;
  const order = [];
  const gates = [];
  const fetcher = {
    getJson: async (src, url) => { order.push(url); flying++; peak = Math.max(peak, flying); await new Promise(r => gates.push(r)); flying--; return { data: fixture('tomtom-geocode-dallas.json'), cached: false, ageMs: 0 }; },
    postJson: async (src, url) => { order.push(url); flying++; peak = Math.max(peak, flying); await new Promise(r => gates.push(r)); flying--; return { data: { results: [] }, cached: false, ageMs: 0 }; },
  };
  const tt = make(fetcher);
  const jobs = [tt.geocode('a'), tt.alongRoute([ABILENE, DALLAS], { categorySet: 7311 }), tt.geocode('b'), tt.geocode('c'), tt.geocode('d')];
  await new Promise(r => setTimeout(r, 20));
  assert.equal(flying, 2);
  for (let i = 0; i < 200 && order.length < 5 || flying > 0; i++) { gates.splice(0).forEach(g => g()); await new Promise(r => setTimeout(r, 5)); }
  await Promise.all(jobs);
  assert.equal(peak, 2);
  assert.equal(order.length, 5);
  assert.match(order[2], /geocode\/b/);
});

test('C-I5: a 429 while the daily count is under the limit is RATE: tried once more after a pause, then given up; at the limit it is QUOTA', async () => {
  const pauses = [];
  const sleep = async ms => { pauses.push(ms); };
  const under = { take: () => true, used: () => 10 };
  // transient: the second try works
  let n = 0;
  const f1 = fakeFetcher({ get: () => { if (n++ === 0) throw httpError(429); return fixture('tomtom-geocode-dallas.json'); } });
  assert.equal((await make(f1, { quota: under, sleep }).geocode('Dallas')).length, 3);
  assert.equal(f1.calls.length, 2);
  assert.deepEqual(pauses, [1000]);
  // persistent: one retry, then RATE
  pauses.length = 0;
  const f2 = fakeFetcher({ get: () => { throw httpError(429); } });
  await assert.rejects(make(f2, { quota: under, sleep }).route([ABILENE, DALLAS]), { code: 'RATE' });
  assert.equal(f2.calls.length, 2);
  assert.deepEqual(pauses, [1000]);
  // the along-route search too
  const f3 = fakeFetcher({ post: () => { throw httpError(429); } });
  await assert.rejects(make(f3, { quota: under, sleep }).alongRoute([ABILENE, DALLAS], { categorySet: 7311 }), { code: 'RATE' });
  assert.equal(f3.calls.length, 2);
  // the daily count is used up (the store says so): a 429 is the daily quota, no retry
  const done = { take: () => true, used: () => 2000 };
  const f4 = fakeFetcher({ get: () => { throw httpError(429); } });
  await assert.rejects(make(f4, { quota: done, sleep }).geocode('Dallas'), { code: 'QUOTA' });
  assert.equal(f4.calls.length, 1);
  // a tile 429 under the tile limit is RATE too, without a retry
  const f5 = fakeFetcher({ bytes: () => { throw httpError(429); } });
  await assert.rejects(make(f5, { quota: under, sleep }).tile('road', 1, 0, 0), { code: 'RATE' });
  assert.equal(f5.calls.length, 1);
});

test('C-M4: magnitude 4 without a category is a closure; limit and detour are clamped; a bad near point is left out', async () => {
  const f = fakeFetcher({ get: () => ({ routes: [{
    summary: { lengthInMeters: 1000, travelTimeInSeconds: 100 }, legs: [{ summary: { lengthInMeters: 1000, travelTimeInSeconds: 100 }, points: [{ latitude: 32, longitude: -99 }, { latitude: 32.1, longitude: -99 }, { latitude: 32.2, longitude: -99 }] }],
    sections: [{ startPointIndex: 0, endPointIndex: 1, sectionType: 'TRAFFIC', delayInSeconds: 0, magnitudeOfDelay: 4 }, { startPointIndex: 1, endPointIndex: 2, sectionType: 'TRAFFIC', delayInSeconds: 60, magnitudeOfDelay: 2 }],
  }] }), post: () => ({ results: [] }) });
  const tt = make(f);
  assert.deepEqual((await tt.route([ABILENE, DALLAS])).routes[0].traffic.map(t => t.kind), ['closed', 'slow']);
  await tt.alongRoute([ABILENE, DALLAS], { categorySet: 7311, limit: 500, maxDetourSec: 99999 });
  assert.match(f.calls.at(-1).url, /maxDetourTime=3600&limit=20/);
  await tt.alongRoute([ABILENE, DALLAS], { categorySet: 7311, limit: 0, maxDetourSec: -5 });
  assert.match(f.calls.at(-1).url, /maxDetourTime=0&limit=1/);
  const g = fakeFetcher({ get: () => fixture('tomtom-geocode-dallas.json') });
  for (const near of [{ lat: NaN, lon: -99 }, { lat: 32, lon: undefined }, { lat: '32', lon: -99 }, {}]) await make(g).geocode('Dallas', { near });
  for (const c of g.calls) assert.doesNotMatch(c.url, /lat=|lon=|NaN|undefined/);
});
