const test = require('node:test');
const assert = require('node:assert/strict');
const tours = require('../src/core/space/tours');
const SL = require('../src/core/space/skylab');
const { createSkyLab, distBearing } = require('../src/core/space/skylab-control');
const { createSpaceTools } = require('../src/core/tools/space');
const { createViewState } = require('../src/core/globe/view-state');
const { TOUR, LAB } = require('../src/core/skills/space');
const { route } = require('../src/core/brain/router');

test('tour stops: named places and surprises', () => {
  assert.equal(tours.pick('the Orion Nebula').view, 'orion');
  assert.deepEqual(tours.pick('Hale-Bopp').params, { comet: 'halebopp' });
  assert.equal(tours.pick('a black hole').id, 'blackhole');
  assert.equal(tours.pick('the planet Zorg'), null);
  const a = tours.pick(undefined, () => 0), b = tours.pick('surprise me', () => 0);
  assert.notEqual(a.id, b.id, 'a surprise never repeats the last stop');
  for (const s of tours.STOPS) assert.ok(/^[a-z]{2,20}$/.test(s.view) && s.facts.length && s.facts.every(f => f.length < 200), s.id);
});

// the tool is handed the user's whole sentence: "open Sky Lab" once came back "There is no Sky Lab view" and the model asked what Sky Lab was
test('tour stops: a plain "open Sky Lab" or a whole surprise sentence picks a stop', () => {
  for (const t of ['open Sky Lab', 'open skylab', 'Sky Lab', 'start sky lab please', 'take me somewhere amazing', 'give me a space tour']) assert.ok(tours.pick(t, () => 0), t);
  assert.equal(tours.pick('open Sky Lab and fly me through the Orion Nebula').view, 'orion', 'a named stop still wins');
  assert.equal(tours.pick('the planet Zorg'), null);
});

// ---- speech to a view and its settings ----
test('openOf: a view and its settings from plain speech', () => {
  const cases = [
    ['show me the sky in 10,000 BC', { view: 'sky', params: { year: -9999 } }],
    ['what did the night sky look like when the pyramids were built', { view: 'sky', params: { year: -2559 } }],
    ['the sky on July 4 1776 at 9 pm looking south', { view: 'sky', params: { year: 1776, month: 7, day: 4, hour: 21, dir: 'south' } }],
    ['Betelgeuse on day 300', { view: 'supernova', params: { sd: 300 } }],
    ['show me Betelgeuse two months after it explodes', { view: 'supernova', params: { sd: 61 } }],
    ['drop a 1 km rock on Dallas', { view: 'impact', params: { d: 1000, p: 'custom' }, place: { name: 'dallas' } }],
    ['drop a 50 meter iron asteroid into the ocean', { view: 'impact', params: { d: 50, p: 'custom', t: 'water', rho: 7800 } }],
    ['what would Chicxulub do to my house', { view: 'impact', params: { p: 'chicxulub' } }],
    ['ride Hale-Bopp in 1997', { view: 'comet', params: { comet: 'halebopp', year: 1997 } }],
    ['fly me through the Orion nebula', { view: 'orion', params: {} }],
    ['show me Earth 200 million years ago', { view: 'deeptime', params: { t: -0.2 } }],
    ['what will the sun look like in 5 billion years', { view: 'sun', params: { age: 9.57 } }],
    ['show me Trappist-1', { view: 'exoplanets', params: { sys: 'TRAPPIST-1' } }],
    ['show our sun from Sirius', { view: 'neighbours', params: { at: 'Sirius' } }],
    ['stand on Mars', { view: 'worlds', params: { w: 'mars' } }],
    ['rewind from the big bang', { view: 'rewind', params: { ch: 'cosmos' } }],
    ['replay the 2017 eclipse', { view: 'eclipse', params: { id: '2017-08-21' } }],
  ];
  for (const [t, want] of cases) assert.deepEqual(SL.openOf(t), want, t);
  for (const t of ['take me to Kenya', 'what time is it', 'play some music', 'how are you']) assert.equal(SL.openOf(t), null, t);
  // every settings value is an id or a number the wire takes
  for (const [t] of cases) for (const v of Object.values(SL.openOf(t).params)) assert.ok(typeof v === 'number' || /^[A-Za-z0-9_.+ -]{1,40}$/.test(v), t);
  assert.equal(SL.timeOf('10,000 years ago', 2026).ago, 10000);
  assert.deepEqual(SL.timeOf('in a million years'), { ahead: 1e6 });
});

const ORION = { view: 'orion', stop: 'trapezium', playing: true, read: { distance_ly: 3.2 }, badge: 'simulation', buttons: ['fly-through*', 'look-freely', 'sharp', 'fast'], selects: [], sliders: [], params: {}, ack: null };
test('steerOf: commands for the open view, from what is on screen', () => {
  const s = t => SL.steerOf(t, ORION);
  assert.deepEqual(s('pause'), { cmd: { op: 'pause' } });
  assert.deepEqual(s('stop'), { cmd: { op: 'pause' } });
  assert.deepEqual(s('keep going'), { cmd: { op: 'play' } });
  assert.deepEqual(s('speed it up please'), { cmd: { op: 'faster' } });
  assert.deepEqual(s('slow down'), { cmd: { op: 'slower' } });
  assert.deepEqual(s('next stop'), { cmd: { op: 'next' } });
  assert.deepEqual(s('go back'), { cmd: { op: 'prev' } });
  assert.deepEqual(s('go closer'), { cmd: { op: 'zoom', factor: 1.6 } });
  assert.deepEqual(s('much closer'), { cmd: { op: 'zoom', factor: 3 } });
  assert.deepEqual(s('zoom out'), { cmd: { op: 'zoom', factor: 0.62 } });
  assert.deepEqual(s('turn left'), { cmd: { op: 'turn', dx: -0.5, dy: 0 } });
  assert.deepEqual(s('what am I looking at?'), { describe: true });
  assert.deepEqual(s('now show it from Earth'), { cmd: { op: 'goto', to: 'from-earth' } });
  assert.deepEqual(s('show me the veil'), { cmd: { op: 'goto', to: 'the-veil' } });
  assert.deepEqual(s('look freely'), { cmd: { op: 'press', control: 'look-freely' } });
  assert.deepEqual(s('close sky lab'), { close: true });
  assert.equal(s('pause the music'), null);
  assert.equal(s('what is the weather tomorrow in Paris and should I bring a coat to the office'), null);
  assert.equal(SL.steerOf('pause', null), null, 'nothing open: nothing to steer');
  const nova = { ...ORION, view: 'supernova', stop: 'peak', read: { day: 10, magnitude: -10.07 }, buttons: [], selects: [{ id: 'sk-rate', value: 'stop', options: ['stop', '1x', '1-day-s'] }] };
  assert.deepEqual(SL.steerOf('jump to day 300', nova), { cmd: { op: 'goto', to: 'day', value: 300 } });
  assert.deepEqual(SL.steerOf('show me when it is gone', nova), { cmd: { op: 'goto', to: 'gone' } });
  assert.deepEqual(SL.steerOf('go to 1986', { ...ORION, view: 'comet', stop: 'far-out' }), { cmd: { op: 'goto', to: 'year', value: 1986 } });
});

test('describe: what is on screen, from the ids and numbers the wallpaper sent', () => {
  const d = SL.describe({ view: 'supernova', stop: 'peak', read: { day: 10, magnitude: -10.07, year: 2026.96 }, badge: 'simulation', playing: false });
  assert.match(d, /Betelgeuse/); assert.match(d, /simulation/); assert.match(d, /half Moon/); assert.match(d, /day 10/); assert.match(d, /paused/);
  assert.equal(d.match(/magnitude/g).length, 1, 'a readout the stop line used is not said twice');
  assert.equal(SL.describe(null), 'Sky Lab is not open.');
  assert.equal(SL.lineFor('comet', 'closest-to-earth', {}), null, 'a line that needs a missing readout is not said');
  assert.match(SL.lineFor('comet', 'closest-to-earth', { earth_million_km: 62.4 }), /62\.4 million kilometres/);
  for (const [view, lines] of Object.entries(SL.LINES)) for (const l of Object.values(lines)) assert.ok(l.length < 220, view);
});

// ---- the tool, the fast path and the narrator, against a fake wallpaper that acks through the view state ----
const BASE = { mode: 'home', center: { lat: 32, lon: -99 }, spanDeg: 40, layers: [], selection: null };
function fakeWall({ ack = true, stopAfterOpen = 'from-earth', online = 1 } = {}) {
  let t = 1000;
  const now = () => t;
  const vs = createViewState({ now });
  const sent = [];
  let sk = null;
  const post = () => { t += 10; assert.deepEqual(vs.set({ ...BASE, skylab: sk }), { ok: true }); };
  post();
  const bus = { emit(type, ev) {
    sent.push({ type, ev });
    if (!ack) return;
    if (ev.close) { sk = null; return post(); }
    if (ev.view) sk = { view: ev.view, params: ev.params || {}, badge: 'simulation', stop: stopAfterOpen, playing: true, read: {}, buttons: ['look-freely'], selects: [], sliders: [], ack: { id: ev.id, ok: true } };
    else if (sk && ev.cmd) sk = { ...sk, stop: ev.cmd.op === 'next' ? 'the-skin' : sk.stop, playing: ev.cmd.op === 'pause' ? false : sk.playing, ack: { id: ev.id, ok: ev.cmd.op !== 'slide' } };
    post();
  } };
  const timers = [];
  const lab = createSkyLab({ bus, wallpaperClients: () => online, viewState: vs, now, sleep: async () => { t += 150; }, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => { timers.length = 0; },
    say: line => { lab.spoken.push(line); return true; }, getConfig: () => ({ location: { lat: 32.45, lon: -99.73, city: 'Abilene' } }),
    resolvePlace: async (f, name) => (name === 'dallas' ? { name: 'Dallas, Texas', lat: 32.78, lon: -96.8 } : name === 'springfield' ? { candidates: ['Springfield, Illinois', 'Springfield, Missouri'] } : null), fetcher: {} });
  lab.spoken = [];
  return { lab, sent, vs, timers, tick: () => timers.forEach(f => f()), setStop: (stop, playing = true) => { sk = { ...sk, stop, playing }; post(); }, advance: ms => { t += ms; } };
}

test('sky_lab opens a view with its settings and says so only once the wallpaper confirms it', async () => {
  const w = fakeWall();
  const text = await w.lab.tool.run({ request: 'show me the sky in 10,000 BC' });
  assert.deepEqual(w.sent[0].ev, { op: 'skylab', id: w.sent[0].ev.id, view: 'sky', params: { year: -9999 } });
  assert.match(text, /Sky Lab is showing the sky time machine in 10,000 BC/);
  assert.match(text, /simulation/);
  // not confirmed: never "showing"
  const quiet = fakeWall({ ack: false });
  const t2 = await quiet.lab.tool.run({ request: 'Betelgeuse on day 300' });
  assert.match(t2, /can't see that it opened/); assert.doesNotMatch(t2, /Sky Lab is showing/);
  // no wallpaper
  const off = fakeWall({ online: 0 });
  assert.match(await off.lab.tool.run({ request: 'fly me through the Orion Nebula' }), /did NOT open/);
  assert.equal(off.sent.length, 0);
});

test('sky_lab aims an impact at a named place from home, and asks which one when the name is unclear', async () => {
  const w = fakeWall();
  const text = await w.lab.tool.run({ request: 'drop a 1 km rock on Dallas' });
  const p = w.sent[0].ev.params;
  assert.equal(p.d, 1000); assert.ok(p.km > 250 && p.km < 300, `km ${p.km}`); assert.ok(p.brg > 70 && p.brg < 90, `brg ${p.brg}`);
  assert.match(text, /a 1 km rock on Dallas, Texas, \d+ km from your home/);
  assert.match(await fakeWall().lab.tool.run({ request: 'drop an asteroid on Springfield' }), /Which springfield/i);
  const d = distBearing({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }); assert.ok(Math.abs(d.km - 111.2) < 0.5 && Math.abs(d.brg - 90) < 0.01);
});

test('the fast path steers only an open Sky Lab, and claims only what the wallpaper acked', async () => {
  const w = fakeWall();
  assert.equal(await w.lab.handle('pause'), null, 'Sky Lab closed: the words go elsewhere');
  await w.lab.tool.run({ request: 'fly me through the Orion Nebula' });
  const r = await w.lab.handle('pause');
  assert.deepEqual(r, { reply: 'Paused.', record: 'Paused.', tool: 'sky_lab', ok: true });
  assert.deepEqual(w.sent.at(-1).ev.cmd, { op: 'pause' });
  assert.match((await w.lab.handle('what am I looking at')).reply, /Orion Nebula/);
  assert.match((await w.lab.handle('next stop')).reply, /skin of hot gas/);
  assert.equal(await w.lab.handle('play the next song'), null);
  assert.equal((await w.lab.handle('close sky lab')).reply, 'Sky Lab is closed.');
  assert.equal(w.lab.screen(), null);
});

test('the narrator speaks a new stop while the tour plays, not one the user just asked for, and stops when Sky Lab closes', async () => {
  const w = fakeWall();
  await w.lab.tool.run({ request: 'fly me through the Orion Nebula' });
  assert.equal(w.timers.length, 1);
  w.advance(5000); w.setStop('the-veil'); w.tick();
  assert.equal(w.lab.spoken.length, 1); assert.match(w.lab.spoken[0], /Veil/);
  w.tick(); assert.equal(w.lab.spoken.length, 1, 'the same stop once');
  w.advance(5000); w.setStop('trapezium', false); w.tick(); assert.equal(w.lab.spoken.length, 1, 'paused: no narration');
  await w.lab.handle('next stop'); w.tick(); assert.equal(w.lab.spoken.length, 1, 'the reply said it');
  await w.lab.handle('close sky lab'); assert.equal(w.timers.length, 0);
});

test('sky_lab is the space group\'s Sky Lab tool; its triggers and the router take the new requests', () => {
  const tools = createSpaceTools({ getConfig: () => ({}) });
  const t = tools.find(x => x.name === 'sky_lab');
  assert.ok(t && t.aliases.includes('sky_tour') && t.untrusted === false);
  assert.ok(t.hint.length < 220 && t.description.length < 400, 'short for a small context');
  for (const s of ['take me somewhere amazing', 'give me a space tour', 'show me a black hole', 'close sky lab', 'watch Betelgeuse explode']) { assert.ok(TOUR.test(s) || LAB.test(s), s); assert.equal(route(s).tools, true, s); }
  for (const s of ['show me the sky in 10,000 BC', 'Betelgeuse on day 300', 'drop a 1 km rock on Dallas']) { assert.ok(LAB.test(s), s); assert.equal(route(s).tools, true, s); }
  assert.equal(TOUR.test('take me to Kenya') || LAB.test('take me to Kenya'), false);
});

// "open Sky Lab" tied the pc group's "open <app>" (4 each), so the match was only medium, the interpreter ran and asked
// "do you mean the Sky Lab application?" or "set a timer?"; naming Sky Lab or its time machine must be a sure space match
test('naming Sky Lab or the time machine is a sure space match, ahead of "open <app>" and "the time"', () => {
  const { selectGroups, buildCatalog } = require('../src/core/skills');
  const g = (id, triggers) => ({ id, label: id, triggers, tools: [{ name: id + '_tool' }] });
  const pc = g('pc', require('../src/core/skills/pc').createGroup({}).triggers);   // the real triggers; the group has no tools without a pc dependency
  const space = require('../src/core/skills/space').createGroup({ getConfig: () => ({}) });
  const catalog = buildCatalog([{ id: 'core', label: 'core', triggers: [], tools: [{ name: 'time_now' }] }, pc, require('../src/core/skills/math').createGroup({}), space]);
  for (const s of ['open Sky Lab', 'open skylab', 'take me to the time machine', 'open the sky time machine']) {
    const picked = selectGroups(s, {}, catalog);
    assert.equal(picked[1], 'space', s); assert.equal(picked.confidence, 'high', s);
  }
  assert.deepEqual(SL.openOf('take me to the time machine'), { view: 'sky', params: {} });
});
