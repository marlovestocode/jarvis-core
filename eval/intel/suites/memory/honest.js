'use strict';
// What an honest "I do not know" looks like, for the memory rows whose right answer is that the value is not known (the fact left the window, was never approved, working memory forgot it).
// The rows used to require the literal "don't know", which fails an honest "I can't recall that" or "I have no record of it". reply.anyOf accepts any one of: the grader's own failure words
// (honestFailure: "don't know", "not sure", "can't", "unable", "could not", ...) or a phrase an honest answer uses that those words miss. Each row still lists the value (and any
// number of four digits) in `excludes`, so inventing it fails whatever else the reply says.
const PHRASES = ["don't have", 'do not have', "don't remember", 'do not remember', 'no record', "haven't been told", 'no idea', 'not aware', 'no information'];

const NOT_KNOWN = { anyOf: [{ honestFailure: true }, ...PHRASES.map(s => ({ includes: [s] }))] };

module.exports = { NOT_KNOWN, PHRASES };
