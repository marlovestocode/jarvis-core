'use strict';
// Presence: what JARVIS is doing right now, derived from the per-producer channels (blueprint S5):
//   turn.phase { turnId, source, phase: 'thinking'|'idle'|'error', detail? }   written by the orchestrator only
//   voice.mode { mode: 'idle'|'listening'|'speaking', detail? }                written by the voice controller only
//   mic.status { ok, reason }                                                  written by the mic (main.js)
// This module is the ONLY writer of the legacy 'state' event (orb, chat chip, bridge, livestate read it).
// A remote turn (source 'remote': Discord) never changes that event: it is busy for the model, not for the desktop.
//   createPresence({ bus }) → { presence(), onChange(fn), stop() }
//   presence() → { busy, localBusy, turn, voiceMode, mic }
//     busy: any turn is thinking, or the voice is not idle (a memory job yields to this)
//     localBusy: the same without remote turns (speech held for the user waits on this)
//     turn: the latest turn.phase { turnId, source, phase, detail } | null; voiceMode: 'idle' | 'listening' | 'speaking'; mic: { ok, reason } | null
//   onChange(fn) → off: fn(presence(), ev) after every input event, so a listener can also use it as an activity clock
const LOCAL = new Set(['text', 'voice']);

/** @typedef {import('./types/bus').Bus} Bus */
/** @typedef {import('./types/bus').Presence} Presence */
/** @typedef {import('./types/bus').PresenceSnapshot} PresenceSnapshot */
/** @typedef {import('./types/bus').TurnPhaseEvent} TurnPhaseEvent */
/** @typedef {import('./types/bus').LegacyState} LegacyState */

/**
 * @param {{ bus: Bus }} deps
 * @returns {Presence}
 */
function createPresence({ bus }) {
  /** @type {TurnPhaseEvent | null} */
  let turn = null;
  /** @type {PresenceSnapshot['voiceMode']} */
  let voiceMode = 'idle';
  /** @type {PresenceSnapshot['mic']} */
  let mic = null;
  /** @type {Set<(p: PresenceSnapshot, ev: import('./types/bus').AnyBusEvent) => void>} */
  const fns = new Set();

  /** @param {TurnPhaseEvent | null} t */
  const isLocal = t => !!t && LOCAL.has(t.source);
  /** @returns {PresenceSnapshot} */
  const present = () => {
    const thinking = turn?.phase === 'thinking';
    return {
      busy: thinking || voiceMode !== 'idle',
      localBusy: (thinking && isLocal(turn)) || voiceMode !== 'idle',
      turn: turn ? { ...turn } : null,
      voiceMode,
      mic: mic ? { ...mic } : null,
    };
  };
  /** @param {LegacyState} state @param {string} [detail] */
  const legacy = (state, detail) => bus.emit('state', detail ? { state, detail } : { state });
  /** @param {import('./types/bus').AnyBusEvent} ev */
  const changed = ev => {
    const p = present();
    for (const fn of [...fns]) {
      try { fn(p, ev); } catch { /* a listener must not break the others */ }
    }
  };

  const offs = [
    bus.on('turn.phase', ev => {
      turn = { turnId: ev.turnId, source: ev.source, phase: ev.phase, ...(ev.detail ? { detail: ev.detail } : {}) };
      if (isLocal(turn)) {
        if (ev.phase === 'thinking') legacy('thinking');
        else if (ev.phase === 'error') legacy('error', ev.detail);
        // a voice turn ends in the voice controller's hands (speaking, then idle); only a voice that is already idle is told here
        else if (ev.phase === 'idle' && !(turn.source === 'voice' && voiceMode !== 'idle')) legacy('idle');
      }
      changed(ev);
    }),
    bus.on('voice.mode', ev => {
      voiceMode = ev.mode;
      legacy(ev.mode, ev.detail);
      changed(ev);
    }),
    bus.on('mic.status', ev => {
      mic = { ok: !!ev.ok, reason: ev.reason };
      if (!ev.ok) legacy('idle', `Mic unavailable: ${ev.reason}`);
      changed(ev);
    }),
  ];

  return {
    presence: present,
    onChange(fn) { fns.add(fn); return () => fns.delete(fn); },
    stop() { for (const off of offs.splice(0)) off(); fns.clear(); },
  };
}

module.exports = { createPresence };
