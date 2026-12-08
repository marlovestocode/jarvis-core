const { skillTools } = require('../../tools/skills');
const { MATH, SCIENCE, UNITS, DATES } = require('../../brain/router');
const { own } = require('../util');

// the router's MATH matches "comput" as in "computer"; "restart the computer" is not a math request
const mathText = { test: t => MATH.test(String(t).replace(/\bcomputers?\b/gi, ' ')) };

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'what\'s 15 times 37',
  'convert 30 celsius to fahrenheit',
  'how many ounces in a pound',
  'what day of the week was July 4 1976',
  'divide 1200 by 7',
  'what\'s 8 percent sales tax on 45',
  'speed of light',
  'how many weeks until June',
];

function createGroup() {
  return { id: 'math', phrasings: PHRASINGS, label: 'Math, units, dates, science constants', triggers: [
    { re: /\d+(?:\.\d+)?\s*(?:times|plus|minus|divided by|multiplied by)\s*\d|\bhow many (?:ounces?|pounds?|inch(?:es)?|feet|foot|yards?|miles?|kilometers?|km|meters?|centimeters?|grams?|kilograms?|liters?|gallons?|cups?|teaspoons?|tablespoons?) (?:are )?(?:in|per|is)\b/i, w: 3 },
    { re: /\b(?:avogadro|planck|boltzmann|gravitational constant|electron mass|proton mass|elementary charge)\b/i, w: 3 },
    { re: mathText, w: 3 }, { re: SCIENCE, w: 3 }, { re: UNITS, w: 3 }, { re: DATES, w: 3 },
    // algebra written out: "expand (x+1)^2", "x^2 < 9", "2x + y = 1", "solve the inequality"
    { re: /\b(?:simplify|expand|factori[sz]e|multiply out)\b[^.?!]{0,40}[a-z]\s*(?:\^|[-+*/]\s*\d)|\b[a-z]\s*\^\s*\d|\d[a-z]\b\s*[-+=<>]|\b(?:inequalit|quadratic|polynomial|system of (?:linear )?equations)/i, w: 3 },
  ], tools: skillTools().map(t => own(t)) };
}

module.exports = { createGroup };
