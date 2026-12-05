'use strict';
// Small things the trip service and the leg builder both need, defined once.
const { LIMITS } = require('./store');

const TOMTOM_DAILY = LIMITS.tomtom.max;   // the store's own daily limit for non-tile TomTom calls
const QUOTA_FLOOR = 50;                    // below this many TomTom calls left, optional calls (departure samples, drive times to saved places) wait
const norm = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

module.exports = { TOMTOM_DAILY, QUOTA_FLOOR, norm };
