const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createVehicleLookup } = require('../src/core/trips/providers/vehicle');

const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'trips', name), 'utf8'));
const VIN = '1HGCV1F34KA000000';
const DAY = 24 * 3600 * 1000;

// A fetcher that never touches the network: it records every call and answers with what the test hands it.
function fakeFetcher(get) {
  const calls = [];
  return {
    calls,
    getJson: async (source, url, opts) => { calls.push({ source, url, opts }); return { data: await get(url), cached: false, ageMs: 0 }; },
  };
}
function fakeWeb(results) {
  const queries = [];
  return { queries, search: async q => { queries.push(q); return results; } };
}
const hit = (url, snippet, title = 'Specs') => ({ title, url, host: new URL(url).hostname, snippet });
const lookup = (web, fetcher = fakeFetcher(() => ({}))) => createVehicleLookup({ fetcher, web });

test('models returns each trim with EPA mpg and fuel grade', async () => {
  const f = fakeFetcher(url => {
    if (url.includes('/menu/options')) return fixture('epa-options-accord-2019.json');
    const id = url.match(/\/vehicle\/(\d+)$/)[1];
    const v = fixture('epa-vehicle-40640.json');
    if (id === '40641') return { ...v, id: 40641, city08: 26, highway08: 35, comb08: 29 };
    if (id === '40642') return { ...v, id: 40642, fuelType1: 'Premium Gasoline', city08: 22, highway08: 32, comb08: 26 };
    return v;
  });
  const r = await lookup(fakeWeb([]), f).models({ year: 2019, make: 'Honda', model: 'Accord' });
  assert.deepEqual(r, [
    { epaId: '40640', label: 'Auto (AV-S10), 4 cyl, 1.5 L, Turbo', cityMpg: 30, hwyMpg: 38, combMpg: 33, fuelGrade: 'regular' },
    { epaId: '40641', label: 'Manual 6-spd, 4 cyl, 1.5 L, Turbo', cityMpg: 26, hwyMpg: 35, combMpg: 29, fuelGrade: 'regular' },
    { epaId: '40642', label: 'Auto (S10), 4 cyl, 2.0 L, Turbo', cityMpg: 22, hwyMpg: 32, combMpg: 26, fuelGrade: 'premium' },
  ]);
  const first = f.calls[0];
  assert.equal(first.source, 'maps');
  assert.equal(first.url, 'https://www.fueleconomy.gov/ws/rest/vehicle/menu/options?year=2019&make=Honda&model=Accord');
  assert.equal(first.opts.headers.Accept, 'application/json');
  assert.equal(first.opts.ttlMs, DAY);
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.slice(1).every(c => /^https:\/\/www\.fueleconomy\.gov\/ws\/rest\/vehicle\/\d+$/.test(c.url) && c.opts.headers.Accept === 'application/json' && c.opts.ttlMs === DAY));
});

test('models handles a single trim (object, not array), no trims, and every fuel grade', async () => {
  const vehicle = fuelType1 => ({ ...fixture('epa-vehicle-40640.json'), fuelType1 });
  const one = fakeFetcher(url => url.includes('/menu/options') ? { menuItem: { text: 'Auto, 4 cyl', value: '7' } } : vehicle('Midgrade Gasoline'));
  const r = await lookup(fakeWeb([]), one).models({ year: 2019, make: 'Honda', model: 'Accord' });
  assert.equal(r.length, 1);
  assert.equal(r[0].epaId, '7');
  assert.equal(r[0].fuelGrade, 'midgrade');

  for (const empty of [{ menuItem: [] }, { menuItem: '' }, '', {}]) {
    assert.deepEqual(await lookup(fakeWeb([]), fakeFetcher(() => empty)).models({ year: 2019, make: 'Honda', model: 'Nope' }), []);
  }

  const grades = { 'Regular Gasoline': 'regular', 'Premium Gasoline': 'premium', Diesel: 'diesel', Electricity: 'other', 'Natural Gas': 'other', '': 'other' };
  for (const [fuel, grade] of Object.entries(grades)) {
    const f = fakeFetcher(url => url.includes('/menu/options') ? { menuItem: { text: 'x', value: '1' } } : vehicle(fuel));
    assert.equal((await lookup(fakeWeb([]), f).models({ year: 2019, make: 'A', model: 'B' }))[0].fuelGrade, grade, fuel);
  }
});

test('models refuses a bad year, make or model before any request', async () => {
  const f = fakeFetcher(() => { throw new Error('must not be called'); });
  const v = lookup(fakeWeb([]), f);
  for (const bad of [{ year: 1900, make: 'Honda', model: 'Accord' }, { year: 'abc', make: 'Honda', model: 'Accord' }, { year: 2019, make: '', model: 'Accord' }, { year: 2019, make: 'Honda', model: '  ' }]) {
    await assert.rejects(() => v.models(bad), { code: 'INVALID' });
  }
  assert.equal(f.calls.length, 0);
});

test('decodeVin returns year make model trim', async () => {
  const f = fakeFetcher(() => fixture('vpic-decode.json'));
  const r = await lookup(fakeWeb([]), f).decodeVin(VIN.toLowerCase());
  assert.deepEqual(r, { year: 2019, make: 'HONDA', model: 'Accord', trim: 'Sport', engine: '1.5 L, 4 cyl' });
  assert.equal(f.calls[0].url, `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${VIN}?format=json`);
  assert.equal(f.calls[0].source, 'maps');
  assert.equal(f.calls[0].opts.ttlMs, DAY);
  assert.equal(f.calls[0].opts.disk, false);   // a VIN names one car: it stays out of the disk cache
});

test('decodeVin says so when the VIN decodes to nothing', async () => {
  const f = fakeFetcher(() => ({ Results: [{ ModelYear: '', Make: '', Model: '', Trim: '', ErrorCode: '7', ErrorText: '7 - Manufacturer is not registered' }] }));
  await assert.rejects(() => lookup(fakeWeb([]), f).decodeVin(VIN), { code: 'NOT_FOUND' });
});

test('invalid VIN (not 17 chars, or I/O/Q) is refused before any request', async () => {
  const f = fakeFetcher(() => { throw new Error('must not be called'); });
  const v = lookup(fakeWeb([]), f);
  for (const bad of ['', '1HGCV1F34KA00000', '1HGCV1F34KA0000000', '1HGCV1F34KA00000I', '1HGCV1F34KA00000O', 'QHGCV1F34KA000000', '1HGCV1F34KA00000!', null, 12345678901234567]) {
    await assert.rejects(() => v.decodeVin(bad), { code: 'INVALID' }, String(bad));
  }
  assert.equal(f.calls.length, 0);
});

test('tankSize needs two agreeing results', async () => {
  const web = fakeWeb(fixture('ddg-tank-results.json'));
  assert.deepEqual(await lookup(web).tankSize('2019 Honda Accord'), { gallons: 14.8, sourceUrl: 'https://www.example-cars.test/2019-honda-accord/specs' });
  assert.deepEqual(web.queries, ['2019 Honda Accord fuel tank capacity gallons']);

  const alone = fakeWeb([hit('https://a.test/x', 'Fuel tank holds 14.8 gallons'), hit('https://b.test/y', 'No numbers here')]);
  assert.equal(await lookup(alone).tankSize('2019 Honda Accord'), null);

  const disagree = fakeWeb([hit('https://a.test/x', 'Fuel tank: 14.8 gallons'), hit('https://b.test/y', 'Fuel tank: 17.2 gallons')]);
  assert.equal(await lookup(disagree).tankSize('2019 Honda Accord'), null);
});

test('tankSize accepts values within 0.5 gal and not beyond', async () => {
  const mk = (a, b) => lookup(fakeWeb([hit('https://a.test/x', `Fuel tank ${a} gal`), hit('https://b.test/y', `Fuel tank ${b} gallons`)]));
  assert.equal((await mk('18.0', '18.5').tankSize('2020 Ford Edge')).gallons, 18);
  assert.equal(await mk('18.0', '18.6').tankSize('2020 Ford Edge'), null);
});

test('tankSize ignores numbers outside 5-60', async () => {
  const web = fakeWeb([hit('https://a.test/x', 'fuel reserve 2 gal'), hit('https://b.test/y', 'fuel reserve 2 gallons'), hit('https://c.test/z', 'a tank of 75 gallons'), hit('https://d.test/w', 'a tank of 75 gallons')]);
  assert.equal(await lookup(web).tankSize('2019 Honda Accord'), null);
});

test('tankSize counts one page once, and returns null when search is refused or finds nothing', async () => {
  const same = fakeWeb([hit('https://a.test/x', 'Fuel tank 14.8 gallons or 14.8 gal'), hit('https://a.test/x#specs', 'Fuel tank 14.8 gallons')]);
  assert.equal(await lookup(same).tankSize('2019 Honda Accord'), null);

  const refused = { search: async () => { throw Object.assign(new Error('web search is switched off in settings'), { code: 'REFUSED' }); } };
  assert.equal(await lookup(refused).tankSize('2019 Honda Accord'), null);
  assert.equal(await lookup(fakeWeb([])).tankSize('2019 Honda Accord'), null);
});

test('tankSize ignores gallons that are not about the fuel tank', async () => {
  const web = fakeWeb([hit('https://a.test/x', 'Cargo space holds 15 gallons of liquid.'), hit('https://b.test/y', 'A sprayer with 15 gallons of mix.')]);
  assert.equal(await lookup(web).tankSize('2019 Honda Accord'), null);
  // the keyword must be in the same sentence as the number
  const apart = fakeWeb([hit('https://a.test/x', 'Fuel economy is great. Cargo holds 15 gallons.'), hit('https://b.test/y', 'The gas pedal is light. It holds 15 gallons of water.')]);
  assert.equal(await lookup(apart).tankSize('2019 Honda Accord'), null);
  const ok = fakeWeb([hit('https://a.test/x', 'Roomy. The tank holds 15 gallons.'), hit('https://b.test/y', 'Gas capacity is 15 gal.')]);
  assert.equal((await lookup(ok).tankSize('2019 Honda Accord')).gallons, 15);
});

test('tankSize needs a clean boundary before the number and reads the hyphenated form', async () => {
  const lead = fakeWeb([hit('https://a.test/x', 'Fuel tank 114.8 gal'), hit('https://b.test/y', 'Fuel tank 2019 gallons')]);
  assert.equal(await lookup(lead).tankSize('2019 Honda Accord'), null);
  const hyphen = fakeWeb([hit('https://a.test/x', 'It has a 14.8-gallon fuel tank'), hit('https://b.test/y', 'Fuel tank: 14.8 gallons')]);
  assert.equal((await lookup(hyphen).tankSize('2019 Honda Accord')).gallons, 14.8);
});

test('tankSize counts a page once across fragment, query and trailing slash, and skips a blank label', async () => {
  const same = fakeWeb([hit('https://www.a.test/x/', 'Fuel tank 14.8 gallons'), hit('https://a.test/x?ref=1#top', 'Fuel tank 14.8 gal')]);
  assert.equal(await lookup(same).tankSize('2019 Honda Accord'), null);
  const web = fakeWeb(fixture('ddg-tank-results.json'));
  assert.equal(await lookup(web).tankSize('   '), null);
  assert.deepEqual(web.queries, []);
});

test('models never invents an mpg: missing or zero figures are null, empty trims are dropped', async () => {
  const base = fixture('epa-vehicle-40640.json');
  const records = {
    1: { ...base, city08: null, highway08: '', comb08: 0 },            // no figures at all: dropped
    2: { ...base, city08: 30, highway08: undefined, comb08: 'n/a' },   // one real figure: kept, others null
    3: null,                                                           // empty record: dropped
    4: base,
  };
  const menu = { menuItem: [1, 2, 3, 4].map(i => ({ text: 'trim ' + i, value: String(i) })) };
  const f = fakeFetcher(url => url.includes('/menu/options') ? menu : records[url.match(/(\d+)$/)[1]]);
  const r = await lookup(fakeWeb([]), f).models({ year: 2019, make: 'Honda', model: 'Accord' });
  assert.deepEqual(r.map(t => t.epaId), ['2', '4']);
  assert.deepEqual([r[0].cityMpg, r[0].hwyMpg, r[0].combMpg], [30, null, null]);
  assert.deepEqual([r[1].cityMpg, r[1].hwyMpg, r[1].combMpg], [30, 38, 33]);
});

test('models keeps the other trims when one detail request fails, and throws when all fail', async () => {
  const menu = { menuItem: [{ text: 'a', value: '1' }, { text: 'b', value: '2' }] };
  const some = fakeFetcher(url => { if (url.endsWith('/1')) throw new Error('HTTP 500 from www.fueleconomy.gov'); return url.includes('/menu/') ? menu : fixture('epa-vehicle-40640.json'); });
  assert.deepEqual((await lookup(fakeWeb([]), some).models({ year: 2019, make: 'Honda', model: 'Accord' })).map(t => t.epaId), ['2']);
  const all = fakeFetcher(url => { if (url.includes('/menu/')) return menu; throw new Error('HTTP 500 from www.fueleconomy.gov'); });
  await assert.rejects(() => lookup(fakeWeb([]), all).models({ year: 2019, make: 'Honda', model: 'Accord' }), /HTTP 500/);
});

test('decodeVin treats a blank model year as not found', async () => {
  const f = fakeFetcher(() => ({ Results: [{ ModelYear: '', Make: 'HONDA', Model: 'Accord', ErrorCode: '0' }] }));
  await assert.rejects(() => lookup(fakeWeb([]), f).decodeVin(VIN), { code: 'NOT_FOUND' });
});
