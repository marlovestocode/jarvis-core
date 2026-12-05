'use strict';
// Hold-to-talk recorder (phone app, Phase 2). Runs in the audio thread: hands the page each block of mono samples and a level for the
// ring. Down-samples to 16 kHz itself when the phone would not open the audio context at 16 kHz (a plain average per output sample).
class Rec extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;   // input samples per output sample
    this.acc = 0; this.sum = 0; this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    let peak = 0;
    let out;
    if (this.step <= 1.0001) out = ch.slice(0);
    else {
      const o = [];
      for (let i = 0; i < ch.length; i++) {
        this.sum += ch[i]; this.n++; this.acc += 1;
        if (this.acc >= this.step) { o.push(this.sum / this.n); this.acc -= this.step; this.sum = 0; this.n = 0; }
      }
      out = Float32Array.from(o);
    }
    for (let i = 0; i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > peak) peak = a; }
    this.port.postMessage({ pcm: out, peak }, [out.buffer]);
    return true;
  }
}
registerProcessor('rec', Rec);
