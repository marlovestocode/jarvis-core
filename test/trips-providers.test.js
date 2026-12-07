const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPlaces } = require('../src/core/trips/providers/places');
const { createEia } = require('../src/core/trips/providers/eia');
const { createFoursquare, eitherPlaces } = require('../src/core/trips/providers/foursquare');
const { weatherAlong, alertsAlong } = require('../src/core/trips/providers/route-weather');

const GKEY = 'GOOG-TESTKEY-0123456789';
const EKEY = 'EIA-TESTKEY-0123456789';
const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'trips', name), 'utf8'));
const T0 = 1796126400 * 1000;   // 2026-12-01 12:00 UTC, the first hour in open-meteo-multi.json
const MIN = 60000;

// A fetcher that never touches the network: it records every call and answers with what the test hands it.
function fakeFetcher({ get, post, stale = false, ageMs = 0 } = {}) {
  const calls = [];
  const run = async (kind, handler, args) => {
    calls.push({ kind, source: args[0], url: args[1], body: kind === 'post' ? args[2] : undefined, opts: kind === 'post' ? args[3] : args[2] });
    if (!handler) throw new Error(`unexpected ${kind}`);
    return { data: await handler(args[1], args[2]), cached: false, ageMs, ...(stale ? { stale: true } : {}) };
  };
  return { calls, getJson: (...a) => run('get', get, a), postJson: (...a) => run('post', post, a) };
}
const httpError = (status, host) => Object.assign(new Error(`HTTP ${status} from ${host}`), { status });
const fakeQuota = (allow = true) => { const taken = []; return { taken, take: name => { taken.push(name); return allow; } }; };

// ---------------------------------------------------------------- Google Places

test('places is null without a key', () => {
  assert.equal(createPlaces({ fetcher: fakeFetcher(), key: '', quota: fakeQuota() }), null);
  assert.equal(createPlaces({ fetcher: fakeFetcher(), key: undefined, quota: fakeQuota() }), null);
  assert.equal(createEia({ fetcher: fakeFetcher(), key: '' }), null);
});

test('places parses fuel prices and ratings and spends one google quota', async () => {
  const f = fakeFetcher({ post: () => fixture('google-places-gas.json') });
  const q = fakeQuota();
  const out = await createPlaces({ fetcher: f, key: GKEY, quota: q }).alongRoute('_p~iF~ps|U_ulLnnqC', 'gas');
  assert.deepEqual(q.taken, ['google']);
  assert.equal(f.calls.length, 1);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], {
    name: "Buc-ee's Sweetwater", lat: 32.4701, lon: -100.4052, rating: 4.5, ratingCount: 12873,
    fuel: { regular: 2.599, midgrade: 2.899, premium: 3.199, diesel: 3.049, updatedAt: Date.parse('2026-12-01T14:05:00Z') },
  });
  assert.deepEqual(out[1].fuel, { regular: 2.699, updatedAt: Date.parse('2026-11-30T20:15:00Z') });
  assert.equal('fuel' in out[2], false);     // no pump prices published: no fuel key, never a zero
  assert.equal('rating' in out[2], false);
  assert.equal('ratingCount' in out[2], false);
  const c = f.calls[0];
  assert.equal(c.source, 'maps');
  assert.equal(c.url, 'https://places.googleapis.com/v1/places:searchText');
  assert.deepEqual(c.body, { textQuery: 'gas station', searchAlongRouteParameters: { polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC' } }, maxResultCount: 20 });
});

test('places reads restaurant ratings and asks for a restaurant', async () => {
  const f = fakeFetcher({ post: () => fixture('google-places-food.json') });
  const out = await createPlaces({ fetcher: f, key: GKEY, quota: fakeQuota() }).alongRoute('abc', 'food');
  assert.equal(f.calls[0].body.textQuery, 'restaurant');
  assert.deepEqual(out.map(p => [p.name, p.rating, p.ratingCount]), [["Cooper's Old Time Pit Bar-B-Que", 4.6, 5120], ['Roadside Diner', 4.1, 388], ['New Taqueria', undefined, undefined]]);
  assert.ok(out.every(p => !('fuel' in p)));
});

test('places field mask header is exact', async () => {
  const f = fakeFetcher({ post: () => ({ places: [] }) });
  assert.deepEqual(await createPlaces({ fetcher: f, key: GKEY, quota: fakeQuota() }).alongRoute('abc', 'gas'), []);
  const { opts } = f.calls[0];
  assert.equal(opts.headers['X-Goog-FieldMask'], 'places.displayName,places.location,places.rating,places.userRatingCount,places.fuelOptions,places.currentOpeningHours.openNow');
  assert.equal(opts.headers['X-Goog-Api-Key'], GKEY);
  assert.ok(opts.ttlMs > 0);
  assert.ok(!f.calls[0].url.includes(GKEY));   // the key rides in a header, never in the URL
});

test('places over its quota fails with QUOTA and makes no request', async () => {
  const f = fakeFetcher({ post: () => ({ places: [] }) });
  await assert.rejects(createPlaces({ fetcher: f, key: GKEY, quota: fakeQuota(false) }).alongRoute('abc', 'gas'), e => e.code === 'QUOTA');
  assert.equal(f.calls.length, 0);
});

test('places maps provider errors to a code and never leaks the key', async () => {
  const mk = err => createPlaces({ fetcher: fakeFetcher({ post: () => { throw err; } }), key: GKEY, quota: fakeQuota() });
  await assert.rejects(mk(httpError(403, 'places.googleapis.com')).alongRoute('abc', 'gas'), e => e.code === 'KEY' && !e.message.includes(GKEY));
  await assert.rejects(mk(httpError(429, 'places.googleapis.com')).alongRoute('abc', 'gas'), e => e.code === 'QUOTA');
  await assert.rejects(mk(new Error(`socket hang up ${GKEY}`)).alongRoute('abc', 'gas'), e => /socket hang up/.test(e.message) && !e.message.includes(GKEY));
  await assert.rejects(createPlaces({ fetcher: fakeFetcher(), key: GKEY, quota: fakeQuota() }).alongRoute('abc', 'hotel'), /gas|food/);
  await assert.rejects(createPlaces({ fetcher: fakeFetcher(), key: GKEY, quota: fakeQuota() }).alongRoute('', 'gas'), /polyline/);
});

// ---------------------------------------------------------------- EIA

const eiaRow = (duoarea, name, value) => ({ response: { data: [{ period: '2026-11-30', duoarea, 'area-name': name, product: 'EPMR', value, units: '$/GAL' }] } });

test('eia reads the Texas regular price and caches it for a day', async () => {
  const f = fakeFetcher({ get: () => fixture('eia-texas-regular.json') });
  const r = await createEia({ fetcher: f, key: EKEY }).price({ state: 'TX', grade: 'regular' });
  assert.deepEqual(r, { usdPerGal: 2.815, area: 'Texas', week: '2026-11-30' });
  const { url, source, opts } = f.calls[0];
  assert.equal(source, 'maps');
  assert.equal(opts.ttlMs, 24 * 3600 * 1000);
  assert.equal(opts.disk, false);              // the key is in the URL: never written to the disk cache
  assert.match(url, /^https:\/\/api\.eia\.gov\/v2\/petroleum\/pri\/gnd\/data\/\?/);
  assert.match(url, /frequency=weekly/);
  assert.match(url, /facets\[duoarea\]\[\]=STX/);
  assert.match(url, /facets\[product\]\[\]=EPMR/);
  assert.match(url, /sort\[0\]\[direction\]=desc/);
  assert.match(url, /length=1/);
});

test('eia falls back from state to PADD to US', async () => {
  const asked = [];
  const f = fakeFetcher({ get: url => {
    const area = /facets\[duoarea\]\[\]=([A-Z0-9]+)/.exec(url)[1];
    asked.push(area);
    return area === 'NUS' ? eiaRow('NUS', 'U.S.', '3.011') : { response: { data: [] } };
  } });
  const r = await createEia({ fetcher: f, key: EKEY }).price({ state: 'TX', grade: 'diesel' });
  assert.deepEqual(asked, ['STX', 'R30', 'NUS']);
  assert.deepEqual(r, { usdPerGal: 3.011, area: 'U.S.', week: '2026-11-30' });
  assert.match(f.calls[0].url, /facets\[product\]\[\]=EPD2D/);
});

test('eia stops at the PADD when the state has no series and rejects bad input', async () => {
  const f = fakeFetcher({ get: url => (url.includes('=R30') ? eiaRow('R30', 'PADD 3', 2.9) : { response: { data: [] } }) });
  assert.equal((await createEia({ fetcher: f, key: EKEY }).price({ state: 'TX', grade: 'regular' })).area, 'PADD 3');
  assert.equal(f.calls.length, 2);
  await assert.rejects(createEia({ fetcher: fakeFetcher(), key: EKEY }).price({ state: 'TX', grade: 'rocket' }), /grade/);
  await assert.rejects(createEia({ fetcher: fakeFetcher({ get: () => ({ response: { data: [] } }) }), key: EKEY }).price({ grade: 'regular' }), e => e.code === 'NO_DATA');
});

test('eia never leaks its key in an error', async () => {
  const mk = err => createEia({ fetcher: fakeFetcher({ get: () => { throw err; } }), key: EKEY });
  await assert.rejects(mk(httpError(403, 'api.eia.gov')).price({ grade: 'regular' }), e => e.code === 'KEY' && !e.message.includes(EKEY));
  await assert.rejects(mk(new Error(`timeout fetching https://api.eia.gov/v2/x?api_key=${EKEY}`)).price({ grade: 'regular' }), e => !e.message.includes(EKEY));
});

// ---------------------------------------------------------------- weather along the route

const OM_POINTS = [{ lat: 32.45, lon: -99.75 }, { lat: 32.55, lon: -98.25 }, { lat: 32.78, lon: -96.8 }];

test('weatherAlong makes one request for many points and picks the nearest hour', async () => {
  const f = fakeFetcher({ get: () => fixture('open-meteo-multi.json') });
  const samples = [
    { ...OM_POINTS[0], at: T0 + 20 * MIN },        // nearest hour: T0
    { ...OM_POINTS[1], at: T0 + 100 * MIN },       // 1 h 40: nearest is T0 + 2 h
    { ...OM_POINTS[2], at: T0 + 80 * MIN },        // 1 h 20: nearest is T0 + 1 h
  ];
  const out = await weatherAlong(f, samples, 'F');
  assert.equal(f.calls.length, 1);
  const { url, source } = f.calls[0];
  assert.equal(source, 'weather');
  assert.match(url, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
  assert.match(url, /latitude=32\.45,32\.55,32\.78/);
  assert.match(url, /longitude=-99\.75,-98\.25,-96\.8/);
  assert.match(url, /hourly=temperature_2m,precipitation_probability,weather_code,wind_gusts_10m,visibility/);
  assert.match(url, /timezone=auto/);
  assert.match(url, /timeformat=unixtime/);
  assert.match(url, /temperature_unit=fahrenheit/);
  assert.match(url, /wind_speed_unit=mph/);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { lat: 32.45, lon: -99.75, at: T0 + 20 * MIN, tz: 'America/Chicago', tempF: 48, precipProb: 5, code: 1, gustMph: 14, visibilityMi: 15, words: 'mostly clear', severe: false, stale: false, ageMs: 0 });
  assert.equal(out[1].code, 95);
  assert.equal(out[1].tempF, 54);
  assert.equal(out[1].words, 'thunderstorm');
  assert.equal(out[2].code, 66);
  assert.equal(out[2].tempF, 32);
});

test('weatherAlong handles a single-location answer (one object, not an array)', async () => {
  const f = fakeFetcher({ get: () => fixture('open-meteo-multi.json')[0] });
  const out = await weatherAlong(f, [{ ...OM_POINTS[0], at: T0 + 3 * 3600000 }], 'F');
  assert.equal(out.length, 1);
  assert.equal(out[0].code, 3);
  assert.equal(out[0].tz, 'America/Chicago');
});

test('weatherAlong flags thunder, ice, gusts and fog as severe', async () => {
  const row = (code, gust, vis) => ({
    timezone: 'America/Chicago',
    hourly: { time: [T0 / 1000], temperature_2m: [40], precipitation_probability: [10], weather_code: [code], wind_gusts_10m: [gust], visibility: [vis] },
  });
  const cases = [
    [95, 10, 20000, true], [99, 10, 20000, true],     // thunder
    [66, 10, 20000, true], [67, 10, 20000, true], [71, 10, 20000, true], [75, 10, 20000, true], [77, 10, 20000, true],   // freezing rain, snow
    [3, 45, 20000, true], [3, 44.4, 20000, false],     // gusts (45 mph rounds to 45 and counts)
    [45, 10, 1000, true], [3, 10, 1609.344, false],    // visibility under one mile (1000 m = 0.62 mi)
    [63, 10, 20000, false], [61, 10, 20000, false], [3, 10, 20000, false], [65, 10, 20000, false],   // plain rain is not severe
  ];
  for (const [code, gust, vis, severe] of cases) {
    const f = fakeFetcher({ get: () => row(code, gust, vis) });
    const [r] = await weatherAlong(f, [{ lat: 32, lon: -99, at: T0 }], 'F');
    assert.equal(r.severe, severe, `code ${code}, gust ${gust}, vis ${vis}`);
  }
});

test('weatherAlong does not invent weather when the forecast does not cover the time', async () => {
  const f = fakeFetcher({ get: () => fixture('open-meteo-multi.json') });
  const out = await weatherAlong(f, OM_POINTS.map(p => ({ ...p, at: T0 + 48 * 3600000 })), 'F');
  const r = out[0];
  assert.equal(r.tempF, null);
  assert.equal(r.code, null);
  assert.equal(r.words, null);
  assert.equal(r.severe, false);
  assert.equal(r.tz, 'America/Chicago');
});

test('weatherAlong adds Celsius when asked, rejects a mismatched answer and skips an empty request', async () => {
  const f = fakeFetcher({ get: () => fixture('open-meteo-multi.json') });
  const all = OM_POINTS.map(p => ({ ...p, at: T0 }));
  const c = await weatherAlong(f, all, 'C');
  assert.equal(c[0].tempF, 48);
  assert.equal(c[0].tempC, 9);
  assert.equal('tempC' in (await weatherAlong(f, all, 'F'))[0], false);
  await assert.rejects(weatherAlong(f, all.slice(0, 2), 'F'), /did not match/);
  assert.deepEqual(await weatherAlong(f, [], 'F'), []);
  assert.equal(f.calls.length, 3);   // the empty call made no request
});

// ---------------------------------------------------------------- NWS alerts along the route

const alertDoc = (...props) => ({ features: props.map(p => ({ geometry: null, properties: p })) });

test('alertsAlong dedupes and caps at 8 points', async () => {
  const doc = fixture('nws-alerts-point.json');
  const f = fakeFetcher({ get: () => doc });
  const samples = Array.from({ length: 30 }, (_, i) => ({ lat: 32 + i * 0.01, lon: -99 + i * 0.05, km: i * 20 }));
  const out = await alertsAlong(f, samples);
  assert.equal(f.calls.length, 8);
  assert.ok(f.calls.every(c => c.source === 'weather' && c.url.startsWith('https://api.weather.gov/alerts/active?point=')));
  // First and last sample are both visited, the rest evenly spaced.
  assert.match(f.calls[0].url, /point=32,-99$/);
  assert.match(f.calls[7].url, /point=32\.29,-97\.55$/);
  assert.equal(out.length, 2);     // the same two alerts at every point: two entries, not sixteen
  assert.deepEqual(out.map(a => a.event), ['Dense Fog Advisory', 'Wind Advisory']);
  assert.deepEqual(Object.keys(out[0]).sort(), ['event', 'headline', 'km', 'severity', 'stale']);
  assert.equal(out[0].km, 0);      // first seen at the start of the route
});

test('alertsAlong records where each alert is first seen and keeps different headlines', async () => {
  const f = fakeFetcher({ get: url => {
    const lon = Number(/,(-?[\d.]+)$/.exec(url)[1]);
    return lon < -98 ? alertDoc({ event: 'Flood Watch', severity: 'Moderate', headline: 'Flood Watch A' })
      : alertDoc({ event: 'Flood Watch', severity: 'Moderate', headline: 'Flood Watch B' }, { event: 'Flood Watch', severity: 'Moderate', headline: 'Flood Watch A' });
  } });
  const samples = [{ lat: 32, lon: -99, km: 0 }, { lat: 32, lon: -98, km: 100 }, { lat: 32, lon: -97, km: 200 }];
  const out = await alertsAlong(f, samples);
  assert.deepEqual(out.map(a => [a.headline, a.km]), [['Flood Watch A', 0], ['Flood Watch B', 100]]);
});

test('alertsAlong survives one failed point but not all of them', async () => {
  let n = 0;
  const some = fakeFetcher({ get: () => { if (n++ === 1) throw new Error('HTTP 500 from api.weather.gov'); return fixture('nws-alerts-point.json'); } });
  const samples = [{ lat: 32, lon: -99, km: 0 }, { lat: 32, lon: -98, km: 50 }, { lat: 32, lon: -97, km: 100 }];
  assert.equal((await alertsAlong(some, samples)).length, 2);
  const none = fakeFetcher({ get: () => { throw new Error('HTTP 500 from api.weather.gov'); } });
  await assert.rejects(alertsAlong(none, samples), /500/);
  assert.deepEqual(await alertsAlong(fakeFetcher(), []), []);
});

// ---------------------------------------------------------------- privacy and freshness

test('weather and alert requests stay out of the fetcher disk cache (the first point can be the home address)', async () => {
  const w = fakeFetcher({ get: () => fixture('open-meteo-multi.json') });
  await weatherAlong(w, OM_POINTS.map(p => ({ ...p, at: T0 })), 'F');
  assert.equal(w.calls[0].opts.disk, false);
  const a = fakeFetcher({ get: () => fixture('nws-alerts-point.json') });
  await alertsAlong(a, [{ lat: 32, lon: -99, km: 0 }, { lat: 32.5, lon: -98, km: 80 }]);
  assert.equal(a.calls.length, 2);
  assert.ok(a.calls.every(c => c.opts.disk === false && c.opts.ttlMs > 0 && c.opts.headers.Accept === 'application/geo+json'));   // the caller's own options survive
});

test('weatherAlong and alertsAlong say when the answer came from an old copy', async () => {
  const w = fakeFetcher({ get: () => fixture('open-meteo-multi.json'), stale: true, ageMs: 7200000 });
  const out = await weatherAlong(w, OM_POINTS.map(p => ({ ...p, at: T0 })), 'F');
  assert.ok(out.every(r => r.stale === true && r.ageMs === 7200000));
  const a = fakeFetcher({ get: () => fixture('nws-alerts-point.json'), stale: true, ageMs: 600000 });
  const alerts = await alertsAlong(a, [{ lat: 32, lon: -99, km: 0 }]);
  assert.equal(alerts.stale, true);
  assert.equal(alerts.ageMs, 600000);
  assert.ok(alerts.every(x => x.stale === true));
  const fresh = await alertsAlong(fakeFetcher({ get: () => fixture('nws-alerts-point.json') }), [{ lat: 32, lon: -99, km: 0 }]);
  assert.equal(fresh.stale, false);
  assert.equal((await alertsAlong(fakeFetcher(), [])).length, 0);
});

test('weatherAlong skips a sample whose time is not a time and keeps the rest', async () => {
  const f = fakeFetcher({ get: () => [fixture('open-meteo-multi.json')[0], fixture('open-meteo-multi.json')[2]] });
  const out = await weatherAlong(f, [{ ...OM_POINTS[0], at: T0 }, { ...OM_POINTS[1], at: 'soon' }, { ...OM_POINTS[2], at: T0 + 80 * MIN }], 'F');
  assert.equal(f.calls.length, 1);
  assert.doesNotMatch(f.calls[0].url, /NaN/);
  assert.match(f.calls[0].url, /latitude=32.45,32.78&longitude=-99.75,-96.8/);   // the bad sample is not asked about
  assert.equal(out.length, 3);
  assert.equal(out[0].code, 1);
  assert.deepEqual([out[1].tempF, out[1].code, out[1].words, out[1].tz, out[1].severe, out[1].lat], [null, null, null, null, false, 32.55]);
  assert.equal(out[2].code, 66);
  const none = fakeFetcher({ get: () => { throw new Error('should not be called'); } });
  const all = await weatherAlong(none, [{ ...OM_POINTS[0], at: undefined }, { ...OM_POINTS[1], at: NaN }], 'F');
  assert.equal(none.calls.length, 0);
  assert.deepEqual(all.map(r => r.code), [null, null]);
});

// ---------------------------------------------------------------- Foursquare (food ratings when Google is missing or refused)

const FKEY = 'FSQ-TESTKEY-0123456789';
const LINE = Array.from({ length: 41 }, (_, i) => ({ lat: 32.5 + i * 0.01, lon: -99.5 + i * 0.02 }));   // already minus the first 5 km

test('foursquare is null without a key, asks nothing for gas, and searches three spots for food', async () => {
  assert.equal(createFoursquare({ fetcher: fakeFetcher(), key: '', quota: fakeQuota() }), null);
  const f = fakeFetcher({ get: url => ({ results: [
    { fsq_place_id: 'a', name: 'Taco Stop', latitude: 32.6, longitude: -99.3, rating: 8.6 },
    { fsq_place_id: 'b', name: 'No Rating Diner', latitude: 32.61, longitude: -99.31 },
    { fsq_place_id: 'c', name: 'Bad', latitude: null, longitude: 1 },
  ] }) });
  const q = fakeQuota();
  const fsq = createFoursquare({ fetcher: f, key: FKEY, quota: q });
  assert.deepEqual(await fsq.alongRoute('enc', 'gas', LINE), []);
  assert.equal(f.calls.length, 0);
  const out = await fsq.alongRoute('enc', 'food', LINE);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(q.taken, ['foursquare', 'foursquare', 'foursquare']);
  assert.deepEqual(out, [{ name: 'Taco Stop', lat: 32.6, lon: -99.3, rating: 4.3 }, { name: 'No Rating Diner', lat: 32.61, lon: -99.31 }]);   // 0-10 halved; deduped
  for (const c of f.calls) {
    assert.match(c.url, /^https:\/\/places-api\.foursquare\.com\/places\/search\?query=restaurant&ll=/);
    assert.equal(c.url.includes(FKEY), false);   // the key rides in a header only
    assert.equal(c.opts.headers.Authorization, `Bearer ${FKEY}`);
    assert.ok(c.opts.headers['X-Places-Api-Version']);
    assert.equal(c.opts.disk, false);
  }
  // the spots come from the line it was given, never its first point (that end is nearest home)
  assert.equal(f.calls.some(c => c.url.includes(`ll=${LINE[0].lat.toFixed(4)},`)), false);
});

test('foursquare errors: a refusal is KEY without the key, over quota makes no request', async () => {
  await assert.rejects(createFoursquare({ fetcher: fakeFetcher({ get: () => { throw httpError(401, 'places-api.foursquare.com'); } }), key: FKEY, quota: fakeQuota() }).alongRoute('e', 'food', LINE), e => e.code === 'KEY' && !e.message.includes(FKEY));
  const f = fakeFetcher({ get: () => ({ results: [] }) });
  await assert.rejects(createFoursquare({ fetcher: f, key: FKEY, quota: fakeQuota(false) }).alongRoute('e', 'food', LINE), e => e.code === 'QUOTA');
  assert.equal(f.calls.length, 0);
});

test('eitherPlaces: Google first, Foursquare when Google is refused or out of quota, other errors pass through', async () => {
  const fsq = { alongRoute: async () => [{ name: 'F', lat: 1, lon: 1 }] };
  const g = code => ({ alongRoute: async () => { throw Object.assign(new Error('x'), { code }); } });
  assert.deepEqual(await eitherPlaces(g('KEY'), fsq).alongRoute('e', 'food', LINE), [{ name: 'F', lat: 1, lon: 1 }]);
  assert.deepEqual(await eitherPlaces(g('QUOTA'), fsq).alongRoute('e', 'food', LINE), [{ name: 'F', lat: 1, lon: 1 }]);
  await assert.rejects(eitherPlaces(g('ETIMEDOUT'), fsq).alongRoute('e', 'food', LINE), e => e.code === 'ETIMEDOUT');
  assert.deepEqual(await eitherPlaces({ alongRoute: async () => [{ name: 'G', lat: 2, lon: 2 }] }, fsq).alongRoute('e', 'food', LINE), [{ name: 'G', lat: 2, lon: 2 }]);
  assert.equal(eitherPlaces(null, fsq), fsq);
  assert.equal(eitherPlaces(null, null), null);
});
