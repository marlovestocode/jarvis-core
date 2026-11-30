// Writes the per-producer channels the way the old global 'state' values were written, so a test can say "thinking" or "speaking".
//   thinking: a local text turn starts; listening/speaking: the voice mode; idle: both end
function drive(bus, state, turnId = 't:0') {
  if (state === 'thinking') bus.emit('turn.phase', { turnId, source: 'text', phase: 'thinking' });
  else if (state === 'idle') { bus.emit('turn.phase', { turnId, source: 'text', phase: 'idle' }); bus.emit('voice.mode', { mode: 'idle' }); }
  else bus.emit('voice.mode', { mode: state });
}

module.exports = { drive };
