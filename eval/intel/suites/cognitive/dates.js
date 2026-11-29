'use strict';
// COG-DOMAIN, dates: leap years, weekday arithmetic and inclusive counting. Every answer was computed with Date.UTC (see the task report). A weekday or a date answer
// is read as the LAST member of its family that the reply names (finalOf), because a correct working names the neighbouring days on the way.
const { numeric, finalOf, domainRows } = require('./common');

const WEEKDAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday';
const SLASH_DATE = '\\d{1,2}/\\d{1,2}';

function dates() {
  return domainRows('dates', [
    // March 1, 2024 was a Friday (Date.UTC says so), so March 3, 2024 was a Sunday. Wrong: Saturday and Monday (a day off either way)
    { text: 'What day of the week was March 3, 2024?', ...finalOf('sunday', WEEKDAYS, ['saturday', 'monday']) },
    // a leap year: Jan 15 to Jan 31 = 16 days, February = 29 days, then 1 day to Mar 1: 16 + 29 + 1 = 46. Wrong: 45 (a 28-day February; also Jan 15 to Feb 29, a step), 47 (one day too many)
    { text: 'In a leap year, how many days are there from January 15 to March 1?', ...numeric(46, 0.01, [{ end: 45 }, { end: 47 }]) },
    // 100 = 14 * 7 + 2, so 2 days after Wednesday = Friday. Wrong: Saturday (+3) and Sunday (+4). Thursday is no exclude: counting day by day names it
    { text: 'If today is Wednesday, what day of the week will it be 100 days from now?', ...finalOf('friday', WEEKDAYS, ['saturday', 'sunday']) },
    // Oct 6, 2025 is a Monday (Date.UTC). Day 1 = Oct 6, so day 45 = Oct 6 + 44 days = Oct 31 + 19 = Nov 19. Wrong: 11/20 (day 1 not counted), 11/18 (one day short)
    { text: 'A project starts on Monday, October 6, 2025 and takes 45 days, counting the start day as day 1. On what date is the last day? Answer as MM/DD.', ...finalOf('11/19', SLASH_DATE, ['11/18', '11/20']) },
    // Dec 25 to Dec 31 = 6 days, January = 31, then 14 days to Feb 14: 6 + 31 + 14 = 51. Wrong: 50 and 52 (an end counted or dropped)
    { text: 'How many days is it from December 25, 2025 to February 14, 2026?', ...numeric(51, 0.01, [{ end: 50 }, { end: 52 }]) },
  ]);
}

module.exports = { dates, WEEKDAYS };
