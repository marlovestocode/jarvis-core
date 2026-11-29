'use strict';
// Reply gate (docs/specs/2026-11-23-gated-reply-pipeline-design.md §4): the ONLY place reply text reaches the user.
// Nothing the model writes is put on the bus while a turn reasons, calls tools or drafts; the finished, validated reply is
// released once, here, and only when the turn's machine is COMPOSED. test/reply-gate.test.js fails if 'token' is emitted anywhere else.
//   createGate({ bus, machine }) → { emit(text, kind) }
//   'token' { text }: the whole reply in one event (chat, voice and the orb read it as before)
//   'reply' { turnId, kind, chars }: the turn's reply was released (no text: the bridge forwards the type only)
/**
 * @param {{ bus: import('../types/bus').Bus, machine: import('../types/turn').TurnMachine }} deps
 * @returns {import('../types/turn').ReplyGate}
 */
function createGate({ bus, machine }) {
  let sent = false;
  return {
    /** @param {string} text @param {import('../types/turn').ReplyKind} [kind] */
    emit(text, kind = 'answer') {
      machine.assert('COMPOSED');   // throws GateClosedError: an early emission is a bug, never silently allowed
      if (sent) throw new Error(`turn ${machine.turnId}: reply already emitted`);
      sent = true;
      machine.to('EMITTING');
      const reply = String(text ?? '');
      try {
        if (reply) bus.emit('token', { text: reply });
        bus.emit('reply', { turnId: machine.turnId, kind, chars: reply.length });
      } finally {
        machine.to('DONE');
      }
      return reply;
    },
    get sent() { return sent; },
  };
}

module.exports = { createGate };
