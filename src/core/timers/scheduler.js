// One setTimeout to the next due timer, re-armed on add/cancel. Fired items leave the store first,
// then `timer { id, label, kind, due, missed }` goes on the bus (speaking is the proactive engine's job).
// start() on boot: items already past due fire once with missed:true, the rest are armed.
const { nextDue } = require('./recur');
const MAX_DELAY = 2 ** 31 - 1;   // setTimeout limit; longer waits are re-armed in chunks
const LATE_MS = 60e3;            // fired this late (PC asleep) → said as missed, not "it's 7:00"

const labelKey = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ')
  .replace(/\b(?:the|my|a|an|for|timer|timers|alarm|alarms|reminder|reminders)\b/g, ' ').replace(/\s+/g, ' ').trim();

function createScheduler({ store, bus, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, maxDelayMs = MAX_DELAY, log = () => {} }) {
  let handle = null;
  let running = false;

  const watchers = new Set();   // sync.js: told after every change, so a waiting phone hears of it
  const changed = () => { for (const fn of watchers) { try { fn(); } catch { /* a watcher's own problem */ } } };

  // phones: the phones that had it (sync.js), for who rings it
  function emit(t, missed) {
    bus.emit('timer', { id: t.id, label: t.label, kind: t.kind, due: t.due, missed, ...(t.phones?.length ? { phones: t.phones } : {}) });
  }

  // fire everything due; missed = it came due while the app was not running
  function fireDue(missed) {
    let n = 0;
    for (const t of store.list().filter(x => x.due <= now()).sort((a, b) => a.due - b.due)) {
      try { store.remove(t.id); } catch (err) { log(`timer ${t.id} could not be removed: ${err.message}`); }
      emit(t, missed || now() - t.due > LATE_MS);
      // a repeating one is put back for its next occurrence, counted from now: a PC that was off fires it once, not once per missed day
      if (t.repeat) {
        const due = nextDue(t.repeat, now());
        // the same id (and the phones that have it), so a phone that rang it too keeps the same one
        if (due) { try { store.add({ id: t.id, kind: t.kind, label: t.label, due, created: now(), repeat: t.repeat, phones: t.phones }); } catch (err) { log(`repeat of ${t.id} could not be saved: ${err.message}`); } }
      }
      n++;
    }
    if (n) changed();
    return n;
  }

  function arm() {
    if (handle !== null) { clearTimer(handle); handle = null; }
    if (!running) return;
    const list = store.list();
    if (!list.length) return;
    const next = Math.min(...list.map(t => t.due));
    handle = setTimer(() => { handle = null; fireDue(false); arm(); }, Math.min(Math.max(0, next - now()), maxDelayMs));
  }

  function start() {
    running = true;
    const fired = fireDue(true);
    arm();
    return { fired, armed: store.list().length };
  }

  // id: a phone's own id for a timer it made (sync.js); otherwise the store makes one
  function add({ id, kind, label = '', due, repeat, phones }) {
    const t = store.add({ ...(id ? { id } : {}), kind, label: String(label || '').trim(), due, created: now(), ...(repeat ? { repeat } : {}), ...(phones ? { phones } : {}) });
    arm();
    changed();
    return t;
  }

  // a phone rang it already (sync.js 'done'): it leaves quietly, nothing on the bus. A repeating one moves to its next time.
  function done(id) {
    const t = store.get(id);
    if (!t) return null;
    store.remove(id);
    if (t.repeat) {
      const due = nextDue(t.repeat, Math.max(now(), t.due));
      if (due) { try { store.add({ id: t.id, kind: t.kind, label: t.label, due, created: now(), repeat: t.repeat, phones: t.phones }); } catch (err) { log(`repeat of ${t.id} could not be saved: ${err.message}`); } }
    }
    arm();
    changed();
    return t;
  }

  // cancel({ id } | { label } | { all: true }) → the removed timers
  function cancel({ id, label, all } = {}) {
    const list = store.list();
    let hit = [];
    if (all) hit = list;
    else if (id) hit = list.filter(t => t.id === id);
    else if (label !== undefined) {
      const k = labelKey(label);
      hit = list.filter(t => labelKey(t.label) === k && k);
      if (!hit.length && k) hit = list.filter(t => { const l = labelKey(t.label); return l && (l.includes(k) || k.includes(l)); });
    }
    for (const t of hit) store.remove(t.id);
    arm();
    if (hit.length) changed();
    return hit;
  }

  function stop() {
    running = false;
    if (handle !== null) { clearTimer(handle); handle = null; }
  }

  return { start, add, cancel, done, mark: (id, phone) => store.mark?.(id, phone) === true, get: id => store.get(id),
    onChange: fn => { watchers.add(fn); return () => watchers.delete(fn); }, list: () => store.list().sort((a, b) => a.due - b.due), stop };
}

module.exports = { createScheduler };
