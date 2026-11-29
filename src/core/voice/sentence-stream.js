// Sentence-by-sentence playback shared by the neural voices: each pushed sentence starts synthesizing at once, and sentences
// play in order while later ones are still being made, so speech starts after the first sentence.
//   createSentenceStream({ synth, toPcm, discard, play, sampleRate, signal })
//     synth(text) → Promise<T>     start making one sentence (Piper: a WAV path; Kokoro: the samples)
//     toPcm(T) → Int16Array         the samples to play
//     discard(T)                    a made sentence that will never play (Piper deletes its WAV)
//     play(pcm, rate, { signal, onLevel }) → Promise   supplied by the app (renderer audio)
//   → { push(text), end(), finishSentence(), levels: AsyncIterable<number>, done: Promise }

// small async queue usable with for-await
function channel() {
  const items = [], waiters = [];
  let closed = false;
  return {
    put(v) { if (closed) return; const w = waiters.shift(); if (w) w({ value: v, done: false }); else items.push(v); },
    close() { closed = true; while (waiters.length) waiters.shift()({ value: undefined, done: true }); },
    [Symbol.asyncIterator]() {
      return { next: () => (items.length ? Promise.resolve({ value: items.shift(), done: false }) : closed ? Promise.resolve({ value: undefined, done: true }) : new Promise(r => waiters.push(r))) };
    },
  };
}

function createSentenceStream({ synth, toPcm, discard = () => {}, play, sampleRate, signal }) {
  const levels = channel();
  const jobs = [];
  let ended = false, wake = null;
  let finishing = false;   // finishSentence(): end the sentence now playing, drop the rest
  const kick = () => { if (wake) { const w = wake; wake = null; w(); } };

  let taken = 0;   // jobs whose result was played or discarded
  const done = (async () => {
    try {
      for (let i = 0; ; i++) {
        while (i >= jobs.length && !ended && !finishing && !signal?.aborted) await new Promise(r => { wake = r; });
        if (signal?.aborted || finishing || i >= jobs.length) break;
        let made;
        try { made = await jobs[i]; } catch (err) { if (signal?.aborted || finishing) break; throw err; }
        taken = i + 1;
        if (signal?.aborted || finishing) { discard(made); break; }
        await play(toPcm(made), sampleRate, { signal, onLevel: v => levels.put(v) });
      }
    } finally {
      levels.close();
      // a cut reply: the engine still makes the queued sentences, and nothing else would clean those up
      for (const job of jobs.slice(taken)) job.then(discard, () => {});
    }
  })();
  signal?.addEventListener('abort', kick, { once: true });

  return {
    push(text) {
      const t = String(text || '').replace(/\s+/g, ' ').trim();
      if (!t || ended || finishing || signal?.aborted) return;
      const job = synth(t);
      job.catch(() => {});
      jobs.push(job);
      kick();
    },
    end() { ended = true; kick(); },
    // soft stop: the sentence now playing ends naturally, queued ones are dropped
    finishSentence() { finishing = true; kick(); return done.catch(() => {}); },
    levels,
    done,
  };
}

module.exports = { createSentenceStream };
