const test = require('node:test');
const assert = require('node:assert/strict');
const { speakable, createSentenceSplitter } = require('../src/core/voice/speech-text');

test('speakable: markdown, code, LaTeX, symbols and units become plain speech', () => {
  assert.equal(speakable('**2.48 eV** is the *energy*.'), '2.48 electron volts is the energy.');
  assert.equal(speakable('# Result\n- one\n- two'), 'Result. one. two.');
  assert.equal(speakable('Run this:\n```js\nconsole.log(1)\n```\nDone.'), 'Run this: I put the code in the chat. Done.');
  assert.equal(speakable('Speed is 11.2 km/s, about 3 × 10⁸ m/s.'), 'Speed is 11.2 kilometers per second, about 3 times 10 to the 8 meters per second.');
  assert.equal(speakable('x² + √2 ≈ π'), 'x squared plus square root of 2 approximately pi');
  assert.equal(speakable('See [the docs](https://x.y) now'), 'See the docs now');
  assert.equal(speakable('It is 21°C, 45% load.'), 'It is 21 degrees Celsius, 45 percent load.');
  assert.equal(speakable(String.raw`$E = \frac{hc}{\lambda}$`), 'E equals hc over lambda');
});

test('splitter: whole sentences out as they complete; decimals and abbreviations are not breaks', () => {
  const s = createSentenceSplitter();
  assert.deepEqual(s.push('The energy is 2.'), []);
  assert.deepEqual(s.push('48 eV. That is gre'), ['The energy is 2.48 eV.']);
  assert.deepEqual(s.push('en light, e.g. a laser! Next'), ['That is green light, e.g. a laser!']);
  assert.deepEqual(s.push(' part?\nAnd'), ['Next part?']);
  assert.deepEqual(s.flush(), ['And']);
  assert.deepEqual(s.flush(), []);
});

test('splitter: a long run without a full stop is cut at a comma so speech starts early', () => {
  const s = createSentenceSplitter({ maxChars: 60 });
  const out = s.push('This is a long clause that keeps going and going, and then it continues more');
  assert.equal(out.length, 1);
  assert.match(out[0], /going,$/);
});

test('articulation: times, dates, money, ranges, abbreviations, acronyms, pauses', () => {
  const { speakable } = require('../src/core/voice/speech-text');
  const formal = { dialect: require('../src/core/voice/dialect').resolve({ dialect: 'british-formal' }) };
  assert.equal(speakable('Meeting at 3:05 PM, or 15:00, or 9am.', formal), 'Meeting at 3 oh 5 P M, or fifteen hundred, or 9 A M.');
  assert.equal(speakable('Released 2026-11-10 for $5.99, not $1.5 million.', formal), 'Released November tenth, twenty twenty-six for 5 dollars and 99 cents, not 1.5 million dollars.');
  assert.equal(speakable('Takes 10-20 ms on the GPU (about 4 GB); e.g. Chrome vs. Edge — fine.'),
    'Takes 10 to 20 milliseconds on the G P U, about 4 gigabytes. for example Chrome versus Edge, fine.');
  assert.equal(speakable('Song by Scrim feat. Ghostemane, #1 hit.'), 'Song by Scrim featuring Ghostemane, number 1 hit.');
  assert.equal(speakable('5 - 3 = 2'), '5 minus 3 equals 2');
});

test('humanize: contractions, no filler closers, no emoji; stressed forms are left alone', () => {
  const { humanize, speakable } = require('../src/core/voice/speech-text');
  assert.equal(humanize('I am unable to open it. Please let me know if you need anything else.'), "I'm unable to open it.");
  assert.equal(humanize('I cannot do that, and it does not work.'), "I can't do that, and it doesn't work.");
  assert.equal(humanize('Do not worry. You are right and we will not stop.'), "Don't worry. You're right and we won't stop.");
  assert.equal(humanize('I have been here. I have no timers. They have not replied.'), "I've been here. I have no timers. They haven't replied.");
  assert.equal(humanize('The volume is not muted. Is there anything else I can help with?'), "The volume isn't muted.");
  assert.equal(humanize('Hello 🙂 there.'), 'Hello there.');
  assert.equal(humanize('It is 21 degrees.'), 'It is 21 degrees.');
  assert.equal(speakable('I am sorry, I cannot. I hope this helps!'), "I'm sorry, I can't.");
});

test('years are read as years, slang is lifted to a formal register, and numbers that are not years are left alone', () => {
  const { speakable, humanize } = require('../src/core/voice/speech-text');
  const fd = require('../src/core/voice/dialect').resolve({ dialect: 'british-formal' });
  assert.equal(speakable('Founded in 1999 and renewed in 2026.'), 'Founded in nineteen ninety-nine and renewed in twenty twenty-six.');
  assert.equal(speakable('Back in 2005 it opened.'), 'Back in two thousand and five it opened.');
  assert.equal(speakable('The war of 1812 ended in 1815.'), 'The war of eighteen twelve ended in eighteen fifteen.');
  assert.equal(speakable('You have 2026 files and 1500 meters. By 1500 meters it ends.'), 'You have 2026 files and 1500 meters. By 1500 meters it ends.');
  assert.equal(humanize('Yeah, okay, I am gonna do it. Nope.', fd), "Yes, very well, I'm going to do it. No.");
  assert.equal(humanize('Awesome, no worries.', fd), 'Excellent, not at all.');
});

// ---- Phase 5: dialect and number style ----
const { resolve: dialectOf } = require('../src/core/voice/dialect');
const say = (t, speech) => speakable(t, { dialect: dialectOf({ dialect: 'british-formal', ...speech }) });
const sayDefault = (t, speech) => speakable(t, { dialect: dialectOf(speech) });

test('speech: big numbers, ordinals and glued units are read as a person says them', () => {
  assert.equal(say('It cost 1,234,567 dollars.'), 'It cost one million two hundred and thirty-four thousand five hundred and sixty-seven dollars.');
  assert.equal(say('About 2,500 files.', { dialect: 'neutral' }), 'About two thousand five hundred files.', 'no British "and" in the neutral dialect');
  assert.equal(say('The 3rd, the 21st and the 12th.'), 'The third, the twenty-first and the twelfth.');
  assert.equal(say('It is 5km away and uses 2.5GB in 30ms.'), 'It is 5 kilometers away and uses 2.5 gigabytes in 30 milliseconds.');
  assert.equal(say('Only 1 km and 1 hr left.'), 'Only 1 kilometer and 1 hour left.');
  assert.equal(say('Version 1,5 and 12,34 stay.'), 'Version 1,5 and 12,34 stay.', 'not a thousands group');
  assert.equal(say('That is 1,234.5 metres.'), 'That is 1,234.5 metres.', 'decimals are left to the voice');
});

test('speech: 24-hour times are spoken as words, 12-hour ones as before', () => {
  assert.equal(say('At 14:30 and 09:05 pm and 15:00 and 7:45.'), 'At fourteen thirty and 9 oh 5 P M and fifteen hundred and 7 45.');
  assert.equal(say('Back at 18:07.'), 'Back at eighteen oh seven.');
});

test('speech: date order follows the setting, month first by default', () => {
  assert.equal(say('On 2026-11-12.'), 'On November twelfth, twenty twenty-six.');
  assert.equal(say('On 2026-11-12.', { dateOrder: 'dmy' }), 'On the twelfth of November twenty twenty-six.');
});

test('speech: the dialect decides the register; formal rewrites casual words, neutral and casual leave them', () => {
  assert.equal(say('Yeah, okay. Gonna do it.'), 'Yes, very well. Going to do it.');
  assert.equal(say('Yeah, okay. Gonna do it.', { dialect: 'casual' }), "Yeah, okay. Gonna do it.");
  assert.equal(say('Okay, I am on it.', { dialect: 'neutral' }), "Okay, I'm on it.");
  assert.equal(say('I am sure it is not here.', { contractions: false }), 'I am sure it is not here.');
  assert.equal(say('I am sure it is not here.'), "I'm sure it isn't here.");
  assert.equal(sayDefault('Yeah.', { dialect: 'does-not-exist' }), 'Yeah.', 'an unknown dialect falls back to the default (human-jarvis leaves it alone)');
});

test('speech: a long sentence gets a breath before its first joining word, a number never does, and it can be turned off', () => {
  const long = 'The meeting with the design team was moved to Thursday afternoon and the room is now on the second floor near the lifts.';
  assert.match(say(long), /Thursday afternoon, and the room/);
  assert.equal(say(long, { pauses: false }), long);
  assert.doesNotMatch(say('It costs 1,234,567 dollars on the third of March and it is on sale for the whole week.'), /five hundred, and sixty/);
  assert.equal(say('Short and sweet.'), 'Short and sweet.');
});

// ---- human-jarvis: natural times and dates ----
const natural = (t, today = new Date(2026, 10, 14)) => speakable(t, { dialect: { ...dialectOf({}), today: () => today } });

test('natural: clock times are said the way a person says them', () => {
  assert.equal(natural('At 3:15 PM.'), 'At quarter past three.');
  assert.equal(natural('At 3:30 PM.'), 'At half past three.');
  assert.equal(natural('At 3:45 PM.'), 'At quarter to four.');
  assert.equal(natural('At 3:05 PM.'), 'At five past three.');
  assert.equal(natural('At 3:40 PM.'), 'At twenty to four.');
  assert.equal(natural('At 3:00 PM.'), "At three o'clock.");
  assert.equal(natural('At 15:00.'), "At three o'clock.");
  assert.equal(natural('At 18:07.'), 'At six oh seven.');
  assert.equal(natural('At 9am.'), "At nine o'clock.");
  assert.equal(natural('At 12:45 AM.'), 'At quarter to one.');
});

test('natural: dates become today, tomorrow, a weekday or a plain day', () => {
  assert.equal(natural('Due 2026-11-14.'), 'Due today.');
  assert.equal(natural('Due 2026-11-15.'), 'Due tomorrow.');
  assert.equal(natural('Due 2026-11-13.'), 'Due yesterday.');
  assert.equal(natural('Due 2026-11-18.'), 'Due Wednesday.');
  assert.equal(natural('Due 2026-12-25.'), 'Due December twenty-fifth.');
  assert.equal(natural('Due 2027-03-02.'), 'Due March second, twenty twenty-seven.');
});

test('natural: titles and plain numbers that merely look like times or years survive', () => {
  assert.equal(natural('Playing 1st things first.'), 'Playing first things first.');
  assert.equal(natural('You have 2026 files.'), 'You have 2026 files.');
  assert.equal(natural('Ratio 3:1 today.'), 'Ratio 3:1 today.');
});

test('natural: "on tomorrow" is not said', () => {
  assert.equal(natural('Meeting on 2026-11-15 at 3:45 PM.'), 'Meeting tomorrow at quarter to four.');
  assert.equal(natural('Meeting on 2026-11-18.'), 'Meeting on Wednesday.');
});

// ---- text normalisation before TTS: abbreviations, dates, zones, weather words, phone numbers, clause grouping ----
const dec5 = new Date(2026, 11, 5);   // a Saturday

test('normalize: month and weekday abbreviations are read in full, days as ordinals', () => {
  assert.equal(say('From Jan 3 through Feb. 14th.'), 'From January third through February fourteenth.');
  assert.equal(say('Sept 9 and Dec 2026.'), 'September ninth and December twenty twenty-six.');
  assert.equal(say('Mon, Tue and Wed look dry; Thurs is wet.'), 'Monday, Tuesday and Wednesday look dry. Thursday is wet.');
  assert.equal(say('Rain Sat and Sun, then clear.'), 'Rain Saturday and Sunday, then clear.');
  assert.equal(say('The Sun is bright. I may go. Mark the Mar plan.'), 'The Sun is bright. I may go. Mark the Mar plan.', 'words that only look like abbreviations stay');
  assert.equal(say('Due May 5.'), 'Due May fifth.');
});

test('normalize: full dates read as dates in every form, years as years', () => {
  assert.equal(say('Updated Dec 5, 2026.'), 'Updated December fifth, twenty twenty-six.');
  assert.equal(say('Expires 12/31/2026.'), 'Expires December thirty-first, twenty twenty-six.');
  assert.equal(say('On 2026-11-12.'), 'On November twelfth, twenty twenty-six.');
  assert.equal(say('On 2026-11-12.', { dateOrder: 'dmy' }), 'On the twelfth of November twenty twenty-six.');
  assert.equal(say('Code 13/45/2026 stays.'), 'Code 13/45/2026 stays.');
  assert.equal(natural('Updated Dec 5, 2026.', dec5), 'Updated today.');
  assert.equal(natural('Due 12/6/2026.', dec5), 'Due tomorrow.');
  assert.equal(natural('Party Dec 25.', dec5), 'Party December twenty-fifth.');
});

test('normalize: time zones after a time are said as a person says them', () => {
  assert.equal(natural('Updated Dec 5, 2026 at 2:37 PM CST.', dec5), 'Updated today at two thirty-seven Central time.');
  assert.equal(say('Until 9 PM EDT, or 01:00 UTC.'), 'Until 9 P M Eastern time, or 1 o\'clock U T C.');
  assert.equal(say('Kickoff 7:30 PT.'), 'Kickoff 7 30 Pacific time.');
});

test('normalize: weather words, states and initialisms', () => {
  assert.equal(say('The NWS issued a warning for Austin, TX until 9 PM.'), 'The N W S issued a warning for Austin, Texas until 9 P M.');
  assert.equal(say('Wind NW 10 mph, gusts from the SSE at 25 mph.'), 'Wind northwest 10 miles per hour, gusts from the south-southeast at 25 miles per hour.');
  assert.equal(say('Check the SPC outlook and the HTML. NASA agrees.'), 'Check the S P C outlook and the H T M L. NASA agrees.');
  assert.equal(say('Fine, OK. Tulsa, OK 74103.', { dialect: 'neutral' }),'Fine, OK. Tulsa, Oklahoma 74103.', 'OK is a state only before a ZIP code');
  assert.equal(say('Revenue rose 12% YoY, ETA Friday.'), 'Revenue rose 12 percent year over year, E T A Friday.');
});

test('normalize: negatives, phone numbers, money, units after big numbers, titles and streets', () => {
  assert.equal(say('Low of -5°F, change -0.5%.'), 'Low of minus 5 degrees Fahrenheit, change minus 0.5 percent.');
  assert.equal(say('Call 512-555-0199 or (512) 555-0100.'), 'Call five one two, five five five, oh one nine nine or five one two, five five five, oh one oh oh.');
  assert.equal(say('It costs $1,250.50 and $5.99.', { dialect: 'neutral' }), 'It costs one thousand two hundred fifty dollars and 50 cents and 5 dollars and 99 cents.');
  assert.equal(say('Mt. Rainier is 14,410 ft.', { dialect: 'neutral' }), 'Mount Rainier is fourteen thousand four hundred ten feet.');
  assert.equal(say('Dr. Smith lives at 123 Main St. near Oak Ave. in St. Louis.'), 'Doctor Smith lives at 123 Main Street near Oak Avenue in Saint Louis.');
  assert.equal(say('Meet at 40 Elm St. Then call.'), 'Meet at 40 Elm Street. Then call.');
  assert.equal(say('Ranges 10-20 and 5 - 3 stay.'), 'Ranges 10 to 20 and 5 minus 3 stay.');
});

test('splitter: abbreviations and a lowercase next word are not sentence ends', () => {
  const s = createSentenceSplitter();
  assert.deepEqual(s.push('Updated Dec. 5 at 3 p.m. today. Mt. Rainier is clear. '), ['Updated Dec. 5 at 3 p.m. today.']);
  assert.deepEqual(s.push('Then'), ['Mt. Rainier is clear.'], 'a full stop is a break once the next word shows it is not an abbreviation');
});

test('splitter: short sentences are grouped with the next so speech flows; a long run breaks at a clause', () => {
  const s = createSentenceSplitter({ minChars: 40 });
  assert.deepEqual(s.push('Done. It is 72 and clear. Rain later, about 40 percent after six tonight. Next'),
    ['Done.\nIt is 72 and clear.\nRain later, about 40 percent after six tonight.']);
  assert.deepEqual(s.flush(), ['Next']);
  const c = createSentenceSplitter({ maxChars: 80 });
  const out = c.push('The front moves through overnight, so expect wind, a sharp temperature drop and maybe some sleet by the morning commute');
  assert.equal(out.length, 1);
  assert.match(out[0], /overnight,$/, 'cuts before a joining word, not at the last comma');
});

test('speakChunks: a whole reply becomes grouped, normalised pieces for one-shot synthesis', () => {
  const { speakChunks } = require('../src/core/voice/speech-text');
  const d = dialectOf({ dialect: 'british-formal' });
  assert.deepEqual(speakChunks('Done. The NWS says 72°F on Dec 6.', { dialect: d }), ['Done. The N W S says 72 degrees Fahrenheit on December sixth.']);
  assert.deepEqual(speakChunks('', { dialect: d }), []);
});

test('tables are read row by row with their column names; a code block is never read line by line', () => {
  const { speakChunks } = require('../src/core/voice/speech-text');
  const d = dialectOf({ dialect: 'neutral' });
  const table = 'Here is the week:\n\n| Day | High | Low |\n|---|---|---|\n| Monday | 72°F | 55°F |\n| Tuesday | 68°F | 50°F |\n\nStay dry.';
  assert.equal(speakChunks(table, { dialect: d }).join(' '),
    'Here is the week: Monday: High 72 degrees Fahrenheit, Low 55 degrees Fahrenheit. Tuesday: High 68 degrees Fahrenheit, Low 50 degrees Fahrenheit. Stay dry.');
  const code = 'Run this:\n```js\nconst a = 1;\nconsole.log(a);\n```\nThat prints one.';
  assert.equal(speakChunks(code, { dialect: d }).join(' '), 'Run this: I put the code in the chat. That prints one.');
  const s = createSentenceSplitter({ minChars: 40 });
  const parts = [...s.push(code), ...s.flush()];
  assert.ok(parts.every(p => !/console|const a/.test(p)), 'the streaming splitter drops code too');
});

// ---- market numbers (synthetic lines shaped like a portfolio summary) ----
const butler = t => speakable(t, { dialect: dialectOf({ dialect: 'american-butler' }) });

test('market: currency codes, signed percents and tickers are read as a person says them', () => {
  assert.equal(butler('USD 100,599: -0.06% today, SPY -0.95%.'), 'one hundred thousand five hundred ninety-nine dollars: minus 0.06 percent today, S P Y minus 0.95 percent.');
  assert.equal(butler('Up +1.2% and AAPL rose 2.35%.'), 'Up 1.2 percent and A A P L rose 2.35 percent.');
  assert.equal(butler('Cash $12,345.67, P&L -$45.10.'), 'Cash twelve thousand three hundred forty-five dollars and 67 cents, P and L minus 45 dollars and 10 cents.');
  assert.equal(butler('EUR 50 and 20 GBP.'), '50 euros and 20 pounds.');
});

test('market: percent ranges, k / M / B amounts and basis points', () => {
  assert.equal(butler('Range 3.5%-4%.'), 'Range 3.5 to 4 percent.');
  assert.equal(butler('Equity 100.6k, 1.2M shares, $3.4B cap.'), 'Equity 100.6 thousand, 1.2 million shares, 3.4 billion dollars cap.');
  assert.equal(butler('Down 3 bps.'), 'Down 3 basis points.');
});

test('market: index names said as words stay words; capitals that are not tickers are left alone', () => {
  assert.equal(butler('The VIX is 18.5.'), 'The VIX is 18.5.');
  assert.equal(butler('NASA launched 3 rockets.'), 'NASA launched 3 rockets.');
  assert.equal(butler('A 4K screen.'), 'A 4K screen.');
});

test('market: a sign after a direction word is dropped; YTD, € and £ amounts, and a single unit', () => {
  assert.equal(butler('down -2% YTD'), 'down 2 percent year to date');
  assert.equal(butler('Fell -1.5%, up +4%, rose +0.5%.'), 'Fell 1.5 percent, up 4 percent, rose 0.5 percent.');
  assert.equal(butler('Go up 5 floors, down 3.'), 'Go up 5 floors, down 3.');
  assert.equal(butler('€12.50 and £3.20 and £1 and €1.5 million.'), '12 euros and 50 cents and 3 pounds and 20 pence and 1 pound and 1.5 million euros.');
  assert.equal(butler('1 USD, 1 EUR, BTC 0.5.'), '1 dollar, 1 euro, 0.5 bitcoin.');
  assert.equal(butler('The word ytd and YTDs stay.'), 'The word ytd and YTDs stay.');
});
