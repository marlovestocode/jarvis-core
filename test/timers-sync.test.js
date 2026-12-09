'use strict';
// One set of timers for the PC and the phone app (src/core/timers/sync.js): phone changes in, the list out, and who rings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTimerStore } = require('../src/core/timers/store');
const { createScheduler } = require('../src/core/timers/scheduler');
const { createTimerSync } = require('../src/core/timers/sync');

const T0 = 1_800_000_000_000;
function setup({ atPc = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jtsync-'));
  let t = T0, present = atPc;
  const events = [];
  const timers = [];
  const store = createTimerStore({ file: path.join(dir, 'timers.json') });
  let sync;
  const bus = { emit: (n, ev) => events.push({ ...ev, ringOn: sync.ringFor(ev) }) };
  const sch = createScheduler({ store, bus, now: () => t, setTimer: (fn, ms) => { timers.push({ fn, at: t + ms }); return timers.length; }, clearTimer: () => {} });
  sch.start();
  const mom = createScheduler({ store: createTimerStore({ file: path.join(dir, 'mom.json') }), bus: { emit: () => {} }, now: () => t, setTimer: () => 0, clearTimer: () => {} });
  sync = createTimerSync({ schedulerFor: d => (d.role === 'resident' ? mom : sch), atPc: () => present, now: () => t });
  return { sch, mom, sync, events, store, dir, advance: ms => { t += ms; }, setPresent: v => { present = v; }, fire: () => timers[timers.length - 1].fn(), now: () => t };
}
const PHONE = { id: 'dev1', name: 'Galaxy', role: 'owner' };

test('timer sync: a phone-made timer comes in under its own id, once', () => {
  const s = setup();
  const op = { op: 'add', id: 'pabc12345', kind: 'timer', label: 'pizza', due: T0 + 600e3 };
  assert.deepEqual(s.sync.apply(PHONE, [op, op]), { applied: 1, refused: 0 });
  const [t] = s.sch.list();
  assert.equal(t.id, 'pabc12345');
  assert.equal(t.label, 'pizza');
  assert.deepEqual(t.phones, ['dev1']);
  // it survives a restart under the same id
  assert.equal(createTimerStore({ file: path.join(s.dir, 'timers.json') }).get('pabc12345').label, 'pizza');
});

test('timer sync: bad ops are refused (id, kind, time, reminder without words)', () => {
  const s = setup();
  const r = s.sync.apply(PHONE, [
    { op: 'add', id: 'tnotphone', kind: 'timer', due: T0 + 1e3 },
    { op: 'add', id: 'pabc123456', kind: 'stopwatch', due: T0 + 1e3 },
    { op: 'add', id: 'pabc123457', kind: 'timer', due: T0 + 8 * 864e5 },
    { op: 'add', id: 'pabc123458', kind: 'reminder', label: '', due: T0 + 1e3 },
    { op: 'explode' },
  ]);
  assert.deepEqual(r, { applied: 0, refused: 5 });
  assert.equal(s.sch.list().length, 0);
});

test('timer sync: cancel and done from the phone; done only for that time', () => {
  const s = setup();
  const a = s.sch.add({ kind: 'timer', label: 'tea', due: T0 + 60e3 });
  const b = s.sch.add({ kind: 'alarm', label: 'gym', due: T0 + 3600e3, repeat: { kind: 'daily', at: '08:00' } });
  s.sync.apply(PHONE, [{ op: 'cancel', id: a.id }]);
  assert.equal(s.sch.get(a.id), null);
  assert.equal(s.sync.apply(PHONE, [{ op: 'done', id: b.id, due: b.due + 1 }]).applied, 0, 'another time: left alone');
  s.sync.apply(PHONE, [{ op: 'done', id: b.id, due: b.due }]);
  const moved = s.sch.get(b.id);
  assert.ok(moved && moved.due > b.due, 'a repeat moves on under the same id');
  assert.equal(s.events.length, 0, 'nothing is said on the PC for one that rang on the phone');
});

test('timer sync: the background list has no labels; the unlocked one does; taking it marks the phone', () => {
  const s = setup();
  s.sch.add({ kind: 'reminder', label: 'call the bank', due: T0 + 60e3 });
  const bg = s.sync.view(PHONE, { labels: false });
  assert.equal(bg.timers[0].label, undefined);
  assert.equal(bg.timers[0].named, true);
  assert.deepEqual(s.sch.list()[0].phones, ['dev1']);
  assert.equal(s.sync.view(PHONE).timers[0].label, 'call the bank');
  const s2 = setup();
  s2.sch.add({ kind: 'timer', label: '', due: T0 + 60e3 });
  s2.sync.view(PHONE, { follow: false });
  assert.equal(s2.sch.list()[0].phones, undefined, 'a phone that does not ring them is not marked');
});

test('who rings: at the PC the PC says it, away the phone rings, no phone means the PC', () => {
  const s = setup({ atPc: false });
  const a = s.sch.add({ kind: 'timer', label: 'a', due: T0 + 1e3 });
  const b = s.sch.add({ kind: 'timer', label: 'b', due: T0 + 2e3 });
  s.sync.view(PHONE);   // the phone took both
  const c = s.sch.add({ kind: 'timer', label: 'c', due: T0 + 3e3 });   // set after the phone's last sync
  s.advance(3e3);
  s.fire();
  const by = Object.fromEntries(s.events.map(e => [e.label, e.ringOn]));
  assert.deepEqual(by, { a: 'phone', b: 'phone', c: 'pc' });
  void a; void b; void c;
  const p = setup({ atPc: true });
  p.sch.add({ kind: 'timer', label: 'd', due: T0 + 1e3 });
  p.sync.view(PHONE);
  p.advance(1e3);
  p.fire();
  assert.equal(p.events[0].ringOn, 'pc');
});

test('who rings: the phone asking first and the PC firing after agree', () => {
  const s = setup({ atPc: false });
  const t = s.sch.add({ kind: 'timer', label: 'x', due: T0 + 1e3 });
  s.sync.view(PHONE);
  s.advance(1e3);
  assert.equal(s.sync.ask(PHONE, { id: t.id, due: t.due }), 'phone');
  s.setPresent(true);   // he sat down a moment later: the first answer stands
  s.fire();
  assert.equal(s.events[0].ringOn, 'phone');
  // the PC fired first: the phone hears the same answer even though the timer is gone from the store
  const p = setup({ atPc: true });
  const u = p.sch.add({ kind: 'timer', label: 'y', due: T0 + 1e3 });
  p.sync.view(PHONE);
  p.advance(1e3);
  p.fire();
  p.setPresent(false);
  assert.equal(p.sync.ask(PHONE, { id: u.id, due: u.due }), 'pc');
  assert.equal(p.sync.ask(PHONE, { id: 'tunknown', due: 5 }), 'phone', 'unknown to the PC: the phone rings');
});

test('who rings: missed while the PC was off goes to the phone when it had it; a resident always rings on her phone', () => {
  const s = setup({ atPc: true });
  assert.equal(s.sync.ringFor({ id: 'a', due: 1, phones: ['dev1'], missed: true }), 'phone');
  assert.equal(s.sync.ringFor({ id: 'b', due: 1, phones: [], missed: true }), 'pc');
  const mom = { id: 'dev2', name: 'Mom', role: 'resident', person: 'mom' };
  s.sync.apply(mom, [{ op: 'add', id: 'pmom12345', kind: 'timer', label: 'oven', due: T0 + 60e3 }]);
  assert.equal(s.mom.list()[0].label, 'oven');
  assert.equal(s.sch.list().length, 0, 'her timers are hers');
  assert.equal(s.sync.ask(mom, { id: 'pmom12345', due: T0 + 60e3 }), 'phone');
});
