'use strict';
// Persistent tasks, one JSON file per task: <dir>/<id>.json, atomic write (temp + rename).
// A corrupt or wrong-shape file is moved to <dir>/broken/<id>.json and treated as absent.
// A task's own files (a photo the phone sent for a step) live in <dir>/<id>/ and go when the task is removed.
// Task: { id, v: 1, title, status, origin, created, updated, replans, steps }
const fs = require('node:fs');
const path = require('node:path');
const { setStatus } = require('./status');

const MAX_TASKS = 50;
const TTL_MS = 14 * 24 * 3600 * 1000;
const RESULT_CAP = 4096;
const ID_RE = /^[a-z0-9]{4,24}$/;
const FILE_RE = /^s\d{1,2}\.jpg$/;
const FINISHED = ['done', 'cancelled', 'failed'];
/** @param {{ status: string }} t */
const isFinished = t => FINISHED.includes(t.status);

/** @typedef {import('../types/tasks').Task} Task */
/** @typedef {import('../types/tasks').TaskHeader} TaskHeader */

/** @param {Task} t @returns {TaskHeader} */
const headerOf = t => ({ id: t.id, title: t.title, status: t.status, created: t.created, updated: t.updated, tainted: !!t.tainted, done: t.steps.filter(s => s.status === 'done').length, total: t.steps.length });

/**
 * @param {{ dir: string, now?: () => number, log?: (msg: string) => void }} opts
 * @returns {import('../types/tasks').TaskStore}
 */
function createTaskStore({ dir, now = Date.now, log = () => {} }) {
  let seq = 0;
  // T6: headers of every task, kept in memory. Built on first use; save and remove keep it current, a failed write or
  // a quarantine drops the entry, so the context providers that call active() every turn do not re-read every file.
  /** @type {Map<string, TaskHeader> | null} */
  let index = null;
  /** @param {string} id */
  const fileOf = id => path.join(dir, id + '.json');

  /** @param {string} id @param {string} why */
  function quarantine(id, why) {
    log(`task ${id} unreadable (${why}), moved to broken/`);
    index?.delete(id);
    try {
      const broken = path.join(dir, 'broken');
      fs.mkdirSync(broken, { recursive: true });
      fs.renameSync(fileOf(id), path.join(broken, id + '.json'));
    } catch { /* best effort */ }
  }

  /** @param {unknown} id @returns {Task | null} */
  function get(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return null;
    let text;
    try { text = fs.readFileSync(fileOf(id), 'utf8'); } catch { return null; }
    try {
      const t = JSON.parse(text);
      if (!t || t.id !== id || !Array.isArray(t.steps) || typeof t.status !== 'string') throw new Error('bad shape');
      return t;
    } catch (err) {
      quarantine(id, err.message);
      return null;
    }
  }

  function ids() {
    try {
      return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(id => ID_RE.test(id));
    } catch { return []; }
  }

  /** @returns {Map<string, TaskHeader>} */
  function built() {
    if (!index) {
      const m = new Map();
      for (const id of ids()) { const t = get(id); if (t) m.set(id, headerOf(t)); }
      index = m;
    }
    return index;
  }

  // newest first; equal stamps keep id order
  function headers() {
    return [...built().values()].map(h => ({ ...h })).sort((a, b) => (b.updated || 0) - (a.updated || 0) || (a.id < b.id ? -1 : 1));
  }

  /** @param {Task} task */
  function write(task) {
    fs.mkdirSync(dir, { recursive: true });
    const file = fileOf(task.id);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(task, null, 2));
    fs.renameSync(tmp, file);
  }

  /** @param {Task} task */
  function save(task) {
    for (const s of task.steps || []) {
      if (s && s.result && typeof s.result.text === 'string' && s.result.text.length > RESULT_CAP) s.result.text = s.result.text.slice(0, RESULT_CAP);
    }
    task.updated = now();
    try { write(task); } catch (err) { index = null; throw err; }
    index?.set(task.id, headerOf(task));
  }

  /** @param {unknown} id */
  function remove(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return;
    try { fs.unlinkSync(fileOf(id)); } catch { /* already gone */ }
    try { fs.rmSync(path.join(dir, id), { recursive: true, force: true }); } catch { /* best effort */ }
    index?.delete(id);
  }

  // a file for one step of a task (name: "s2.jpg"), written atomically; returns its full path
  /** @param {string} id @param {string} name @param {Buffer} data */
  function saveFile(id, name, data) {
    if (!ID_RE.test(String(id)) || !FILE_RE.test(String(name))) throw new Error('bad task file name');
    const folder = path.join(dir, id);
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, name);
    fs.writeFileSync(file + '.tmp', data);
    fs.renameSync(file + '.tmp', file);
    return file;
  }

  const list = () => headers().map(h => ({ id: h.id, title: h.title, status: h.status, updated: h.updated }));

  function prune() {
    const t0 = now();
    let tasks = headers();
    for (const t of tasks) if (isFinished(t) && t0 - (t.updated || 0) > TTL_MS) remove(t.id);
    tasks = headers();
    const finished = tasks.filter(isFinished).sort((a, b) => (a.updated || 0) - (b.updated || 0));
    let excess = tasks.length - (MAX_TASKS - 1);
    for (const t of finished) {
      if (excess <= 0) break;
      remove(t.id);
      excess--;
    }
    if (excess > 0) throw new Error(`Too many open tasks (${MAX_TASKS}). Finish or cancel one first.`);
  }

  /** @param {{ title: string, steps: Task['steps'], origin: Task['origin'] }} o @returns {Task} */
  function create({ title, steps, origin }) {
    prune();
    let id;
    do { id = 'k' + now().toString(36) + (seq++).toString(36); } while (fs.existsSync(fileOf(id)));
    const t0 = now();
    /** @type {Task} */
    const task = { id, v: 1, title, status: 'planned', origin, created: t0, updated: t0, replans: 0, steps };
    save(task);
    return task;
  }

  function sweep() {
    let n = 0;
    for (const h of headers()) {
      if (h.status !== 'running') continue;
      const t = get(h.id);
      if (!t) continue;
      setStatus(t, 'interrupted', 'restart', { log });
      try { save(t); n++; } catch (err) { log(`task ${t.id} sweep save failed: ${err.message}`); }
    }
    return n;
  }

  return { create, get, save, list, headers, remove, sweep, saveFile };
}

module.exports = { createTaskStore, headerOf, MAX_TASKS, TTL_MS, RESULT_CAP };
