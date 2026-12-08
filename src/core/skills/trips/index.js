// Trips and commute: drive plans with live traffic, stops and fuel, saved places, the car, and when to leave. Without the trips dependency
// (the trips plugin failed) the group is left out; without a TomTom key it stays but says how to set one (status).
const { createTripTools } = require('../../tools/trips');
const { own } = require('../util');

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'how long to drive to Dallas',
  'when do I need to leave for my appointment',
  'cheapest gas on the way to Austin',
  'find a place to eat on my route',
  'how\'s my commute looking',
  'save work as 500 Main Street',
  'plan a road trip to San Antonio',
  'how much gas will the trip take',
];

function createGroup({ trips } = {}) {
  if (!trips) return null;
  const status = () => (trips.hasKey?.() ? { ok: true, detail: 'TomTom key set' } : { ok: false, detail: 'no TOMTOM_API_KEY set (see docs/trips.md)' });
  return { status, id: 'trips', phrasings: PHRASINGS, label: 'Drive plans, traffic, stops, fuel and commute time', summary: 'Drive plans with live traffic, gas and food stops, fuel cost, saved places, the car and commute time.', examples: ['how long to drive to Dallas', 'where should I stop for gas on the way', 'when do I need to leave for my appointment', 'save home as 12 Oak Street'], triggers: [
    { re: /\b(?:how long (?:to|does it take to|would it take to) (?:drive|get)|(?:drive|route|directions?) (?:to|from)|leave for|when (?:do|should|must) i (?:need to )?(?:leave|go)|(?:gas|fuel|rest|food) stop|stop(?:s|ping)? (?:for|to get) (?:gas|fuel|food|a (?:break|rest|bite))|stops? (?:on|along) the way|(?:traffic|commute) (?:to|from|time|now)|(?:how|what)(?:'s| is) (?:the )?traffic|my (?:car|vehicle) is|miles per gallon|\bmpg\b)\b/i, w: 3 },
    // the car said plainly ("I'm in a 1996 Buick LeSabre", "I drive a 2012 Ford F-150") and how far a place is: these went to plain chat
    // and Jarvis answered without his trip tools (phone, 2026-12-06)
    { re: /\bi(?:'m| am)? (?:in|driv(?:e|ing)|have|own|got) an? (?:(?:19|20)\d\d\b|[a-z-]+ [a-z0-9-]+ (?:19|20)\d\d\b)|\bhow far (?:am i|are we|is it)\b|\bhow far\b[^?]{0,40}\bfrom (?:here|me|home)\b|\bdistance (?:to|from)\b/i, w: 3 },
    { words: ['commute', 'mpg'], w: 2 },
    { words: ['drive', 'driving', 'trip', 'route', 'traffic', 'tank', 'car', 'vehicle'], w: 1 },
  ], tools: createTripTools(trips).map(t => own(t, [], t.untrusted ? { untrusted: true } : {})) };
}

module.exports = { createGroup };
