'use strict';
// Turn queue (gated-reply spec §5, blueprint O6/S3): one turn runs at a time (the orchestrator's session, memory and tool state are per
// turn, and so is the model), and a request that arrives meanwhile WAITS instead of being rejected with BUSY. The next turn is chosen by lane,
// voice > text > remote, first come first served inside a lane; inside one session arrival order always holds (only a session's oldest
// waiter is a candidate, so a later voice message never overtakes the typed one before it). A waiter that is not served within its lane's
// cap gives up: the caller answers "busy" (QUEUE_WAIT_MS).
//   createTurnQueue({ waitMs }) → { enter({ sessionId, lane }) → Promise<{ ok: true, release } | { ok: false, waitedMs }>, active, pending }
const { LANES } = require('./arbiter');
const PRIORITY = new Map(LANES.map((l, i) => [l, i]));

// How long a request may wait for the running turn, by lane:
//   remote 60 s: decided by the user (a Discord message that arrives during a voice turn waits up to a minute, then gets "busy, try again in a minute")
//   text 30 s: the chat box is typed into while JARVIS is mid-turn; a voice turn is at most 20 s (budget.js), so 30 s covers it and one more turn behind it
//   voice 20 s: a spoken request is stale after about that long (the controller answers "say it again")
const QUEUE_WAIT_MS = Object.freeze({ voice: 20000, text: 30000, remote: 60000 });
const BUSY_REPLY = "I'm busy with something else right now, try again in a minute.";

/** @param {{ waitMs?: Partial<Record<string, number>>, now?: () => number }} [opts] */
function createTurnQueue({ waitMs = {}, now = () => Date.now() } = {}) {
  /** @type {{ sessionId: string | null, lane: string } | null} */
  let active = null;
  /** @type {Array<{ sessionId: string | null, lane: string, seq: number, at: number, timer: any, grant: () => void }>} */
  const waiting = [];
  let seq = 0;
  const capOf = lane => waitMs[lane] ?? QUEUE_WAIT_MS[lane] ?? QUEUE_WAIT_MS.text;
  const rank = lane => PRIORITY.get(lane) ?? PRIORITY.get('text');

  function next() {
    if (active || !waiting.length) return;
    // only a session's oldest waiter may go (a request without a session is its own session)
    const heads = waiting.filter((w, i) => w.sessionId == null || waiting.findIndex(x => x.sessionId === w.sessionId) === i);
    heads.sort((a, b) => rank(a.lane) - rank(b.lane) || a.seq - b.seq);
    heads[0].grant();
  }

  return {
    /** @param {{ sessionId?: string | null, lane: string }} who */
    enter({ sessionId = null, lane }) {
      return new Promise(resolve => {
        const w = { sessionId, lane, seq: seq++, at: now(), timer: null, grant: () => {} };
        w.grant = () => {
          clearTimeout(w.timer);
          waiting.splice(waiting.indexOf(w), 1);
          const me = { sessionId, lane };
          active = me;
          let done = false;
          resolve({ ok: true, release() { if (done) return; done = true; if (active === me) { active = null; next(); } } });
        };
        w.timer = setTimeout(() => {
          const i = waiting.indexOf(w);
          if (i < 0) return;
          waiting.splice(i, 1);
          resolve({ ok: false, waitedMs: now() - w.at });
        }, capOf(lane));
        if (typeof w.timer?.unref === 'function') w.timer.unref();
        waiting.push(w);
        next();
      });
    },
    get active() { return active; },
    get pending() { return waiting.length; },
  };
}

module.exports = { createTurnQueue, QUEUE_WAIT_MS, BUSY_REPLY };
