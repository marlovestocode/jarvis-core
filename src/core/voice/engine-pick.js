// Picks the engine for a voice role: the configured one when it is available, else the next in FALLBACK that is, else None.
// Text-to-speech tries Kokoro, then Piper, then Windows speech, so a missing Kokoro still gets a neural voice.
// Falling back used to be silent (Piper missing → Windows voice with no word why); now each fallback logs
// one warning naming the reason, and again only if the reason changes.
const ROLE = { stt: 'Speech-to-text', tts: 'Text-to-speech', wake: 'Wake word' };
const FALLBACK = { tts: ['kokoro', 'piper', 'windows'] };

function createEnginePick({ registries, getConfig, log = () => {} }) {
  const last = {};   // kind → reason last warned about (null while the configured engine is in use)

  return function pick(kind) {
    const id = getConfig().engines?.[kind];
    const e = registries[kind].get(id);
    if (e && (!e.available || e.available())) { last[kind] = null; return e; }
    const fallback = (FALLBACK[kind] || ['windows']).filter(x => x !== id).map(x => registries[kind].get(x)).find(f => f && (!f.available || f.available()))
      || registries[kind].get('none');
    const why = e ? `${e.label || id} is not installed` : `no engine "${id}"`;
    if (last[kind] !== why) {
      last[kind] = why;
      log(`${ROLE[kind] || kind}: ${why}; using ${fallback.label || fallback.id}`);
    }
    return fallback;
  };
}

module.exports = { createEnginePick };
