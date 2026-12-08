const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup({ busy = false, speaking = false, active = false } = {}) {
  const handlers = new Map(), calls = [];
  const module = { exports: {} };
  const electron = { ipcMain: { removeHandler() {}, handle: (name, fn) => handlers.set(name, fn) } };
  const nativeRequire = require;
  const filename = path.join(__dirname, '../src/main/ipc.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, require: id => id === 'electron' ? electron : nativeRequire(path.resolve(path.dirname(filename), id)) });
  const ctx = {
    orchestrator: { busy, busyLocal: busy, stop: () => calls.push('model stop') }, sessions: {},
    windows: { hideChat: () => calls.push('hide') },
    voice: { speaking, active, cancel: () => calls.push('voice cancel') },
  };
  module.exports.registerIpc(ctx);
  return { escape: () => handlers.get('ai:escape')({}), calls };
}

test('Escape stops streaming model and speech together', () => {
  const h = setup({ busy: true, speaking: true, active: true });
  assert.equal(h.escape(), 'stopped');
  assert.deepEqual(h.calls, ['model stop', 'voice cancel']);
});

test('Escape cancels voice after generation, otherwise hides chat', () => {
  const voice = setup({ speaking: true, active: true });
  assert.equal(voice.escape(), 'cancelled');
  assert.deepEqual(voice.calls, ['voice cancel']);
  const idle = setup();
  assert.equal(idle.escape(), 'hidden');
  assert.deepEqual(idle.calls, ['hide']);
});

// the handlers below get the renderer's arguments only (h() drops the IPC event), as the real ipcMain.handle call delivers them
function setupFull(extra = {}) {
  const handlers = new Map(), shortcuts = [];
  const module = { exports: {} };
  const electron = { ipcMain: { removeHandler() {}, handle: (name, fn) => handlers.set(name, fn) }, globalShortcut: { unregisterAll: () => shortcuts.push('off') } };
  const nativeRequire = require;
  const filename = path.join(__dirname, '../src/main/ipc.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, require: id => id === 'electron' ? electron : nativeRequire(path.resolve(path.dirname(filename), id)) });
  const ctx = { orchestrator: {}, sessions: {}, windows: {}, hotkeys: { failed: [], registered: [] }, ...extra };
  module.exports.registerIpc(ctx);
  const call = (ch, ...a) => handlers.get(ch)({ sender: {} }, ...a);
  return { ctx, call, shortcuts };
}

test('speaker IPC: finish, enroll and remove receive the renderer payload (append, name, id)', async () => {
  const seen = [];
  const speaker = { available: () => true, enrolled: () => true, count: () => 2, voices: () => [], remove: id => seen.push(['remove', id]) };
  const { call } = setupFull({
    speaker,
    enrollFinish: async o => { seen.push(['finish', o]); return { ok: true }; },
    enrollVoice: async o => { seen.push(['enroll', o]); return { ok: true }; },
  });
  await call('speaker:finish', { append: true, name: 'Guest' });
  await call('speaker:finish', { append: true, name: 'Mom', role: 'resident' });
  await call('speaker:finish', { append: true, name: 'X', role: 'owner' });   // the renderer can never ask for owner: it falls back to family
  await call('speaker:enroll', { append: true });
  call('speaker:remove', 'v1abc');
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), [['finish', { append: true, name: 'Guest', role: 'family' }], ['finish', { append: true, name: 'Mom', role: 'resident' }], ['finish', { append: true, name: 'X', role: 'family' }], ['enroll', { append: true }], ['remove', 'v1abc']]);
});

test('settings:capture: toggling many times adds one close listener to the settings window, and closing it restores hotkeys', () => {
  const listeners = [];
  const settings = { once: (ev, fn) => listeners.push([ev, fn]) };
  let applied = 0;
  const { call } = setupFull({ windows: { settings }, applyHotkeys: () => { applied++; } });
  for (let i = 0; i < 20; i++) { call('settings:capture', true); call('settings:capture', false); }
  assert.equal(listeners.length, 1, 'one listener for the window, not one per capture');
  assert.equal(applied, 20);
  call('settings:capture', true);
  listeners[0][1]();   // the window closes while capturing
  assert.equal(applied, 21, 'hotkeys come back when the window closes mid-capture');
});
