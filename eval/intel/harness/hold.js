'use strict';
// Holds a detached task at the start of one tool, so a scenario can act while the task is mid-run, and kills it the way a dying process would.
// A detached task runs on its own: without a hold it ends before the next step of a scenario starts, and nothing can pause, interrupt or crash it. hold(name) arms a gate on the
// task runner's NEXT call of that tool (a model's own call never passes through here: it is the runner's tools.run that asks pass()). The gate sits before the tool registry, so
// the registry's timeout does not run while it is closed, and after the runner has saved the step as `running` (the write-ahead record): a kill at the gate leaves exactly what a
// killed process leaves, a step `running` on disk.
//   hold(name) -> { reached, release, cancel }   reached resolves when the runner is at the gate; release lets the tool run; cancel disarms a gate nobody reached
//   kill()                                        the process dies: every closed gate rejects, and pass() rejects from then on, so nothing more is run or saved
const killed = () => new Error('the process was killed');

function createHolds() {
  const armed = new Map();   // tool name -> gate
  let dead = false;
  return {
    get dead() { return dead; },
    hold(name) {
      const gate = { used: false };
      gate.reached = new Promise(resolve => { gate.reach = resolve; });
      gate.opened = new Promise((resolve, reject) => { gate.open = resolve; gate.fail = reject; });
      gate.opened.catch(() => {});   // killed while nothing waits on it
      armed.set(name, gate);
      const disarm = () => { if (armed.get(name) === gate) armed.delete(name); };
      return { reached: gate.reached, release: () => { disarm(); gate.open(); }, cancel: disarm };
    },
    async pass(name) {
      if (dead) throw killed();
      const gate = armed.get(name);
      if (!gate || gate.used) return;
      gate.used = true;
      gate.reach();
      await gate.opened;
    },
    kill() {
      dead = true;
      for (const gate of armed.values()) gate.fail(killed());
      armed.clear();
    },
  };
}

module.exports = { createHolds };
