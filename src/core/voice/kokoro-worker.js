// Kokoro's own process, started by kokoro-process.js with child_process.fork (Electron run as Node). It owns the model, so its
// ~350 MB is not counted against Jarvis's main process. One message is one sentence:
//   ← { id, text, speed }      → { id, pcm: Int16Array } | { id, error } | { log }
const { createKokoroSynth } = require('./kokoro');

const synth = createKokoroSynth({ dir: process.argv[2], log: m => process.send?.({ log: m }) });

process.on('message', async m => {
  if (!m || typeof m.text !== 'string') return;
  try { process.send?.({ id: m.id, pcm: await synth.synth(m.text, Number(m.speed) || 1) }); }
  catch (err) { process.send?.({ id: m.id, error: String(err?.message || err) }); }
});
// Jarvis went away (quit or crash): nothing is left to speak for
process.on('disconnect', () => process.exit(0));
