const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { adapt, runQuery, createFollowUp, haversineMi, bboxOfCircle, matchesBbox, pointInArea, shipClassOf } = require('../src/core/globe/query');
const { lookupOutline, resolveArea } = require('../src/core/globe/area');

const fx = n => JSON.parse(JSON.stringify(require(path.join(__dirname, 'fixtures', 'globe', n + '.json'))));
const WORLD = { type: 'world' };
const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
const ids = r => r.items.map(i => i.id);
const outline = name => { const r = lookupOutline(name); assert.ok(r && r.area, `no outline for ${name}`); return r.area; };
function run(layer, body, q) {
  const a = adapt(layer, body);
  return runQuery(a.records, { layer, area: WORLD, op: 'list', limit: 10, ...q }, a.ctx);
}
const DALLAS = { lat: 32.7767, lon: -96.797 };

// ---- adapt: what the engine reads ----

test('adapt: reads the bridge body without copying rows; normalises the destination table once', () => {
  const f = fx('flights'), s = fx('ships');
  const af = adapt('flights', f), as = adapt('ships', s);
  assert.equal(af.records, f.planes, 'the raw row array, not a copy');
  assert.equal(as.records, s.ships);
  assert.equal(af.ageMs, 101620);
  assert.equal(af.source, 'flights');
  assert.equal(af.capped, false);
  assert.deepEqual(as.ctx.dests[0], { name: 'HOUSTON', locode: null });
  assert.deepEqual(as.ctx.dests[1], { name: null, locode: 'USHOU' });
  assert.equal(as.ctx.dests[2], null, 'FOR ORDERS is no destination');
  assert.deepEqual(as.ctx.dests[3], { name: 'HOUSTON', locode: null }, 'a route keeps its last leg');
  assert.deepEqual([...af.ctx.unavailable], ['military'], 'a body with emergencies can answer squawk; with no mil key it cannot answer military');
  assert.equal(as.ctx.unavailable.size, 0);
  assert.equal(adapt('ships', s).unavailable.size, 0);
});

test('adapt: a bridge without emergencies or dests makes those fields unavailable', () => {
  const f = fx('flights'); delete f.emergencies;
  const s = fx('ships'); delete s.dests;
  assert.ok(adapt('flights', f).unavailable.has('squawk'));
  assert.ok(adapt('ships', s).unavailable.has('destination'));
  assert.ok(adapt('ships', s).unavailable.has('flag'));
  assert.ok(!adapt('ships', s).unavailable.has('shipClass'));
  assert.ok(adapt('flights', f).ctx.unavailable.has('squawk'), 'the engine reads it from ctx');
});

test('adapt: the caps say a count is a lower bound', () => {
  const f = fx('flights'); f.count = 12000;
  assert.equal(adapt('flights', f).capped, true);
  f.count = 11999; assert.equal(adapt('flights', f).capped, false);
  const s = fx('ships'); s.count = 20000;
  assert.equal(adapt('ships', s).capped, true);
  s.count = 19999; assert.equal(adapt('ships', s).capped, false);
});

test('adapt: world layers; fires join NIFC and EONET; age comes from the source stamp', () => {
  const w = fx('world');
  const q = adapt('quakes', w), fi = adapt('fires', w), d = adapt('disasters', w);
  assert.equal(q.records.length, 5);
  assert.equal(fi.records.length, 5, 'four NIFC rows and one EONET row');
  assert.equal(d.records.length, 3);
  assert.equal(q.ageMs, w.t - w.sources.quakes.at);
  assert.equal(d.source, 'gdacs');
  assert.equal(fi.source, 'fires');
  const w2 = fx('world'); w2.quakes = null; w2.fires = null; w2.gdacs = null;
  assert.deepEqual(adapt('quakes', w2).records, []);
  assert.deepEqual(adapt('fires', w2).records, []);
  assert.deepEqual(adapt('disasters', w2).records, []);
  assert.throws(() => adapt('lightning', w), /layer/);
});

// ---- manifest conversions ----

test('flights: feet, knots, callsign, airline prefix; altM 0 and gs 0 are null', () => {
  const r = run('flights', fx('flights'), { where: [{ field: 'callsign', op: 'prefix', value: '' }] });
  assert.equal(r.total, 14, 'every plane with a callsign (a null callsign never matches)');
  const all = run('flights', fx('flights'), { area: outline('Texas'), limit: 10 });
  const by = id => all.items.find(i => i.id === id);
  near(by('a00001').altitudeFt, 38000, 1);
  near(by('a00001').speedKt, 452, 0.5);
  assert.equal(by('a00001').callsign, 'UAL123');
  assert.equal(by('a00001').airlinePrefix, 'UAL');
  near(by('a00001').lat, 32.9, 1e-9);
  assert.equal(by('a00004').callsign, 'N123AB');
  assert.equal(by('a00004').airlinePrefix, null, 'general aviation has no airline prefix');
  assert.equal(by('a00005').callsign, null, 'an empty callsign is none');
  assert.equal(by('a00005').airlinePrefix, null);
  assert.equal(by('a00010').altitudeFt, null, 'altM 0 means no altitude reported, not sea level');
  assert.equal(by('a00011').speedKt, null, 'gs 0 is null');
  assert.equal(by('a00011').altitudeFt > 39000, true);
});

test('ships: class, knots, name, destination, flag; type 0 is null', () => {
  const r = run('ships', fx('ships'), {});
  const by = id => r.items.find(i => i.id === id);
  assert.equal(r.items.length, 9, 'limit 10 caps the list; there are nine ships');
  assert.equal(by('366000001').shipClass, 'cargo');
  assert.equal(by('366000002').shipClass, 'tanker');
  assert.equal(by('311000004').shipClass, 'passenger');
  assert.equal(by('351000005').shipClass, 'tug');
  assert.equal(by('538000003').shipClass, null, 'type 0 is "no static report heard yet"');
  assert.equal(by('538000003').name, null, 'an empty name is none');
  assert.equal(by('366000001').name, 'MAERSK TEXAS');
  near(by('366000001').speedKt, 7.7 / 0.514444, 1e-6);
  assert.equal(by('538000003').speedKt, 0, 'speed 0 is kept as 0');
  assert.equal(by('366000001').destination, 'HOUSTON');
  assert.equal(by('366000002').destination, 'USHOU');
  assert.equal(by('311000004').destination, null, 'FOR ORDERS');
  assert.equal(by('538000003').destination, null, 'index 0 is none heard');
  assert.equal(by('366000001').flag, 'US');
  assert.equal(by('520000009').flag, null, 'an unknown flag is null');
});

test('shipClassOf pins the bridge mapping on ten codes (keep in step with tools/ships-bridge.js classify)', () => {
  const want = { 71: 'cargo', 79: 'cargo', 81: 'tanker', 69: 'passenger', 30: 'fishing', 31: 'tug', 52: 'tug', 35: 'military', 55: 'military', 36: 'pleasure', 37: 'pleasure', 99: 'other', 10: 'other', 45: 'other', 50: 'other', 0: null };
  for (const [code, cls] of Object.entries(want)) assert.equal(shipClassOf(+code), cls, `type ${code}`);
  assert.equal(shipClassOf(undefined), null);
  assert.equal(shipClassOf(null), null);
});

test('quakes, fires and disasters', () => {
  const w = fx('world');
  const q = run('quakes', w, { sort: { field: 'mag', dir: 'desc' }, limit: 1 });
  assert.equal(q.items[0].id, 'us6000uaaa'); assert.equal(q.items[0].mag, 6.1);
  near(q.items[0].ageMin, 1820, 1e-6);
  assert.match(q.items[0].place, /Hachinohe/);
  assert.equal(run('quakes', w, { op: 'count', where: [{ field: 'ageMin', op: 'lt', value: 24 * 60 }] }).total, 3);
  assert.equal(run('quakes', w, { op: 'count', where: [{ field: 'mag', op: 'gt', value: 5 }] }).total, 2);
  assert.equal(run('quakes', w, { op: 'count', where: [{ field: 'mag', op: 'gt', value: 5.2 }] }).total, 1, 'gt is strict');
  assert.equal(run('quakes', w, { op: 'count', where: [{ field: 'mag', op: 'between', value: [4.9, 5.2] }] }).total, 2, 'between is inclusive');

  const f = run('fires', w, { op: 'count', where: [{ field: 'acres', op: 'gt', value: 10000 }] });
  assert.equal(f.total, 2); assert.equal(f.inArea, 5);
  assert.equal(f.missing.acres, 1, 'No Size Fire has no acres');
  const c = run('fires', w, { op: 'count', where: [{ field: 'contained', op: 'lt', value: 100 }] });
  assert.equal(c.total, 3, 'null and EONET rows never match');
  assert.equal(c.missing.contained, 2, 'Dry Gulch and the EONET row');
  const fl = run('fires', w, { sort: { field: 'acres', dir: 'desc' }, limit: 2 });
  assert.deepEqual(ids(fl), ['2026-COCUX-001160', '2026-TXABC-000042']);
  assert.equal(fl.items[0].name, 'Aspen Acres'); assert.equal(fl.items[0].contained, 96);
  const eo = run('fires', w, { where: [{ field: 'acres', op: 'eq', value: 563 }] });
  assert.equal(eo.items[0].name, 'Bagley, Lafayette, Mississippi', 'the EONET title is its name');
  assert.equal(eo.items[0].contained, null, 'EONET has no containment');

  assert.equal(run('disasters', w, { op: 'count', where: [{ field: 'alertLevel', op: 'eq', value: 'RED' }] }).total, 1, 'case-insensitive');
  assert.equal(run('disasters', w, { op: 'count', where: [{ field: 'eventType', op: 'in', value: ['tc', 'eq'] }] }).total, 2);
  assert.equal(run('disasters', w, { op: 'count', where: [{ field: 'ageMin', op: 'lt', value: 1000 }] }).total, 1);
  const d = run('disasters', w, { sort: { field: 'ageMin', dir: 'asc' }, limit: 1 });
  assert.equal(d.items[0].id, 'TC:2'); assert.match(d.items[0].title, /Cyclone/);
});

// ---- FIELD_UNAVAILABLE and BAD_QUERY ----

test('FIELD_UNAVAILABLE for every absence in the spec, with no partial answer', () => {
  const f = fx('flights'), s = fx('ships');
  for (const field of ['verticalFpm', 'typeCode']) {
    const w = run('flights', f, { where: [{ field, op: 'gt', value: 1 }, { field: 'altitudeFt', op: 'gt', value: 1 }] });
    assert.equal(w.error, 'FIELD_UNAVAILABLE', field); assert.equal(w.field, field); assert.ok(w.reason.length > 5);
    assert.equal(w.total, undefined, 'no partial answer');
    assert.equal(w.items, undefined);
    assert.equal(run('flights', f, { sort: { field, dir: 'desc' } }).error, 'FIELD_UNAVAILABLE', `sort on ${field}`);
    assert.equal(run('flights', f, { op: 'max', field }).error, 'FIELD_UNAVAILABLE', `max on ${field}`);
  }
  assert.match(run('flights', f, { where: [{ field: 'verticalFpm', op: 'gt', value: 1 }] }).reason, /climb and descent rates come one plane at a time/);
  assert.match(run('flights', f, { where: [{ field: 'typeCode', op: 'eq', value: 'B738' }] }).reason, /aircraft types come one plane at a time/);
  const m = run('flights', f, { where: [{ field: 'military', op: 'eq', value: true }] });          // the fixture has no `mil` key: the layer is off
  assert.equal(m.error, 'FIELD_UNAVAILABLE'); assert.equal(m.reason, 'the military feed is off: the MILITARY layer has to be on in the globe');
  const u = run('flights', f, { where: [{ field: 'banana', op: 'eq', value: 1 }] });
  assert.equal(u.error, 'FIELD_UNAVAILABLE'); assert.equal(u.field, 'banana');
  assert.equal(run('ships', s, { where: [{ field: 'altitudeFt', op: 'gt', value: 1 }] }).error, 'FIELD_UNAVAILABLE', 'a flights field on ships');
  const noSq = fx('flights'); delete noSq.emergencies;
  const r = run('flights', noSq, { where: [{ field: 'squawk', op: 'eq', value: '7700' }] });
  assert.equal(r.error, 'FIELD_UNAVAILABLE'); assert.match(r.reason, /not sending squawk codes yet/);
  const noDests = fx('ships'); delete noDests.dests;
  const d = run('ships', noDests, { where: [{ field: 'destination', op: 'eq', value: 'Houston' }] });
  assert.equal(d.error, 'FIELD_UNAVAILABLE'); assert.match(d.reason, /not sending destinations yet/);
  assert.equal(run('ships', noDests, { where: [{ field: 'flag', op: 'eq', value: 'US' }] }).error, 'FIELD_UNAVAILABLE');
  assert.equal(run('ships', noDests, { where: [{ field: 'shipClass', op: 'eq', value: 'tanker' }] }).total, 2, 'the rest of the ships answer still works');
});

test('squawk is answered for the three emergency codes only', () => {
  const f = fx('flights');
  const c = v => run('flights', f, { where: [v] });
  assert.equal(c({ field: 'squawk', op: 'eq', value: '7700' }).total, 1);
  assert.deepEqual(ids(c({ field: 'squawk', op: 'eq', value: '7700' })), ['a00007']);
  assert.equal(c({ field: 'squawk', op: 'eq', value: 7700 }).total, 1, 'a number is the same code');
  assert.equal(c({ field: 'squawk', op: 'in', value: ['7500', '7700'] }).total, 2);
  assert.equal(c({ field: 'squawk', op: 'eq', value: '7600' }).total, 0, 'listed but not among the planes: none, and that is an answer');
  for (const bad of [{ field: 'squawk', op: 'eq', value: '1200' }, { field: 'squawk', op: 'ne', value: '7700' }, { field: 'squawk', op: 'in', value: ['7700', '1200'] }]) {
    const r = c(bad);
    assert.equal(r.error, 'FIELD_UNAVAILABLE', JSON.stringify(bad)); assert.match(r.reason, /only see the emergency codes 7500, 7600 and 7700/);
  }
  assert.equal(run('flights', f, { sort: { field: 'squawk', dir: 'asc' } }).error, 'FIELD_UNAVAILABLE');
  const item = run('flights', f, { where: [{ field: 'squawk', op: 'eq', value: '7500' }] }).items[0];
  assert.equal(item.squawk, '7500'); assert.equal(item.id, 'a00004');
});

test('BAD_QUERY: wrong types, ops, shapes', () => {
  const f = fx('flights'), s = fx('ships');
  const bad = (q, layer = 'flights', body = f) => run(layer, body, q).error;
  assert.equal(bad({ where: [{ field: 'altitudeFt', op: 'gt', value: 'high' }] }), 'BAD_QUERY');
  assert.equal(bad({ where: [{ field: 'altitudeFt', op: 'like', value: 1 }] }), 'BAD_QUERY');
  assert.equal(bad({ where: [{ field: 'altitudeFt', op: 'between', value: [1] }] }), 'BAD_QUERY');
  assert.equal(bad({ where: [{ field: 'altitudeFt', op: 'in', value: 5 }] }), 'BAD_QUERY');
  assert.equal(bad({ where: [{ field: 'callsign', op: 'gt', value: 'A' }] }), 'BAD_QUERY', 'strings have no gt');
  assert.equal(bad({ where: [{ field: 'callsign', op: 'prefix', value: 5 }] }), 'BAD_QUERY');
  assert.equal(bad({ where: 'nope' }), 'BAD_QUERY');
  assert.equal(bad({ where: [null] }), 'BAD_QUERY');
  assert.equal(bad({ op: 'average' }), 'BAD_QUERY');
  assert.equal(bad({ op: 'max' }), 'BAD_QUERY', 'max needs a field');
  assert.equal(bad({ op: 'max', field: 'callsign' }), 'BAD_QUERY', 'max needs a number field');
  assert.equal(bad({ sort: { field: 'altitudeFt', dir: 'sideways' } }), 'BAD_QUERY');
  assert.equal(bad({ sort: { field: 'distance', from: { lat: 'x', lon: 1 } } }), 'BAD_QUERY');
  assert.equal(bad({ area: { type: 'hexagon' } }), 'BAD_QUERY');
  assert.equal(bad({ area: { type: 'radius', lat: 1, lon: 1, mi: -5 } }), 'BAD_QUERY');
  assert.equal(bad({ where: [{ field: 'destination', op: 'ne', value: 'Houston' }] }, 'ships', s), 'BAD_QUERY', 'destination supports eq only');
  assert.equal(bad({ where: [{ field: 'destination', op: 'eq', value: 'N/A' }] }, 'ships', s), 'BAD_QUERY', 'a placeholder is not a place to ask for');
  assert.equal(bad({ where: [{ field: 'name', op: 'eq', value: 'x' }] }, 'ships', s), 'BAD_QUERY', 'shown, not filtered');
  assert.equal(runQuery([], { layer: 'nope', op: 'count' }, {}).error, 'BAD_QUERY');
});

// ---- null, missing, ties, caps, limits ----

test('null never matches and sorts last; callsign, airlinePrefix and squawk are never in missing', () => {
  const f = fx('flights'), tx = outline('Texas');
  const ne = run('flights', f, { area: tx, where: [{ field: 'altitudeFt', op: 'ne', value: 1 }] });
  assert.equal(ne.total, 6, 'ne never matches the plane with no altitude');
  assert.ok(!ids(ne).includes('a00010'));
  const asc = run('flights', f, { area: tx, sort: { field: 'altitudeFt', dir: 'asc' } });
  assert.equal(asc.items.length, 7);
  assert.deepEqual(ids(asc).slice(0, 2), ['a00004', 'a00005']);
  assert.equal(asc.items[6].id, 'a00010', 'null last, ascending');
  const desc = run('flights', f, { area: tx, sort: { field: 'altitudeFt', dir: 'desc' } });
  assert.equal(desc.items[6].id, 'a00010', 'null last, descending');
  assert.equal(desc.items[0].id, 'a00002');

  const r = run('flights', f, { area: tx, where: [{ field: 'altitudeFt', op: 'gt', value: 30000 }, { field: 'callsign', op: 'prefix', value: 'U' }, { field: 'airlinePrefix', op: 'eq', value: 'UAL' }, { field: 'squawk', op: 'in', value: ['7700', '7500'] }], op: 'count' });
  assert.deepEqual(Object.keys(r.missing).sort(), ['altitudeFt']);
  assert.equal(r.missing.altitudeFt, 1);
  const s = run('ships', fx('ships'), { op: 'count', where: [{ field: 'shipClass', op: 'eq', value: 'tanker' }] });
  assert.equal(s.total, 2); assert.equal(s.missing.shipClass, 1, 'type 0 ship');
});

test('inArea, total and missing count the in-area records', () => {
  const f = fx('flights');
  const r = run('flights', f, { area: outline('Texas'), op: 'count', where: [{ field: 'altitudeFt', op: 'gt', value: 30000 }] });
  assert.equal(r.inArea, 7);
  assert.equal(r.total, 4);
  assert.equal(r.missing.altitudeFt, 1);
  assert.deepEqual(r.items, [], 'a count only has total');
  assert.equal(r.area.name, 'Texas');
  const all = run('flights', f, { op: 'count' });
  assert.equal(all.total, 15); assert.equal(all.inArea, 15);
  const d = run('ships', fx('ships'), { op: 'count', where: [{ field: 'destination', op: 'eq', value: 'Houston' }] });
  assert.equal(d.total, 3, 'HOUSTON TX, USHOU and SINGAPORE>HOUSTON; not NEW HOUSTON');
  assert.equal(d.missing.destination, 4, 'FOR ORDERS and three with none heard');
  assert.equal(d.inArea, 9);
});

test('approx and area are echoed; capped comes from the feed', () => {
  const f = fx('flights'); f.count = 12000;
  const a = adapt('flights', f);
  const area = { type: 'radius', lat: 32.78, lon: -96.8, mi: 60, name: 'home', approx: true, ref: 'home' };
  const r = runQuery(a.records, { layer: 'flights', area, op: 'count' }, a.ctx);
  assert.equal(r.area, area); assert.equal(r.approx, true); assert.equal(r.capped, true); assert.equal(r.layer, 'flights');
  const r2 = runQuery(a.records, { layer: 'flights', area: WORLD, op: 'count' }, a.ctx);
  assert.equal(r2.approx, false);
});

test('limit defaults to 5 and is clamped to 1..10', () => {
  const f = fx('flights');
  assert.equal(run('flights', f, { limit: undefined }).items.length, 5);
  assert.equal(run('flights', f, { limit: 50 }).items.length, 10);
  assert.equal(run('flights', f, { limit: 0 }).items.length, 1);
  assert.equal(run('flights', f, { limit: 'x' }).items.length, 5);
  assert.equal(run('flights', f, { limit: 3 }).items.length, 3);
  assert.equal(run('flights', f, { limit: 3 }).total, 15, 'total is the whole match, not the page');
});

test('ties break by id, so the result does not depend on row order', () => {
  const f = fx('flights');
  const q = { where: [{ field: 'speedKt', op: 'gt', value: 400 }], sort: { field: 'speedKt', dir: 'desc' } };
  const a = run('flights', f, q);
  const g = fx('flights'); g.planes.reverse();
  const b = run('flights', g, q);
  assert.deepEqual(ids(a), ids(b));
  const pols = ids(a).filter(i => i === 'a00013' || i === 'a00014');
  assert.deepEqual(pols, ['a00013', 'a00014']);
  const up = run('flights', f, { ...q, sort: { field: 'speedKt', dir: 'asc' } });
  assert.deepEqual(ids(up).filter(i => i === 'a00013' || i === 'a00014'), ['a00013', 'a00014'], 'ties by id ascending in both directions');
});

test('max and min return the one record and its value; groupBy counts', () => {
  const f = fx('flights');
  const mx = run('flights', f, { area: outline('Texas'), op: 'max', field: 'altitudeFt' });
  assert.deepEqual(ids(mx), ['a00002']); near(mx.value, 40000, 1);
  const mn = run('flights', f, { area: outline('Texas'), op: 'min', field: 'altitudeFt' });
  assert.deepEqual(ids(mn), ['a00004']); near(mn.value, 5000, 1);
  assert.equal(mx.missing.altitudeFt, 1);
  const none = run('flights', f, { op: 'max', field: 'altitudeFt', where: [{ field: 'callsign', op: 'eq', value: 'QFA11' }] });
  assert.deepEqual(none.items, []); assert.equal(none.value, null);
  const g = run('ships', fx('ships'), { op: 'count', groupBy: 'shipClass' });
  assert.deepEqual(g.groups, { cargo: 2, tanker: 2, passenger: 1, tug: 2, fishing: 1 });
  assert.equal(g.missing.shipClass, 1);
});

// ---- geometry ----

test('haversine distances are in miles', () => {
  near(haversineMi(0, 0, 0, 1), 69.093, 0.01);
  near(haversineMi(0, 179.5, 0, -179.5), 69.093, 0.01);
  near(haversineMi(32.7767, -96.797, 29.7604, -95.3698), 224.4, 1.5);
  assert.equal(haversineMi(10, 10, 10, 10), 0);
  near(haversineMi(0, 0, 0, 180), 3958.8 * Math.PI, 0.01);
});

test('a bounding box with west > east wraps the antimeridian', () => {
  const b = { south: -20, north: -10, west: 170, east: -170 };
  assert.equal(matchesBbox(b, -16, 179.9), true);
  assert.equal(matchesBbox(b, -16, -179.9), true);
  assert.equal(matchesBbox(b, -16, 0), false);
  assert.equal(matchesBbox(b, -5, 179.9), false, 'latitude still applies');
  const plain = { south: 0, north: 10, west: -10, east: 10 };
  assert.equal(matchesBbox(plain, 5, 0), true); assert.equal(matchesBbox(plain, 5, 11), false);
});

test('circle boxes: wrap at the antimeridian, cover all longitudes near a pole or when wider than the globe', () => {
  const b = bboxOfCircle(0, 179.5, 100);
  assert.ok(b.west > b.east, 'wraps'); near(b.west, 178.05, 0.05); near(b.east, -179.05, 0.05);
  const plain = bboxOfCircle(30, -97, 60);
  assert.ok(plain.west < plain.east); near(plain.south, 30 - 60 / 69.093, 0.01);
  const pole = bboxOfCircle(85, 0, 1000);
  assert.deepEqual([pole.west, pole.east], [-180, 180]); assert.equal(pole.north, 90);
  const wide = bboxOfCircle(60, 10, 12000);                       // wider than 180 degrees of longitude: not reachable through the tools
  assert.deepEqual([wide.west, wide.east, wide.south, wide.north], [-180, 180, -90, 90]);
  const huge = bboxOfCircle(0, 0, 20000);
  assert.deepEqual([huge.west, huge.east], [-180, 180]);
});

test('radius areas use haversine on a box prefilter, across the antimeridian', () => {
  const f = fx('flights');
  const circle = (lat, lon, mi) => ({ type: 'radius', lat, lon, mi, name: 'x', approx: false, ref: 'place' });
  const east = run('flights', f, { area: circle(-16.7, 179.95, 40), op: 'count' });
  assert.equal(east.total, 2, 'planes at 179.9 and -179.9 are both within 40 miles');
  const west = run('flights', f, { area: circle(-16.7, -179.95, 40), op: 'count' });
  assert.equal(west.total, 2);
  const tight = run('flights', f, { area: circle(-16.6, 179.9, 5), op: 'count' });
  assert.equal(tight.total, 1, 'the distance test, not only the box');
  const dallas = run('flights', f, { area: circle(DALLAS.lat, DALLAS.lon, 60), op: 'count' });
  assert.equal(dallas.total, 3, 'UAL123, QFA11 and DAL999 are within 60 miles of Dallas');
});

test('a 1,000-mile circle at 85 N reaches planes at every longitude, through resolveArea and the engine', async () => {
  const r = await resolveArea({ near_me: true, radius_mi: 1000, layer: 'flights' }, { home: { lat: 85, lon: 0 } });
  assert.equal(r.area.type, 'radius');
  const out = run('flights', fx('flights'), { area: r.area, op: 'list', sort: { field: 'distance', from: { lat: 85, lon: 0 } } });
  assert.deepEqual(ids(out).sort(), ['a00013', 'a00014'], 'lat 84 at 170 E and 170 W, 11 degrees away over the pole');
  assert.ok(out.items[0].distMi > 700 && out.items[0].distMi < 800);
});

test('point in polygon: Texas, Fiji, the Gulf, holes and Antarctica', () => {
  const tx = outline('Texas'), fiji = outline('Fiji'), gulf = outline('Gulf of Mexico'), ant = outline('Antarctica');
  assert.equal(pointInArea(tx, 32.7767, -96.797), true, 'Dallas');
  assert.equal(pointInArea(tx, 29.7604, -95.3698), true, 'Houston');
  assert.equal(pointInArea(tx, 35.4676, -97.5164), false, 'Oklahoma City');
  assert.equal(pointInArea(tx, 26, -90), false, 'open Gulf');
  assert.equal(pointInArea(gulf, 26, -90), true);
  assert.equal(pointInArea(gulf, 32.7767, -96.797), false);
  assert.equal(pointInArea(fiji, -16.6, 179.9), true, 'east of the antimeridian ring');
  assert.equal(pointInArea(fiji, -16.8, -179.9), true, 'west of it');
  assert.equal(pointInArea(fiji, -16.6, 0), false);
  assert.equal(pointInArea(ant, -85, 100), true);
  assert.equal(pointInArea(ant, -80, 0), true);
  assert.equal(pointInArea(ant, -50, 0), false);
  const donut = { type: 'polygon', name: 'donut', kind: 'country', label: 'donut', bbox: { south: 0, north: 10, west: 0, east: 10 },
    rings: [[[0, 0], [0, 10], [10, 10], [10, 0]], [[4, 4], [4, 6], [6, 6], [6, 4]]] };
  assert.equal(pointInArea(donut, 2, 2), true); assert.equal(pointInArea(donut, 5, 5), false, 'a hole is outside (even-odd)'); assert.equal(pointInArea(donut, 11, 5), false);
});

test('polygon areas count planes either side of the antimeridian and Texas planes only', () => {
  const f = fx('flights');
  const fiji = run('flights', f, { area: outline('Fiji'), op: 'count' });
  assert.equal(fiji.total, 2); assert.equal(fiji.inArea, 2);
  const tx = run('flights', f, { area: outline('Texas'), op: 'list', limit: 10 });
  assert.deepEqual(ids(tx).sort(), ['a00001', 'a00002', 'a00003', 'a00004', 'a00005', 'a00010', 'a00011']);
  assert.ok(!ids(tx).includes('a00006'), 'Oklahoma City');
  const gulf = run('flights', f, { area: outline('Gulf of Mexico'), op: 'count' });
  assert.equal(gulf.total, 1);
  const ships = run('ships', fx('ships'), { area: outline('Gulf of Mexico'), op: 'count', where: [{ field: 'shipClass', op: 'eq', value: 'tanker' }] });
  assert.equal(ships.total, 2);
});

test('sort by distance carries distMi; a null reference is refused', () => {
  const f = fx('flights');
  const r = run('flights', f, { area: outline('Texas'), sort: { field: 'distance', from: DALLAS } });
  assert.equal(r.items[0].id, 'a00001');
  assert.ok(r.items.every((i, k) => k === 0 || i.distMi >= r.items[k - 1].distMi));
  near(r.items[0].distMi, haversineMi(DALLAS.lat, DALLAS.lon, 32.9, -97.04), 1e-9);
  const noFrom = run('flights', f, { sort: { field: 'distance' } });
  assert.equal(noFrom.error, 'BAD_QUERY');
  assert.equal(r.items.every(i => i.distMi !== undefined), true);
  assert.equal(run('flights', f, { sort: { field: 'altitudeFt', dir: 'desc' } }).items[0].distMi, undefined, 'no distMi without sort.from');
});

// ---- follow-up ----

test('follow-up: closest re-sorts the whole kept match set, not only the spoken rows', () => {
  const f = fx('flights'), a = adapt('flights', f);
  const fu = createFollowUp({ now: () => a.ctx.t + 1000 });
  const first = runQuery(a.records, { layer: 'flights', area: outline('Texas'), op: 'list', limit: 2, sort: { field: 'altitudeFt', dir: 'asc' } }, a.ctx);
  assert.deepEqual(ids(first), ['a00004', 'a00005']);
  assert.equal(fu.keep(first), true);
  a.records.length = 0; f.planes.length = 0;                       // the source is gone: a follow-up makes no request and reads no feed
  const r = fu.refine({ sort: { field: 'distance', from: DALLAS }, limit: 1 });
  assert.equal(r.error, undefined);
  assert.deepEqual(ids(r), ['a00001'], 'the closest of all seven, which was never spoken');
  assert.equal(r.total, 7); assert.equal(r.inArea, 7);
  assert.equal(r.area.name, 'Texas');
  assert.equal(r.layer, 'flights');
  assert.ok(r.items[0].distMi > 0);
});

test('follow-up: refine keeps the refined result again; the first spoken item is available', () => {
  const f = fx('flights'), a = adapt('flights', f);
  const fu = createFollowUp({ now: () => a.ctx.t });
  fu.keep(runQuery(a.records, { layer: 'flights', area: outline('Texas'), op: 'count' }, a.ctx));
  const fast = fu.refine({ where: [{ field: 'speedKt', op: 'gt', value: 400 }], limit: 5 });
  assert.equal(fast.total, 4, 'UAL123, DAL45, SWA1234 and QFA11 are above 400 kt; the others are slower or have no speed');
  const top = fu.refine({ sort: { field: 'altitudeFt', dir: 'desc' }, limit: 1 });
  assert.equal(top.total, 4, 'refined from the refined set');
  assert.deepEqual(ids(top), ['a00002']);
  const first = fu.first();
  assert.equal(first.item.id, 'a00002'); assert.equal(first.layer, 'flights'); assert.ok(first.ctx);
});

test('follow-up: expires 5 minutes after it was kept and never serves data older than 10 minutes', () => {
  const f = fx('flights'), a = adapt('flights', f), T = a.ctx.t;
  let now = T;
  const fu = createFollowUp({ now: () => now });
  const q = { layer: 'flights', area: WORLD, op: 'list', limit: 3, sort: { field: 'altitudeFt', dir: 'desc' } };
  assert.equal(fu.refine({ limit: 1 }).error, 'NO_FOLLOWUP', 'nothing kept yet');
  assert.equal(fu.first().error, 'NO_FOLLOWUP');
  fu.keep(runQuery(a.records, q, a.ctx), now);
  now = T + 4 * 60000 + 59000; assert.equal(fu.refine({ limit: 1 }).error, undefined);   // re-kept at 4:59
  now = T + 4 * 60000 + 59000 + 5 * 60000 + 1; assert.equal(fu.refine({ limit: 1 }).error, 'NO_FOLLOWUP', '5 minutes after the last keep');

  fu.keep(runQuery(a.records, q, a.ctx), T);
  now = T + 4 * 60000; assert.equal(fu.refine({ limit: 1 }).error, undefined);          // kept again at +4
  now = T + 8 * 60000; assert.equal(fu.refine({ limit: 1 }).error, undefined);           // kept again at +8
  now = T + 12 * 60000; const r = fu.refine({ limit: 1 });
  assert.equal(r.error, 'NO_FOLLOWUP', 'the snapshot is 12 minutes old although the list was kept 4 minutes ago');
  assert.equal(fu.first().error, 'NO_FOLLOWUP');

  const old = fx('flights'); old.age = 11 * 60000;
  const ao = adapt('flights', old);
  const fu2 = createFollowUp({ now: () => T + 11 * 60000 });
  fu2.keep(runQuery(ao.records, q, ao.ctx));                                                // a snapshot already 11 minutes old when it was read
  assert.equal(fu2.refine({ limit: 1 }).error, 'NO_FOLLOWUP');
});

test('follow-up: an error or an empty result is not kept', () => {
  const f = fx('flights'), a = adapt('flights', f);
  const fu = createFollowUp({ now: () => a.ctx.t });
  assert.equal(fu.keep({ error: 'BAD_QUERY' }), false);
  assert.equal(fu.keep(runQuery(a.records, { layer: 'flights', area: WORLD, op: 'count', where: [{ field: 'callsign', op: 'eq', value: 'NOPE' }] }, a.ctx)), false);
  assert.equal(fu.refine({ limit: 1 }).error, 'NO_FOLLOWUP');
  fu.keep(runQuery(a.records, { layer: 'flights', area: WORLD, op: 'count' }, a.ctx));
  assert.equal(fu.refine({ where: [{ field: 'verticalFpm', op: 'gt', value: 0 }] }).error, 'FIELD_UNAVAILABLE', 'a refinement the feed cannot answer says so');
  assert.equal(fu.refine({ limit: 1 }).error, undefined, 'and the kept list survives it');
});

// ---- speed ----

function lcg(seed) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; }

test('timing: 12,000 flights, a Texas polygon and an altitude filter in under 50 ms', () => {
  const rnd = lcg(7), planes = [];
  for (let i = 0; i < 12000; i++) planes.push([i.toString(16).padStart(6, '0'), 'AAL' + (100 + (i % 800)), 25 + rnd() * 25, -125 + rnd() * 60, rnd() * 13000, 90, rnd() * 260, 0]);
  const body = { configured: true, t: 1, age: 0, count: 12000, planes, emergencies: [] };
  const a = adapt('flights', body), tx = outline('Texas');
  const q = { layer: 'flights', area: tx, op: 'count', where: [{ field: 'altitudeFt', op: 'gt', value: 30000 }] };
  let best = Infinity, res;
  for (let k = 0; k < 5; k++) { const t = process.hrtime.bigint(); res = runQuery(a.records, q, a.ctx); best = Math.min(best, Number(process.hrtime.bigint() - t) / 1e6); }
  assert.ok(res.inArea > 100 && res.inArea < 12000, `inArea ${res.inArea}`);
  assert.ok(res.total > 0 && res.total < res.inArea);
  assert.ok(best < 50, `took ${best.toFixed(1)} ms`);
});

test('timing: 20,000 ships, a Texas-Gulf polygon and a class filter in under 50 ms', () => {
  const rnd = lcg(11), ships = [];
  for (let i = 0; i < 20000; i++) ships.push([String(300000000 + i), 'SHIP ' + i, 20 + rnd() * 30, -110 + rnd() * 50, 0, rnd() * 10, [0, 71, 81, 69, 30][i % 5], 0, (i % 7), 'US']);
  const dests = ['HOUSTON TX', 'USHOU', 'FOR ORDERS', 'ROTTERDAM', 'SINGAPORE>HOUSTON', 'NEW ORLEANS'];
  const a = adapt('ships', { configured: true, connected: true, t: 1, age: 0, count: 20000, ships, dests });
  const q = { layer: 'ships', area: outline('Gulf of Mexico'), op: 'count', where: [{ field: 'shipClass', op: 'eq', value: 'tanker' }, { field: 'destination', op: 'eq', value: 'Houston' }] };
  let best = Infinity, res;
  for (let k = 0; k < 5; k++) { const t = process.hrtime.bigint(); res = runQuery(a.records, q, a.ctx); best = Math.min(best, Number(process.hrtime.bigint() - t) / 1e6); }
  assert.ok(res.total > 0, 'some tankers heading to Houston in the Gulf');
  assert.equal(res.capped, true);
  assert.ok(best < 50, `took ${best.toFixed(1)} ms`);
});


// ---- review fix round 1 ----

test('prototype names are not layers; malformed rows are skipped, never thrown on', () => {
  assert.equal(runQuery([], { layer: 'constructor', op: 'count' }, {}).error, 'BAD_QUERY');
  assert.equal(runQuery([], { layer: 'toString', op: 'count' }, {}).error, 'BAD_QUERY');
  assert.throws(() => adapt('constructor', {}), /layer/);
  assert.equal(run('flights', fx('flights'), { where: [{ field: 'constructor', op: 'eq', value: 1 }] }).error, 'FIELD_UNAVAILABLE');
  const f = fx('flights'); f.planes.push(null, 5, 'x', undefined, []);
  const r = run('flights', f, { op: 'count' });
  assert.equal(r.total, 15); assert.equal(r.inArea, 15);
  const s = fx('ships'); s.ships.unshift(null, 7);
  assert.equal(run('ships', s, { op: 'count' }).total, 9);
  const w = fx('world'); w.fires.other.push(null); w.fires.us.push(null); w.quakes.push(null, 3);
  assert.equal(run('fires', w, { op: 'count' }).total, 5);
  assert.equal(run('quakes', w, { op: 'count' }).total, 5);
});

test('adapt exposes the data age and the stale flag, and the context keeps them for follow-ups', () => {
  const f = fx('flights'), s = fx('ships'), w = fx('world');
  f.age = 5 * 60000; assert.equal(adapt('flights', f).stale, false); f.age = 5 * 60000 + 1; assert.equal(adapt('flights', f).stale, true);
  s.age = 10 * 60000; assert.equal(adapt('ships', s).stale, false); s.age = 10 * 60000 + 1; assert.equal(adapt('ships', s).stale, true);
  const a = adapt('flights', f);
  assert.equal(a.ctx.ageMs, f.age); assert.equal(a.ctx.stale, true); assert.equal(a.ctx.source, 'flights'); assert.equal(a.ctx.dataAt, f.t);
  assert.equal(adapt('quakes', w).stale, false);
  w.sources.quakes.stale = true; w.sources.gdacs.stale = false;
  assert.equal(adapt('quakes', w).stale, false, 'a flag on a 3 minute old list is under the 5 minute floor');
  w.sources.quakes.at = w.t - 20 * 60000;
  assert.equal(adapt('quakes', w).stale, true); assert.equal(adapt('disasters', w).stale, false);
  assert.equal(adapt('quakes', w).ctx.dataAt, w.sources.quakes.at, 'a world list is as old as its source, not as the bridge answer');
  assert.equal(adapt('quakes', w).ctx.t, w.t);
});

test('follow-up: a world list counts its age from the source, so a source that stopped refreshing cannot keep it alive', () => {
  const w = fx('world');
  w.sources.quakes.at = w.t - 20 * 60000; w.sources.quakes.stale = true;       // the bridge answered now with 20 minute old quakes
  const a = adapt('quakes', w);
  const fu = createFollowUp({ now: () => w.t });
  assert.equal(fu.keep(runQuery(a.records, { layer: 'quakes', area: WORLD, op: 'list', sort: { field: 'mag', dir: 'desc' } }, a.ctx)), true);
  const r = fu.refine({ limit: 1 });
  assert.equal(r.error, 'NO_FOLLOWUP'); assert.equal(r.reason, 'stale');
  w.sources.quakes.at = w.t - 2 * 60000; w.sources.quakes.stale = false;
  const b = adapt('quakes', w), fu2 = createFollowUp({ now: () => w.t });
  fu2.keep(runQuery(b.records, { layer: 'quakes', area: WORLD, op: 'list' }, b.ctx));
  assert.equal(fu2.refine({ sort: { field: 'mag', dir: 'desc' }, limit: 1 }).items[0].id, 'us6000uaaa');
});

test('a near-me result has no home digits anywhere in its JSON', async () => {
  const home = { lat: 41.2345, lon: -87.6543 };
  const r0 = await resolveArea({ near_me: true, layer: 'flights', radius_mi: 5000 }, { home });
  const f = fx('flights'); f.planes.push(['a99999', 'HOM1', 41.5, -87.9, 9000, 0, 200, 0]);
  const r = run('flights', f, { area: r0.area, op: 'list', sort: { field: 'altitudeFt', dir: 'desc' } });
  assert.ok(r.items.length > 0);
  const json = JSON.stringify(r);
  assert.ok(!/41\.2345|87\.6543|41\.23|87\.65/.test(json), 'no home coordinates in the result');
  assert.equal(r.area.lat, home.lat, 'but the engine and the follow-up can still read them');
});

test('follow-up: peek says what is kept (layer, area, size) without touching it, and follows the same expiry rules', () => {
  const a = adapt('flights', fx('flights'));
  let now = a.ctx.t;
  const fu = createFollowUp({ now: () => now });
  assert.deepEqual(fu.peek(), { error: 'NO_FOLLOWUP', reason: 'empty' });
  const tx = outline('Texas');
  assert.equal(fu.keep(runQuery(a.records, { layer: 'flights', area: tx, op: 'count' }, a.ctx)), true);
  const p = fu.peek();
  assert.equal(p.layer, 'flights'); assert.equal(p.area, tx); assert.equal(p.size, 7); assert.equal(p.ctx, a.ctx);
  assert.equal(fu.first().error, 'NO_FOLLOWUP', 'a count spoke no item, and peek did not change that');
  now += 5 * 60000 + 1;
  assert.deepEqual(fu.peek(), { error: 'NO_FOLLOWUP', reason: 'expired' });
});

// ---- military: a field of its own per body (plan 11 Task 4; spec §4 "The question field and the source") ----

const MIL_IDS = new Set(['a00002', 'a00006', 'a00012']);
// the flights fixture as the bridge sends it while the MILITARY layer is on: 10-column rows (row[8] mil 1 or 0, row[9] class), `source` and `mil`
function milBody(over = {}) {
  const f = fx('flights');
  f.source = 'opensky';
  f.planes = f.planes.map(r => r.concat([MIL_IDS.has(r[0]) ? 1 : 0, '']));
  f.mil = { state: 'ok', t: f.t, age: 60000, count: 3, remaining: 400 };
  return Object.assign(f, over);
}
const milReason = { off: 'the military feed is off: the MILITARY layer has to be on in the globe', stale: 'the military feed is not answering right now' };
const MIL_TRUE = { field: 'military', op: 'eq', value: true };

test('military: answered while body.mil.state is ok: true counts the flagged rows, false the others; the fixture is 15 planes', () => {
  const b = milBody();
  assert.equal(run('flights', b, { op: 'count', where: [MIL_TRUE] }).total, 3);
  assert.equal(run('flights', b, { op: 'count', where: [{ field: 'military', op: 'eq', value: false }] }).total, 12);
  assert.deepEqual(ids(run('flights', b, { where: [MIL_TRUE], sort: { field: 'altitudeFt', dir: 'desc' } })), ['a00002', 'a00006', 'a00012']);
  assert.equal(run('flights', b, { where: [MIL_TRUE], limit: 1 }).items[0].military, true);
  const a = adapt('flights', b);
  assert.equal(a.unavailable.size, 0);
  assert.equal(a.ctx.bridgeSource, 'opensky'); assert.equal(a.ctx.milState, 'ok'); assert.equal(a.ctx.milAgeMs, 60000);
});

test('military: it combines with the other filters and an area', () => {
  const b = milBody();
  assert.equal(run('flights', b, { op: 'count', where: [MIL_TRUE, { field: 'altitudeFt', op: 'gt', value: 36000 }] }).total, 3);
  assert.equal(run('flights', b, { op: 'count', where: [MIL_TRUE, { field: 'altitudeFt', op: 'gt', value: 37000 }] }).total, 1);
  assert.equal(run('flights', b, { op: 'count', area: outline('Texas'), where: [MIL_TRUE] }).total, 1);
});

test('military: rows with 8 columns never match it, either way, and are counted as missing (never as "not military")', () => {
  const b = fx('flights'); b.mil = { state: 'ok', age: 1000 };                  // a bridge that says ok but sent old rows: row[8] is undefined
  const yes = run('flights', b, { op: 'count', where: [MIL_TRUE] });
  const no = run('flights', b, { op: 'count', where: [{ field: 'military', op: 'eq', value: false }] });
  assert.equal(yes.total, 0); assert.equal(no.total, 0);
  assert.equal(yes.missing.military, 15);
  const mixed = milBody(); mixed.planes[0] = mixed.planes[0].slice(0, 8);
  const r = run('flights', mixed, { op: 'count', where: [{ field: 'military', op: 'eq', value: false }] });
  assert.equal(r.total, 11, 'the one 8-column row is in neither count');
  assert.equal(r.missing.military, 1);
});

test('military: FIELD_UNAVAILABLE with the layer-off reason when there is no mil key, with the not-answering reason for every other state; no partial answer', () => {
  const off = run('flights', fx('flights'), { where: [MIL_TRUE] });
  assert.equal(off.error, 'FIELD_UNAVAILABLE'); assert.equal(off.field, 'military'); assert.equal(off.reason, milReason.off);
  assert.equal(off.items, undefined);
  for (const state of ['waiting', 'stale', 'rate-limited', 'failed', 'something-new']) {
    const r = run('flights', milBody({ mil: { state, age: 1000 } }), { where: [MIL_TRUE] });
    assert.equal(r.error, 'FIELD_UNAVAILABLE', state); assert.equal(r.reason, milReason.stale, state);
  }
  assert.equal(run('flights', milBody({ mil: 'ok' }), { where: [MIL_TRUE] }).reason, milReason.off, 'a mil that is not an object is no mil');
  assert.equal(run('flights', milBody({ mil: { age: 1 } }), { where: [MIL_TRUE] }).reason, milReason.stale, 'a mil with no state is not ok');
  assert.equal(run('flights', fx('flights'), { limit: 1 }).items[0].military, null, 'an item carries null for it while it is unavailable');
});

test('military: ctx.unavailableReasons is read before the field\'s own reason', () => {
  const recs = milBody().planes;
  const q = { layer: 'flights', area: WORLD, op: 'count', where: [MIL_TRUE] };
  assert.equal(runQuery(recs, q, { unavailable: new Set(['military']), unavailableReasons: { military: 'a reason from this body' } }).reason, 'a reason from this body');
  assert.equal(runQuery(recs, q, { unavailable: new Set(['military']) }).reason, 'the military feed is not answering right now', 'the field\'s own reason is the fallback');
  assert.equal(runQuery(recs, q, { unavailable: new Set(['military']), unavailableReasons: {} }).reason, 'the military feed is not answering right now');
  const noSq = fx('flights'); delete noSq.emergencies;
  assert.match(run('flights', noSq, { where: [{ field: 'squawk', op: 'eq', value: '7700' }] }).reason, /not sending squawk codes yet/, 'squawk keeps its own reason');
});

test('military: eq only, a boolean value, and never a sort, aggregate or group key', () => {
  const b = milBody();
  assert.equal(run('flights', b, { where: [{ field: 'military', op: 'gt', value: true }] }).error, 'BAD_QUERY');
  assert.equal(run('flights', b, { where: [{ field: 'military', op: 'eq', value: 'yes' }] }).error, 'BAD_QUERY');
  assert.equal(run('flights', b, { where: [{ field: 'military', op: 'eq', value: 1 }] }).error, 'BAD_QUERY');
  assert.equal(run('flights', b, { sort: { field: 'military', dir: 'desc' } }).error, 'BAD_QUERY');
  assert.equal(run('flights', b, { op: 'max', field: 'military' }).error, 'BAD_QUERY');
  assert.equal(run('flights', b, { groupBy: 'military' }).error, 'BAD_QUERY');
});

test('military: a kept list can be narrowed to the military planes (only_military); the layer-off reason comes back when the list had no flags', () => {
  const b = milBody();
  const a = adapt('flights', b);
  const mem = createFollowUp({ now: () => b.t });
  assert.ok(mem.keep(runQuery(a.records, { layer: 'flights', area: WORLD, op: 'list', limit: 5 }, a.ctx), b.t));
  assert.equal(mem.refine({ where: [MIL_TRUE], limit: 5 }, b.t).total, 3);
  const off = adapt('flights', fx('flights'));
  const mem2 = createFollowUp({ now: () => b.t });
  mem2.keep(runQuery(off.records, { layer: 'flights', area: WORLD, op: 'list', limit: 5 }, off.ctx), b.t);
  const r = mem2.refine({ where: [MIL_TRUE] }, b.t);
  assert.equal(r.error, 'FIELD_UNAVAILABLE'); assert.equal(r.reason, milReason.off);
});

test('military: typeCode and climb rate stay unavailable, and the other layers are untouched', () => {
  const b = milBody();
  assert.equal(run('flights', b, { where: [{ field: 'typeCode', op: 'eq', value: 'B738' }] }).error, 'FIELD_UNAVAILABLE');
  assert.equal(run('flights', b, { where: [{ field: 'verticalFpm', op: 'gt', value: 1 }] }).error, 'FIELD_UNAVAILABLE');
  assert.equal(run('ships', fx('ships'), { where: [MIL_TRUE] }).error, 'FIELD_UNAVAILABLE', 'ships have no such field');
  assert.equal(adapt('ships', fx('ships')).ctx.unavailable.has('military'), false);
});

test('adapt: the body\'s source and the military age are carried; a body with neither is an old bridge', () => {
  const old = adapt('flights', fx('flights')).ctx;
  assert.equal(old.bridgeSource, null); assert.equal(old.milState, null); assert.equal(old.milAgeMs, null);
  const only = adapt('flights', milBody({ source: 'adsb.lol-mil-only', configured: false, mil: { state: 'ok', age: 125000 } })).ctx;
  assert.equal(only.bridgeSource, 'adsb.lol-mil-only'); assert.equal(only.milAgeMs, 125000);
  assert.equal(adapt('flights', milBody({ source: 5 })).ctx.bridgeSource, null);
  assert.equal(adapt('flights', milBody({ mil: { state: 'ok', age: -5 } })).ctx.milAgeMs, null);
  assert.equal(adapt('flights', milBody({ mil: { state: 'ok', age: 'old' } })).ctx.milAgeMs, null);
});

// ---- plan 25: freshness envelopes and the follow-up's one clock (spec §13.4 Task 2) ----

const { FRESH_MS } = require('../src/core/globe/feed-words');
const { STALE_MS } = require('../src/core/globe/query');
const MIN = 60000;

test('adapt: keeps ageMs, stale and dataAt for old callers and gains ctx.env (and ctx.milEnv for flights)', () => {
  const f = milBody({ age: 7 * MIN, mil: { state: 'ok', t: 1, age: 3 * MIN } });
  const a = adapt('flights', f);
  assert.equal(a.ctx.ageMs, 7 * MIN); assert.equal(a.ctx.stale, true); assert.equal(a.ctx.dataAt, f.t);
  assert.equal(a.ctx.env.feed, 'flights'); assert.equal(a.ctx.env.ageMs, 7 * MIN); assert.equal(a.ctx.env.stale, true);
  assert.equal(a.ctx.milEnv.feed, 'military'); assert.equal(a.ctx.milEnv.ageMs, 3 * MIN); assert.equal(a.ctx.milEnv.stale, false);
  assert.equal(adapt('flights', fx('flights')).ctx.milEnv, null, 'no military feed in the body, no military envelope');
  const s = adapt('ships', fx('ships'));
  assert.equal(s.ctx.env.feed, 'ships'); assert.equal(s.ctx.env.stale, false);
  const w = fx('world'); w.sources.gdacs.stale = true; w.sources.gdacs.at = w.t - 40 * MIN;
  const d = adapt('disasters', w);
  assert.equal(d.ctx.env.feed, 'disasters'); assert.equal(d.ctx.env.stale, true); assert.equal(d.ctx.env.ageMs, 40 * MIN); assert.equal(d.ctx.ageMs, 40 * MIN);
  assert.equal(adapt('quakes', w).ctx.env.feed, 'quakes');
});

test('adapt: an unknown flights or ships age is stale (it says "may be out of date"), as the envelope says', () => {
  const f = fx('flights'); delete f.age;
  const a = adapt('flights', f);
  assert.equal(a.ageMs, null); assert.equal(a.stale, true); assert.equal(a.ctx.env.ageMs, null);
});

test('STALE_MS is only an alias of the FRESH_MS entries', () => {
  assert.deepEqual({ ...STALE_MS }, { flights: FRESH_MS.flights, ships: FRESH_MS.ships });
});

// the clock of core is an hour away from the bridge's `t`: a list read now is served and is not called stale
test('follow-up: core\'s clock an hour away from the bridge\'s t changes nothing (the age is the bridge\'s, the time since reading is core\'s)', () => {
  const f = fx('flights'); f.age = 1000;
  const a = adapt('flights', f);
  for (const skew of [3600000, -3600000]) {
    let now = f.t + skew;
    const fu = createFollowUp({ now: () => now });
    assert.equal(fu.keep(runQuery(a.records, { layer: 'flights', area: WORLD, op: 'list', limit: 3 }, a.ctx)), true);
    now += MIN;
    const r = fu.refine({ sort: { field: 'altitudeFt', dir: 'desc' }, limit: 1 });
    assert.equal(r.error, undefined, `skew ${skew}`);
    assert.equal(r.listAgeMs, MIN);
    assert.equal(r.env.stale, false); assert.equal(r.env.ageMs, 1000 + MIN);
  }
});

test('follow-up: expires at 5 minutes kept and when the effective age (age at read + time since) is over 10 minutes', () => {
  const f = fx('flights'); f.age = 6 * MIN;
  const a = adapt('flights', f);
  let now = 5000000;
  const fu = createFollowUp({ now: () => now });
  fu.keep(runQuery(a.records, { layer: 'flights', area: WORLD, op: 'list', limit: 3 }, a.ctx));
  now += 4 * MIN; assert.equal(fu.refine({ limit: 1 }).error, undefined, '6 + 4 = 10 minutes is not over 10');
  now += 4 * MIN; assert.equal(fu.refine({ limit: 1 }).error, 'NO_FOLLOWUP', '6 minutes old when read, 8 minutes later: 14 minutes, though kept again 4 minutes ago');
  const g = fx('flights'); g.age = 6 * MIN;
  const b = adapt('flights', g), fu2 = createFollowUp({ now: () => now });
  fu2.keep(runQuery(b.records, { layer: 'flights', area: WORLD, op: 'list', limit: 3 }, b.ctx));
  now += 5 * MIN; const r = fu2.refine({ limit: 1 });
  assert.equal(r.error, 'NO_FOLLOWUP'); assert.equal(r.reason, 'stale', '6 minutes plus 5 minutes later refuses');
  const h = fx('flights'); delete h.age;
  const c = adapt('flights', h), fu3 = createFollowUp({ now: () => now });
  fu3.keep(runQuery(c.records, { layer: 'flights', area: WORLD, op: 'list', limit: 3 }, c.ctx));
  now += 10 * MIN; assert.equal(fu3.first().error, 'NO_FOLLOWUP', 'an unknown age counts from the read');
});

test('follow-up: a refinement chain keeps readAt and the age at read from the first read; refine returns the effective envelope', () => {
  const f = fx('flights'); f.age = 4 * MIN;
  const a = adapt('flights', f);
  let now = 9000000;
  const fu = createFollowUp({ now: () => now });
  fu.keep(runQuery(a.records, { layer: 'flights', area: WORLD, op: 'list', limit: 3 }, a.ctx));
  now += 3 * MIN;
  const r1 = fu.refine({ sort: { field: 'altitudeFt', dir: 'desc' }, limit: 2 });
  assert.equal(r1.listAgeMs, 3 * MIN); assert.equal(r1.env.ageMs, 7 * MIN); assert.equal(r1.env.stale, true);
  now += MIN;
  const r2 = fu.refine({ sort: { field: 'altitudeFt', dir: 'asc' }, limit: 1 });
  assert.equal(r2.listAgeMs, 4 * MIN, 'still counted from the first read'); assert.equal(r2.env.ageMs, 8 * MIN);
});

test('follow-up: feed is military after a military question and after only_military; the verdict is then the military list\'s', () => {
  const b = milBody({ age: 30 * MIN, mil: { state: 'ok', t: 1, age: MIN } });
  const a = adapt('flights', b);
  let now = 1000;
  const fu = createFollowUp({ now: () => now });
  // a military question: the engine records it, keep takes the military envelope
  const mq = runQuery(a.records, { layer: 'flights', area: WORLD, op: 'list', limit: 3, where: [MIL_TRUE] }, a.ctx);
  fu.keep(mq);
  now += 2 * MIN;
  let r = fu.refine({ sort: { field: 'altitudeFt', dir: 'desc' }, limit: 1 });
  assert.equal(r.env.feed, 'military'); assert.equal(r.env.ageMs, 3 * MIN); assert.equal(r.env.stale, false, 'an old OpenSky snapshot does not make a fresh military list stale');
  now += 2 * MIN;
  r = fu.refine({ limit: 1 });
  assert.equal(r.env.stale, true, '1 + 4 minutes is over the 4 minute military window');
  // a plain list, then only_military
  const fu2 = createFollowUp({ now: () => now });
  const plain = fx('flights'); plain.age = MIN; plain.source = 'opensky'; plain.planes = plain.planes.map(row => row.concat([MIL_IDS.has(row[0]) ? 1 : 0, ''])); plain.mil = { state: 'ok', t: 1, age: 2 * MIN };
  const ap = adapt('flights', plain);
  fu2.keep(runQuery(ap.records, { layer: 'flights', area: WORLD, op: 'list', limit: 3 }, ap.ctx));
  assert.equal(fu2.refine({ limit: 1 }).env.feed, 'flights');
  const om = fu2.refine({ where: [MIL_TRUE], limit: 3 });
  assert.equal(om.env.feed, 'military'); assert.equal(om.env.ageMs, 2 * MIN);
  assert.equal(fu2.refine({ limit: 1 }).env.feed, 'military', 'kept as military');
});

test('follow-up: the result still has listAgeMs, total and items, and now the effective envelope', () => {
  const f = fx('flights'), a = adapt('flights', f);
  const fu = createFollowUp({ now: () => a.ctx.t });
  fu.keep(runQuery(a.records, { layer: 'flights', area: WORLD, op: 'count' }, a.ctx));
  const r = fu.refine({ sort: { field: 'altitudeFt', dir: 'desc' }, limit: 1 });
  assert.equal(r.listAgeMs, 0); assert.equal(r.items.length, 1);
  assert.equal(r.env.feed, 'flights');
});

// ---- plan 17 task 4: the transit layer ----
const TNOW = 1_800_000_000_000;
const tbody = (o = {}) => ({
  configured: true, state: 'ok', reason: null, asleep: false, name: 'Test', t: TNOW, count: 5,
  vehicles: [
    ['a', 1, 10.00, 20, 90, 5, 4, 120, 0], ['b', 1, 10.01, 20, null, null, 6, null, null], ['c', 2, 10.02, 20, 0, 12, 3, -60, 1],
    ['d', 3, 10.03, 20, 0, 3, 3, 0, 1], ['e', 0, 10.04, 20, 0, 1, 3, null, null],
  ],
  routes: [['r7', '7', 'Seven', 1, null], ['r70', '70', 'Seventy', 1, null], ['t1', 'T1', 'Tram one', 2, null]], ...o,
});
const tCount = (q, o) => { const a = adapt('transit', tbody(o)); return runQuery(a.records, { layer: 'transit', area: WORLD, op: 'count', ...q }, a.ctx); };

test('transit: route matches the short name exactly (7 is not 70), trimmed and without case; an unknown route counts 0', () => {
  assert.equal(tCount({ where: [{ field: 'route', op: 'eq', value: '7' }] }).total, 2);
  assert.equal(tCount({ where: [{ field: 'route', op: 'eq', value: ' t1 ' }] }).total, 1);
  assert.equal(tCount({ where: [{ field: 'route', op: 'eq', value: '9' }] }).total, 0);
});
test('transit: mode filter, speed from m/s, delay from seconds, and a missing speed or delay is counted in missing, not matched', () => {
  assert.equal(tCount({ where: [{ field: 'mode', op: 'eq', value: 'bus' }] }).total, 3);
  assert.equal(tCount({ where: [{ field: 'mode', op: 'eq', value: 'tram' }] }).total, 1);
  const late = tCount({ where: [{ field: 'delayMin', op: 'gt', value: 1 }] });
  assert.equal(late.total, 1); assert.equal(late.missing.delayMin, 2, 'b and e gave no delay');
  const fast = tCount({ where: [{ field: 'speedKt', op: 'gt', value: 20 }] });
  assert.equal(fast.total, 1, '12 m/s is about 23 knots');
  assert.equal(fast.missing.speedKt, 1, 'b gave no speed');
});
test('transit: no delay on any row makes delayMin unavailable with a reason', () => {
  const b = tbody(); for (const v of b.vehicles) v[7] = null;
  const a = adapt('transit', b);
  assert.ok(a.ctx.unavailable.has('delayMin')); assert.match(a.ctx.unavailableReasons.delayMin, /not sending delays/);
});
test('transit: unconfigured, offline and asleep answers are blocked with a plain reason; a good one is not', () => {
  assert.match(adapt('transit', tbody({ configured: false, state: 'unconfigured', vehicles: [] })).blocked, /not set up/);
  assert.match(adapt('transit', tbody({ state: 'offline' })).blocked, /not answering/);
  assert.match(adapt('transit', tbody({ asleep: true })).blocked, /layer is off/);
  assert.equal(adapt('transit', tbody()).blocked, null);
});
test('transit: sorted by distance from a point the nearest vehicle is first, and each item carries its short and long route name and its mode', () => {
  const a = adapt('transit', tbody());
  const r = runQuery(a.records, { layer: 'transit', area: WORLD, op: 'list', limit: 3, sort: { field: 'distance', from: { lat: 10.04, lon: 20 } } }, a.ctx);
  assert.equal(r.items[0].id, 'e');
  const first7 = runQuery(a.records, { layer: 'transit', area: WORLD, op: 'list', limit: 1, where: [{ field: 'route', op: 'eq', value: '7' }], sort: { field: 'speedKt', dir: 'desc' } }, a.ctx).items[0];
  assert.equal(first7.route, '7'); assert.equal(first7.routeName, 'Seven'); assert.equal(first7.mode, 'bus');
});
