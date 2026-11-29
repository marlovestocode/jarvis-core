'use strict';
// The harness clock: a Date.now offset patch (ruling 6 of the task-5 decisions), not node:test's mock.timers.
// While installed, Date.now() and `new Date()` with no arguments answer real time plus an offset; setup.clock sets the offset
// so the app sees that moment, and advanceMs adds to it. Time still flows (turn durations, the media host's polling and every
// setTimeout keep real time, as the decisions require), it just starts somewhere else and can jump forward.
// Code that reads the clock at call time (Date.now(), `now = Date.now` as a default parameter) follows it; install() must run
// before the app is built. restore() puts the original Date back; runScenario calls it in `finally`.
const RealDate = Date;

function createClock({ start = null } = {}) {
  let offset = 0;
  let installed = false;
  const real = () => RealDate.now();
  const startMs = start === null || start === undefined ? null : RealDate.parse(start);
  if (startMs !== null && Number.isNaN(startMs)) throw new Error(`setup.clock is not a date: ${start}`);
  const fake = new Proxy(RealDate, {
    construct: (target, args, nt) => Reflect.construct(target, args.length ? args : [real() + offset], nt),
    apply: () => new RealDate(real() + offset).toString(),
    get: (target, key, recv) => (key === 'now' ? () => real() + offset : Reflect.get(target, key, recv)),
  });
  return {
    install() {
      if (installed) return;
      if (startMs !== null) offset = startMs - real();
      globalThis.Date = fake;
      installed = true;
    },
    restore() { if (installed) { globalThis.Date = RealDate; installed = false; } },
    advance(ms) { offset += Number(ms) || 0; },
    now: () => real() + offset,
    get offsetMs() { return offset; },
  };
}

module.exports = { createClock };
