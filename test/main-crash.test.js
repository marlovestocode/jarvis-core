const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { installCrashHandlers } = require('../src/main/crash');

function setup(over = {}) {
  const proc = new EventEmitter();
  const logs = []; const calls = [];
  installCrashHandlers({
    proc,
    log: (...a) => logs.push(a.join(' ')),
    flush: over.flush || (() => { calls.push('flush'); }),
    exit: code => { calls.push(['exit', code]); },
  });
  return { proc, logs, calls };
}

test('uncaughtException logs the stack, flushes, and exits non-zero once', () => {
  const { proc, logs, calls } = setup();
  const err = new Error('boom');
  proc.emit('uncaughtException', err);
  assert.ok(logs.some(l => l.includes('uncaught exception') && l.includes(err.stack)));
  assert.deepEqual(calls, ['flush', ['exit', 1]]);
});

test('a second exception during shutdown does not recurse', () => {
  const state = { proc: null };
  const { proc, logs, calls } = setup({ flush: () => { state.proc.emit('uncaughtException', new Error('again')); } });
  state.proc = proc;
  proc.emit('uncaughtException', new Error('first'));
  assert.equal(calls.filter(c => Array.isArray(c) && c[0] === 'exit').length, 1);
  assert.ok(logs.some(l => l.includes('again')));
});

test('unhandledRejection is logged and does not exit', () => {
  const { proc, logs, calls } = setup();
  proc.emit('unhandledRejection', new Error('rej'));
  assert.ok(logs.some(l => l.includes('unhandled rejection') && l.includes('rej')));
  assert.deepEqual(calls, []);
});

test('a throwing flush still exits', () => {
  const { proc, calls } = setup({ flush: () => { throw new Error('flush fail'); } });
  proc.emit('uncaughtException', new Error('x'));
  assert.deepEqual(calls, [['exit', 1]]);
});

test('a throwing log still flushes and exits non-zero', () => {
  const proc = new EventEmitter(); const calls = [];
  installCrashHandlers({
    proc,
    log: () => { throw new Error('EPIPE'); },
    flush: () => calls.push('flush'),
    exit: code => calls.push(['exit', code]),
  });
  proc.emit('uncaughtException', new Error('x'));
  assert.deepEqual(calls, ['flush', ['exit', 1]]);
  proc.emit('uncaughtException', new Error('y'));
  assert.equal(calls.length, 2);
});

// ---- relaunch after a crash ----
const EXE = 'C:\\Program Files\\Elec tron\\electron.exe';
const APP = 'C:\\Users\\Some One\\jarvis core';
const NOW = 10_000_000_000;
const MIN = 60_000;

function setupRelaunch({ argv = [EXE, APP], relaunch, flush } = {}) {
  const proc = new EventEmitter();
  const logs = []; const calls = []; const relaunches = [];
  installCrashHandlers({
    proc, argv, now: () => NOW,
    log: (...a) => logs.push(a.join(' ')),
    flush: flush || (() => calls.push('flush')),
    exit: code => calls.push(['exit', code]),
    relaunch: relaunch || (args => { relaunches.push(args); calls.push('relaunch'); }),
  });
  return { proc, logs, calls, relaunches };
}

test('first crash relaunches hidden, keeps the app path with spaces, records the crash time', () => {
  const { proc, logs, calls, relaunches } = setupRelaunch();
  proc.emit('uncaughtException', new Error('boom'));
  assert.deepEqual(relaunches, [[APP, '--hidden', `--crash-times=${NOW}`]]);
  assert.deepEqual(calls, ['relaunch', 'flush', ['exit', 1]]);
  assert.ok(logs.some(l => l.includes('relaunching after crash (1 of 3 in 10 min)')));
});

test('an existing --hidden is not duplicated and an old --crash-times is replaced', () => {
  const t1 = NOW - 2 * MIN;
  const { proc, relaunches } = setupRelaunch({ argv: [EXE, APP, '--hidden', `--crash-times=${t1}`] });
  proc.emit('uncaughtException', new Error('boom'));
  assert.deepEqual(relaunches, [[APP, '--hidden', `--crash-times=${t1},${NOW}`]]);
});

test('three crashes within 10 minutes: the fourth does not relaunch but still exits 1', () => {
  const times = [NOW - 9 * MIN, NOW - 5 * MIN, NOW - 1 * MIN].join(',');
  const { proc, logs, calls, relaunches } = setupRelaunch({ argv: [EXE, APP, '--hidden', `--crash-times=${times}`] });
  proc.emit('uncaughtException', new Error('boom'));
  assert.deepEqual(relaunches, []);
  assert.deepEqual(calls, ['flush', ['exit', 1]]);
  assert.ok(logs.some(l => l.includes('crash loop: 3 crashes in 10 min, not relaunching')));
});

test('crash times older than 10 minutes are dropped, so it relaunches again', () => {
  const times = [NOW - 30 * MIN, NOW - 20 * MIN, NOW - 11 * MIN].join(',');
  const { proc, relaunches } = setupRelaunch({ argv: [EXE, APP, '--hidden', `--crash-times=${times}`] });
  proc.emit('uncaughtException', new Error('boom'));
  assert.deepEqual(relaunches, [[APP, '--hidden', `--crash-times=${NOW}`]]);
});

test('a throwing relaunch still flushes and exits 1', () => {
  const { proc, calls } = setupRelaunch({ relaunch: () => { throw new Error('no relaunch'); } });
  proc.emit('uncaughtException', new Error('boom'));
  assert.deepEqual(calls, ['flush', ['exit', 1]]);
});

test('a second exception while crashing does not relaunch twice', () => {
  const state = { proc: null };
  const { proc, relaunches } = setupRelaunch({ flush: () => { state.proc.emit('uncaughtException', new Error('again')); } });
  state.proc = proc;
  proc.emit('uncaughtException', new Error('first'));
  assert.equal(relaunches.length, 1);
});

test('unhandledRejection never relaunches', () => {
  const { proc, relaunches, calls } = setupRelaunch();
  proc.emit('unhandledRejection', new Error('rej'));
  assert.deepEqual(relaunches, []);
  assert.deepEqual(calls, []);
});
