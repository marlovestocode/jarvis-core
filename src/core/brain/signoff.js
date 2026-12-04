'use strict';
// The fine-tuned model ends many replies with "Very good." although the prompt says it is not a sign-off. The reply gate holds the
// whole reply until it is checked, so the trailing sign-off ("Very good", ", sir" / ", <name>" allowed) is cut from the finished text
// before it is shown, spoken or saved. A reply that is only "Very good." is kept, and "Very good" earlier in a reply is left alone.
const TRAILING = /([.!?…])\s+very good[,.!]*(?:\s*,?\s*[\p{L}'’]{1,20})?[.!]*\s*$/iu;

/** @param {string} text @returns {string} */
function stripSignoff(text) {
  const s = String(text ?? '');
  const m = TRAILING.exec(s);
  return m ? s.slice(0, m.index + 1) : s;
}

module.exports = { stripSignoff };
