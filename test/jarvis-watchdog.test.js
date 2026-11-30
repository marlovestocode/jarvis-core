'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decide, isMainProcess, main } = require('../scripts/jarvis-watchdog');

const APP = 'C:\\Users\\gdani\\Projects\\Apps\\jarvis-core';
const MAIN = `"${APP}\\node_modules\\electron\\dist\\electron.exe" "${APP}" --hidden`;
const HELPER = `"${APP}\\node_modules\\electron\\dist\\electron.exe" --type=renderer --user-data-dir="C:\\x" "${APP}" --hidden`;

test('decide: nothing to do while jarvis runs or the pause file exists; starts it when it is gone', () => {
  assert.equal(decide({ running: true }).action, 'none');
  assert.equal(decide({ running: false, paused: true }).reason, 'paused');
  const d = decide({ running: false, now: 1e9 });
  assert.equal(d.action, 'start'); assert.deepEqual(d.history, [1e9]);
});

test('decide: at most three restarts an hour, then it gives up until the hour passes', () => {
  const now = 1e10, h = [now - 50 * 60000, now - 30 * 60000, now - 10 * 60000];
  const g = decide({ running: false, history: h, now });
  assert.equal(g.action, 'none'); assert.match(g.reason, /gave up: 3 restarts/);
  const later = decide({ running: false, history: h, now: now + 15 * 60000 });
  assert.equal(later.action, 'start'); assert.equal(later.history.length, 3, 'the oldest restart fell out of the hour');
});

test('isMainProcess: only the main process counts, not the helpers, not another app, not a jarvis without --hidden', () => {
  assert.equal(isMainProcess(MAIN, APP), true);
  assert.equal(isMainProcess(HELPER, APP), false);
  assert.equal(isMainProcess('"C:\\other\\electron.exe" "C:\\other" --hidden', APP), false);
  assert.equal(isMainProcess(`"${APP}\\node_modules\\electron\\dist\\electron.exe" "${APP}"`, APP), false);
  assert.equal(isMainProcess(null, APP), false);
});

test('main: starts the task once when jarvis is gone, records it, honours the pause file, and never starts when it runs', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-'));
  let started = 0;
  const base = { appDir: APP, dataDir, startTask: () => { started++; } };
  assert.equal(main({ ...base, list: () => [HELPER, MAIN] }).action, 'none');
  assert.equal(started, 0);
  assert.equal(main({ ...base, list: () => [HELPER], now: 1e9 }).action, 'start');
  assert.equal(started, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'watchdog-state.json'), 'utf8')).history, [1e9]);
  assert.match(fs.readFileSync(path.join(dataDir, 'watchdog.log'), 'utf8'), /started the task "JARVIS AI Core"/);
  fs.writeFileSync(path.join(dataDir, 'watchdog.pause'), '');
  assert.equal(main({ ...base, list: () => [], now: 1e9 + 1000 }).reason, 'paused');
  assert.equal(started, 1);
  fs.unlinkSync(path.join(dataDir, 'watchdog.pause'));
  assert.equal(main({ ...base, list: () => { throw new Error('boom'); } }).reason, 'list failed', 'a failed listing never starts anything');
  assert.equal(started, 1);
  assert.equal(main({ ...base, list: () => [], now: 1e9 + 2000, startTask: () => { throw new Error('no task'); } }).action, 'failed');
});
