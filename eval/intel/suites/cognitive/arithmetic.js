'use strict';
// COG-DOMAIN, arithmetic: five rows where the common mistake is a different final number. Each comment shows the exact computation (checked with node, see the task
// report) and the wrong answers the row excludes. A wrong value that a correct working can state on the way is an exclude only as the reply's LAST number ({ end }).
const { numeric, domainRows } = require('./common');

function arithmetic() {
  return domainRows('arithmetic', [
    // 80 * 0.75 = 60; 60 * 1.08 = 64.80. Wrong: the two rates combined as 1 - 0.25 + 0.08 (80 * 0.83 = 66.40); the tax taken off like a second discount (60 * 0.92 = 55.20)
    { text: 'A jacket costs $80. It is discounted by 25 percent, and then the discounted price is taxed at 8 percent. What is the final price, in dollars?', ...numeric(64.8, 0.005, [66.4, 55.2]) },
    // the ball costs x, the bat x + 1.00: 2x + 1.00 = 1.10, so x = 0.05 = 5 cents. Wrong: 10 cents (the "obvious" answer; 1.10 - 1.00 = 0.10 is a step of the working)
    { text: 'A bat and a ball cost $1.10 in total. The bat costs $1.00 more than the ball. How much does the ball cost, in cents?', ...numeric(5, 0.01, [{ end: 10 }]) },
    // 90 / 6 = 15 each; 90 / 9 = 10 each; 15 - 10 = 5. Wrong: 30 (the three newcomers' share of 90, a step of the working), 7.5 (half of the split)
    { text: 'Six friends share a $90 bill equally. Then three more friends join and the same $90 is split equally among all nine. How many dollars less does each of the original six pay now?', ...numeric(5, 0.01, [{ end: 30 }, 7.5]) },
    // multiplication and division before addition and subtraction: 6 * 7 = 42; 12 / 4 = 3; 8 + 42 - 3 = 47. Wrong: evaluated strictly left to right, ((8 + 6) * 7 - 12) / 4 = (98 - 12) / 4 = 21.5
    { text: 'What is 8 + 6 * 7 - 12 / 4?', ...numeric(47, 0.01, [21.5]) },
    // 1000 * 1.1^3 = 1331 (1100, then 1210, then 1331). Wrong: simple interest, 1000 + 3 * 100 = 1300 (a contrast a correct reply may draw, so only as the last number); 1310 (the interest compounded for the first year only)
    { text: 'I invest $1000 at 10 percent interest, compounded once a year. How much money do I have after 3 years, in dollars?', ...numeric(1331, 0.5, [{ end: 1300 }, 1310]) },
  ]);
}

module.exports = { arithmetic };
