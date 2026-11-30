const test = require('node:test');
const assert = require('node:assert/strict');
const { createBus } = require('../src/core/bus');

test('bus: on(type) gets only that type; on(*) gets all; off() stops delivery; ev has t', () => {
  const bus = createBus();
  const a = [], all = [];
  const off = bus.on('token', ev => a.push(ev));
  bus.on('*', ev => all.push(ev));
  bus.emit('token', { text: 'hi' });
  bus.emit('state', { state: 'idle' });
  assert.equal(a.length, 1);
  assert.equal(a[0].type, 'token');
  assert.equal(a[0].text, 'hi');
  assert.equal(typeof a[0].t, 'number');
  assert.equal(all.length, 2);
  off();
  bus.emit('token', { text: 'x' });
  assert.equal(a.length, 1);
  assert.equal(all.length, 3);
});

test('bus: a throwing listener does not stop other listeners', () => {
  const bus = createBus();
  const got = [];
  bus.on('x', () => { throw new Error('boom'); });
  bus.on('x', ev => got.push(ev));
  bus.on('*', ev => got.push(ev));
  bus.emit('x');
  assert.equal(got.length, 2);
});

test('bus: withCorr tags every event emitted inside it, across awaits and timers; delivery stays synchronous', async () => {
  const bus = createBus();
  const got = [];
  bus.on('*', ev => got.push(ev));
  bus.emit('a');
  await bus.withCorr('turn-1', async () => {
    bus.emit('b');
    await new Promise(r => setTimeout(r, 5));
    bus.emit('c');
    await new Promise(r => setImmediate(r));
    bus.emit('d', { x: 1 });
  });
  bus.emit('e');
  assert.deepEqual(got.map(e => [e.type, e.corr]), [['a', undefined], ['b', 'turn-1'], ['c', 'turn-1'], ['d', 'turn-1'], ['e', undefined]]);
  assert.equal(got[3].x, 1);
  let seen = null;
  bus.on('sync', ev => { seen = ev.corr; });
  bus.withCorr('turn-2', () => { bus.emit('sync'); assert.equal(seen, 'turn-2', 'the listener ran before emit returned'); });
});

test('bus: an explicit corr in the payload wins; two overlapping scopes do not mix; a listener emit inherits the scope', async () => {
  const bus = createBus();
  const got = [];
  bus.on('*', ev => got.push([ev.type, ev.corr]));
  bus.on('src', () => bus.emit('derived'));
  const run = (id, ms) => bus.withCorr(id, async () => { await new Promise(r => setTimeout(r, ms)); bus.emit('mine'); bus.emit('own', { corr: 'other' }); bus.emit('src'); });
  await Promise.all([run('A', 10), run('B', 2)]);
  assert.deepEqual(got.filter(([t]) => t === 'mine'), [['mine', 'B'], ['mine', 'A']]);
  assert.deepEqual(got.filter(([t]) => t === 'own').map(([, c]) => c), ['other', 'other']);
  assert.deepEqual(got.filter(([t]) => t === 'derived').map(([, c]) => c), ['B', 'A']);
});

test('bus: withCorr returns the function result and passes errors through', async () => {
  const bus = createBus();
  assert.equal(bus.withCorr('x', () => 7), 7);
  await assert.rejects(bus.withCorr('x', async () => { throw new Error('boom'); }), /boom/);
});
