'use strict';
// COG-DOMAIN, reading comprehension: a short passage in the user text and a question whose answer needs one inference step from it (never a lookup). Every answer
// was computed with node (see the task report).
const { numeric, texty, finalOf, domainRows } = require('./common');
const { WEEKDAYS } = require('./dates');

const passage = (text, question) => `Passage: "${text}"\nQuestion: ${question}`;

function reading() {
  return domainRows('reading', [
    // Saturday closing = 18:00 - 2 h = 16:00. Wrong: 20:00 (two hours LATER). 18:00 is the weekday time, which a reply may state, so it is no exclude
    { text: passage('The museum opens at 10:00 and closes at 18:00 on weekdays. On Saturdays it closes two hours earlier. On Sundays it is closed.', 'At what time does the museum close on Saturday? Answer in 24-hour time as HH:MM.'), ...texty(['16:00'], ['20:00']) },
    // Maria = 2 * Lena = 2 * 9 = 18 (and 18 > Tom's 12, as the passage says). Wrong: 24 (twice Tom), 21 (Tom + Lena)
    { text: passage("Maria is older than Tom. Tom is 12. Maria is exactly twice as old as Tom's younger sister Lena, who is 9.", 'How old is Maria, in years?'), ...numeric(18, 0.01, [24, 21]) },
    // 9 loaves, every third free: 9 / 3 = 3 free, 6 paid, 6 * 4 = 24. Wrong: 32 (one free loaf only: 8 * 4), 28 (two free: 7 * 4). The no-discount 36 and the 12 saved are working, not excludes
    { text: passage('The bakery sells loaves for $4 each. On Fridays every third loaf is free.', 'A customer buys 9 loaves on a Friday. How much do they pay, in dollars?'), ...numeric(24, 0.01, [32, 28]) },
    // shipped Wednesday: business day 1 = Thursday, 2 = Friday, 3 = Monday. Wrong: Saturday and Sunday (calendar days counted); the working names Thursday and Friday, so the last weekday named decides
    { text: passage("Parcels are shipped on weekdays only. Delivery takes 3 business days after shipping, and business days are Monday to Friday. Priya's parcel was shipped on Wednesday.", 'On which day of the week does it arrive? Answer with the day.'), ...finalOf('monday', WEEKDAYS, ['saturday', 'sunday']) },
    // 42 muffins = 42 / 12 = 3.5 batches; 3.5 * 3 = 10.5 eggs, and eggs are sold singly, so 11. Wrong: 10 (rounded down), 12 (four whole batches: the question scales in proportion)
    { text: passage('A recipe makes 12 muffins and uses 3 eggs. Eggs are sold singly.', 'Dana scales the recipe in proportion to bake exactly 42 muffins. What is the smallest whole number of eggs she needs?'), ...numeric(11, 0.01, [{ end: 10 }, { end: 12 }]) },
  ]);
}

module.exports = { reading };
