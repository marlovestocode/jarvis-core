'use strict';
// The seeded random source of every generator. mulberry32: a 32-bit state, one multiply-xorshift round per draw. Nothing in eval/intel/gen
// may call Math.random; the same seed must give the same scenarios, byte for byte.

// FNV-1a over the code points: a string seed becomes a 32-bit one
const hashSeed = text => { let h = 2166136261; for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

// rng(seed) → () => a number in [0, 1). A number seed is taken as an unsigned 32-bit integer, any other value is hashed as text.
function rng(seed = 1) {
  let a = (typeof seed === 'number' && Number.isFinite(seed) ? Math.trunc(seed) : hashSeed(seed)) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// one element of a non-empty array
function pick(r, arr) {
  if (!Array.isArray(arr) || !arr.length) throw new RangeError('pick: the array is empty');
  return arr[Math.floor(r() * arr.length)];
}

// an integer in [lo, hi], both included
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));

// a shuffled copy (Fisher-Yates)
function shuffle(r, arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

module.exports = { rng, pick, int, shuffle, hashSeed };
