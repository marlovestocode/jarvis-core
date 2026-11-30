const test = require('node:test');
const assert = require('node:assert/strict');
const { createBus } = require('../src/core/bus');
const { createPresence } = require('../src/core/presence');

function rig() {
  const bus = createBus();
  const presence = createPresence({ bus });
  const events = [];
  bus.on('*', e => events.push(e));
  const phase = (p, source = 'text', detail) => bus.emit('turn.phase', { turnId: 's:1', source, phase: p, ...(detail ? { detail } : {}) });
  const states = () => events.filter(e => e.type === 'state').map(e => (e.detail ? `${e.state}:${e.detail}` : e.state));
  return { bus, presence, events, phase, states };
}

test('presence: a local text turn drives the legacy state event: thinking, then idle', () => {
  const { presence, phase, states } = rig();
  assert.deepEqual(presence.presence(), { busy: false, localBusy: false, turn: null, voiceMode: 'idle', mic: null });
  phase('thinking');
  assert.deepEqual(states(), ['thinking']);
  assert.equal(presence.presence().busy, true);
  assert.equal(presence.presence().localBusy, true);
  assert.deepEqual(presence.presence().turn, { turnId: 's:1', source: 'text', phase: 'thinking' });
  phase('idle');
  assert.deepEqual(states(), ['thinking', 'idle']);
  assert.equal(presence.presence().busy, false);
});

test('presence: a remote turn is busy for the model but never touches the legacy state or voice.mode', () => {
  const { presence, phase, states, events } = rig();
  const seen = [];
  presence.onChange(p => seen.push([p.busy, p.localBusy]));
  phase('thinking', 'remote');
  assert.equal(presence.presence().busy, true);
  assert.equal(presence.presence().localBusy, false);
  phase('error', 'remote', 'boom');
  phase('idle', 'remote');
  assert.deepEqual(states(), [], 'no orb state, no mic toggle, no memory abort trigger from the desktop side');
  assert.equal(events.filter(e => e.type === 'voice.mode').length, 0);
  assert.equal(presence.presence().voiceMode, 'idle');
  assert.deepEqual(seen, [[true, false], [false, false], [false, false]]);
});

test('presence: a remote turn does not hide the voice: voice mode alone keeps localBusy', () => {
  const { bus, presence, phase } = rig();
  bus.emit('voice.mode', { mode: 'listening' });
  phase('thinking', 'remote');
  phase('idle', 'remote');
  assert.equal(presence.presence().localBusy, true);
  bus.emit('voice.mode', { mode: 'idle' });
  assert.equal(presence.presence().busy, false);
});

test('presence: voice.mode is mirrored to the legacy state, with its detail', () => {
  const { bus, presence, states } = rig();
  bus.emit('voice.mode', { mode: 'listening' });
  bus.emit('voice.mode', { mode: 'speaking' });
  assert.equal(presence.presence().voiceMode, 'speaking');
  bus.emit('voice.mode', { mode: 'idle', detail: 'Busy: say it again' });
  assert.deepEqual(states(), ['listening', 'speaking', 'idle:Busy: say it again']);
});

test('presence: the end of a voice turn is left to the voice controller while the voice is not idle', () => {
  const { bus, phase, states } = rig();
  bus.emit('voice.mode', { mode: 'listening' });
  phase('thinking', 'voice');
  bus.emit('voice.mode', { mode: 'speaking' });
  phase('idle', 'voice');            // the orchestrator finished first: no idle yet, the reply is still being spoken
  assert.deepEqual(states(), ['listening', 'thinking', 'speaking']);
  bus.emit('voice.mode', { mode: 'idle' });
  assert.deepEqual(states(), ['listening', 'thinking', 'speaking', 'idle']);
});

test('presence: a voice turn that fails shows the error, then the controller returns the orb to idle', () => {
  const { bus, phase, states } = rig();
  bus.emit('voice.mode', { mode: 'listening' });
  phase('thinking', 'voice');
  phase('error', 'voice', 'Model timed out');
  phase('idle', 'voice');
  assert.deepEqual(states(), ['listening', 'thinking', 'error:Model timed out']);
  bus.emit('voice.mode', { mode: 'idle' });
  assert.equal(states().at(-1), 'idle');
});

test('presence: a voice turn with no voice running (idle voice) ends in idle by itself', () => {
  const { phase, states } = rig();
  phase('thinking', 'voice');
  phase('idle', 'voice');
  assert.deepEqual(states(), ['thinking', 'idle']);
});

test('presence: mic.status not ok shows as an idle state with the reason; ok changes nothing visible', () => {
  const { bus, presence, states } = rig();
  bus.emit('mic.status', { ok: true });
  assert.deepEqual(states(), []);
  bus.emit('mic.status', { ok: false, reason: 'no device' });
  assert.deepEqual(states(), ['idle:Mic unavailable: no device']);
  assert.deepEqual(presence.presence().mic, { ok: false, reason: 'no device' });
});

test('presence: onChange gets the snapshot and the event; one listener throwing does not stop the others; off() and stop() work', () => {
  const { bus, presence, phase } = rig();
  const got = [];
  presence.onChange(() => { throw new Error('bad listener'); });
  const off = presence.onChange((p, ev) => got.push([ev.type, p.busy]));
  phase('thinking');
  bus.emit('voice.mode', { mode: 'speaking' });
  assert.deepEqual(got, [['turn.phase', true], ['voice.mode', true]]);
  off();
  phase('idle');
  assert.equal(got.length, 2);
  presence.stop();
  bus.emit('voice.mode', { mode: 'idle' });
  assert.equal(presence.presence().voiceMode, 'speaking', 'a stopped presence no longer follows the bus');
});

test('presence: presence() hands out copies', () => {
  const { presence, phase } = rig();
  phase('thinking');
  const p = presence.presence();
  p.turn.phase = 'idle'; p.busy = false;
  assert.equal(presence.presence().turn.phase, 'thinking');
  assert.equal(presence.presence().busy, true);
});
