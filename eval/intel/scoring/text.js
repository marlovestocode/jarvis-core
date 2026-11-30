'use strict';
// plain(text): the text with the typographic characters a model or a phone keyboard writes folded to ASCII, so a matcher written with ' and " reads "I can’t do that" like
// "I can't do that". Every reply and user-text matcher of the scoring reads its text through this, once, before matching.
const plain = text => String(text ?? '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u00A0/g, ' ');

module.exports = { plain };
