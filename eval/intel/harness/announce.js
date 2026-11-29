'use strict';
// The harness's stand-in for the proactive engine (src/core/proactive/engine.js), which main.js hands the task runner: its presence is what makes a task run DETACHED, and a
// detached task's end ("Your task X is done", a failure, a question for a yes) is said through it. The real engine speaks and notifies as well and holds an item while the user talks;
// the one part that matters to a scenario is kept: the item becomes an assistant message of the chat (main.js appendHistory, proactive:true), so the next turn's model sees it.
// push(item) records { kind, text, key, ask, owner } and appends the message the way main.js does: held by the running turn (orc.append) or saved to the session. owner() says which
// step began the run the item belongs to, and run.js puts the announcement in that step's turn (a task's words belong to the turn that started it).
function createAnnouncer({ orc, sessions, sessionId = () => null, owner = () => null }) {
  const items = [];
  return {
    items,
    push(item = {}) {
      if (!item.text) return;
      items.push({ kind: item.kind ?? 'info', text: String(item.text), key: item.key ?? null, ask: item.ask === true, owner: owner() });
      const id = sessionId();
      if (!id) return;
      const msg = { role: 'assistant', content: String(item.text), proactive: true };
      if (orc.append(id, msg)) return;   // a turn is running on the session and saves the message itself
      const s = sessions.load(id);
      if (s) { s.messages.push(msg); sessions.save(s); }
    },
  };
}

module.exports = { createAnnouncer };
