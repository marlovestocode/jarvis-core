// A fake clock for the voice controller's injected `now` / `setTimer` / `clearTimer` (and for test doubles that sleep).
// Nothing moves until advance(ms) is called: timers due inside the window fire in order, and the promise chains they start
// are settled (setImmediate hops) before the next one, so a test sees the same order every run.
function createFakeClock() {
  let t = 0, seq = 0;
  const timers = new Map();
  const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r)); };
  const clock = {
    now: () => t,
    setTimer(fn, ms = 0) { const id = ++seq; timers.set(id, { id, fn, at: t + Math.max(0, ms) }); return id; },
    clearTimer(id) { timers.delete(id); },
    sleep: ms => new Promise(r => clock.setTimer(r, ms)),
    settle,
    pending: () => timers.size,
    async advance(ms = 0) {
      const end = t + ms;
      await settle();
      for (;;) {
        const due = [...timers.values()].filter(x => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        timers.delete(due.id);
        t = Math.max(t, due.at);
        due.fn();
        await settle();
      }
      t = end;
      await settle();
    },
    // the options createVoiceController takes
    opts() { return { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer }; },
  };
  return clock;
}

module.exports = { createFakeClock };
