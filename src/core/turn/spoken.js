'use strict';
// A model-written question or decline is spoken as it is: one line, no control characters, capped (discover.js already cleans it; this is
// the last fence before speech). It is never passed to a tool.
const SPOKEN_MAX = 200;
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+', 'g');   // C0, DEL, C1, line and paragraph separators
/** @param {unknown} v */
const spoken = v => (typeof v === 'string' ? v.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, SPOKEN_MAX).trim() : '');

module.exports = { spoken, SPOKEN_MAX };
