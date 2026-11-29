'use strict';
// Tool playback of the replay re-run (F2): what the owner's real tools answered in a recorded turn, handed back when the model calls the same tool again, so a re-run needs no real tool,
// no network and no PC action. It never invents a result: a call the recording does not hold gets null, and the harness (../harness/core.js `playback`) turns that into the failure
// "not recorded (eval replay)" and marks the trace unreplayable.
//   createPlayback(tools)   tools = { name, args, text, ok }[] (a Turn's tools, ./history.js) -> (name, args) -> { ok, text } | null
// A call matches a recorded one on its name plus its args as stableJson (the key order of an object does not matter), with the whitespace around every string value trimmed. Any other difference,
// a value, an extra or a missing key, makes it a miss. Calls with the same key are answered in the order they were recorded; a call made more often than it was recorded gets the last
// answer again (the same call, the same recorded answer, nothing new made up).
const { stableJson } = require('../harness/env');

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const trimmed = v => (typeof v === 'string' ? v.trim() : Array.isArray(v) ? v.map(trimmed) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trimmed(x)])) : v);
const keyOf = (name, args) => `${name}\0${stableJson(trimmed(isObject(args) ? args : {}))}`;

function createPlayback(tools = []) {
  const recorded = new Map();   // key -> { answers: { ok, text }[], next }
  for (const t of tools) {
    const key = keyOf(String(t.name), t.args);
    if (!recorded.has(key)) recorded.set(key, { answers: [], next: 0 });
    recorded.get(key).answers.push({ ok: t.ok === true, text: String(t.text ?? '') });
  }
  return (name, args) => {
    const entry = recorded.get(keyOf(String(name), args));
    if (!entry) return null;
    const answer = entry.answers[Math.min(entry.next++, entry.answers.length - 1)];
    return { ok: answer.ok, text: answer.text };
  };
}

module.exports = { createPlayback };
