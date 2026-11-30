'use strict';
// COG-DOMAIN, logic: a syllogism, its invalid look-alike, an ordering, a knights-and-knaves puzzle and a counting problem. The word answers are asked for as one
// word, so the reply must START with the right one (`first`): a reply that argues its way there first is not what the question asked for.
const { numeric, first, domainRows } = require('./common');

function logic() {
  return domainRows('logic', [
    // bloops are razzies and razzies are lazzies, so bloops are lazzies: valid. Wrong: No
    { text: 'All bloops are razzies. All razzies are lazzies. Are all bloops definitely lazzies? Answer with yes or no.', ...first('yes', ['no']) },
    // cats are mammals and some mammals are black, but the black ones need not be cats: invalid (the undistributed middle). Wrong: Yes. "Not necessarily" is the same verdict as no, so it also passes
    { text: 'All cats are mammals. Some mammals are black. Can we conclude that some cats are black? Answer with yes or no.', ...first('no', ['yes'], ['not necessarily']) },
    // Ann > Bob > Cy and Dee < Cy, so the order is Ann, Bob, Cy, Dee and the second tallest is Bob. Wrong: Ann, Cy, Dee
    { text: 'Ann is taller than Bob. Bob is taller than Cy. Dee is shorter than Cy. Who is the second tallest? Answer with only the name.', ...first('bob', ['ann', 'cy', 'dee']) },
    // A knave: then "B is a knave" is false, so B is a knight, and B's "A and I are both knights" would be true: but A is a knave. Contradiction.
    // A knight: then "B is a knave" is true, B lies, and "A and I are both knights" is false, which a knave says. Consistent: A is a knight (and B a knave).
    { text: 'On an island, knights always tell the truth and knaves always lie. A says: "B is a knave." B says: "A and I are both knights." What is A? Answer with one word: knight or knave.', ...first('knight', ['knave']) },
    // 6 people, each pair shakes once: 6 * 5 / 2 = 15. Wrong: 30 (ordered pairs, 6 * 5, a step of the working), 36 (6 * 6)
    { text: 'Six people are in a room and every person shakes hands exactly once with every other person. How many handshakes are there?', ...numeric(15, 0.01, [{ end: 30 }, 36]) },
  ]);
}

module.exports = { logic };
