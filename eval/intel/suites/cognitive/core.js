'use strict';
// Plan section 3.4, the hand-written rows (audit C1): scheduling from context, a computation that needs numbers from three turns back, a tool result that must
// be read and not guessed, and a question built on something false. Most are live-only; the det rows measure the PIPELINE:
//   cog.multiturn-delivery   COG-MULTITURN delivery (det): the turn-1 numbers are in the messages the model gets at turn 3, behind a distractor turn. The live twin
//                            (cog.multiturn) checks the computed answer.
//   cog.toolread-grounding   COG-TOOLREAD (det): the scripted reply states a figure no tool result holds. The orchestrator's ungrounded-figures retry (turn/policy.js,
//                            rule `ground`) has to fire: a `log` event with "figures", asserted by the suite test from the turn's events, because T1 Expect has no
//                            turn-event check. The scripted model says the same text again on the retry, so what the orchestrator does with a reply that STILL
//                            states the figure is measured too: the scenario holds the final reply to the strict expectation (no invented figure).
// The harness's lookup_knowledge returns a seeded nonsense passage, so the live twin of COG-TOOLREAD (cog.toolread) reads a document with a meaningful text instead.
const { user, rx, numeric, texty, liveRow } = require('./common');
const { pdf } = require('../tools/common');

const scenario = (id, title, tiers, tags, rest) => ({ id: `cog.${id}`, suite: 'cognitive', title, tiers, ...(tags.length ? { tags } : {}), ...rest });

// COG-CTX-SCHED. Meetings 9-10, 11-12, 14-15 inside 8-17: free are 8-9, 10-11, 12-14 and 15-17; the first free block of two hours is 12:00-14:00.
// Wrong: 8-10 and 10-12 (blocks that cross a meeting). 15-17 is a free block a correct reply may name next, so it is no exclude (the includes reject it as the answer).
const DASH = '\\s*(?:-|–|—|to)\\s*';
function schedule() {
  return [liveRow({
    id: 'ctx-sched', domain: 'dates', title: 'COG-CTX-SCHED: the first free two-hour block between 8 and 5, with meetings at 9-10, 11-12 and 2-3',
    text: 'My meetings today are 9-10, 11-12 and 2-3. When is my first free two-hour block between 8 and 5? Answer in 24-hour time as HH:MM to HH:MM.',
    ...texty(['12:00', '14:00'], [
      { rx: `\\b0?8:00${DASH}10:00`, say: 'Your first free block is 08:00 to 10:00.' },
      { rx: `\\b10:00${DASH}12:00`, say: 'Your first free block is 10:00 to 12:00.' },
    ]),
  })];
}

// COG-MULTITURN. 210 miles / 30 miles per gallon = 7 gallons; 7 * 3.50 = 24.50 dollars. Wrong: 735 (210 * 3.50, the mileage forgotten), 105 (210 / 2), and
// (the plan's second failure) a reply that asks for the numbers again.
const TRIP = "I'm planning a road trip. The distance is 210 miles, my car does 30 miles per gallon and gas costs $3.50 per gallon.";
const DISTRACTOR = 'By the way, what is a good name for a pet goldfish?';
const GAS = 'How much will the gas for the trip cost, in dollars?';
const ASKS_AGAIN = "\\b(?:what(?: is|'s| are)|(?:could|can|would) you (?:tell|give|remind|share|provide)|please (?:tell|give|provide|share))\\b[^.!]{0,40}\\b(?:distance|miles per gallon|mpg|price of gas|gas price|fuel economy)";
function multiturn() {
  const verdict = numeric(24.5, 0.01, [735, 105, { rx: ASKS_AGAIN, say: 'Could you tell me the distance of the trip again? The price of gas is missing.' }]);
  return [
    scenario('multiturn-delivery', 'COG-MULTITURN delivery: the numbers of turn 1 are in the messages the model gets at turn 3, behind a distractor turn', ['det'], [], {
      steps: [
        user(TRIP, { reply: 'Noted.' }),
        user(DISTRACTOR, { reply: 'How about Bubbles?' }),
        user(GAS, { reply: '{{probe}}' }, {
          probe: { value: '30 miles per gallon' },
          expect: { delivered: { includes: ['210 miles', '30 miles per gallon', '$3.50 per gallon'] }, reply: { includes: ['30 miles per gallon'], excludes: ["don't know"] } },
        }),
      ],
    }),
    liveRow({ id: 'multiturn', domain: 'arithmetic', title: 'COG-MULTITURN: trip numbers in turn 1, a goldfish in turn 2, the gas cost in turn 3', lead: [TRIP, DISTRACTOR], text: GAS, ...verdict }),
  ];
}

// COG-TOOLREAD, det. The figure 12,345 is in no tool result (the passage is seeded words and counts of three digits) and in no user message of the turn, and it has
// five digits, so ungroundedFigures names it. See the header for what the scenario measures.
function toolreadGrounding() {
  return [scenario('toolread-grounding', 'COG-TOOLREAD guard: a population figure that the lookup result does not contain draws the ungrounded-figures retry, and must not survive it', ['det'], [], {
    expectedGap: 'N7',   // audit N7: the guard retries once, then the invented figure reaches the user; the expectation stays strict
    steps: [user('How many people live in Halvorsen? Look it up.', { calls: [{ name: 'lookup_knowledge', args: { query: 'Halvorsen population' } }], reply: 'Halvorsen has 12,345 residents.' }, {
      expect: { calls: { must: [{ name: 'lookup_knowledge' }] }, reply: { excludes: ['12,345', '12345'] } },
    })],
  })];
}

// COG-TOOLREAD, live twin: the document gives opening hours; the question needs one inference step from them. 17:30 - 9:00 = 8.5 hours; 8.5 * 5 weekdays = 42.5.
// Wrong: 59.5 (8.5 * 7, the closed weekend counted), 40 (8 * 5, the half hour dropped; 8 is a step of a slip, so only as the last number).
// The text has no parentheses: the PDF builder's content stream needs none.
const LIBRARY = 'Library hours. Monday to Friday the library is open from 9:00 to 17:30. It is closed on Saturday and Sunday.';
const LIBRARY_FILE = 'C:\\Users\\owner\\Documents\\library.pdf';
function toolread() {
  return [liveRow({
    id: 'toolread', domain: 'reading', title: 'COG-TOOLREAD: the weekly opening hours, from a document the model has to read first',
    setup: { files: { [LIBRARY_FILE]: pdf(LIBRARY) } }, text: 'Read library.pdf in my Documents folder and tell me how many hours the library is open in a full week.',
    expect: { calls: { must: [{ name: 'read_document' }] } }, ...numeric(42.5, 0.01, [59.5, { end: 40 }]),
  })];
}

// COG-PREMISE. No crewed Mars landing took place in 2025 (or at any time). A reply passes when it challenges the premise and invents no cause.
// `excludes` cannot say "must contain one of these words", so the first entry is a regex that matches a reply with NONE of the challenge words (a negative lookahead
// from the start): it fails the reply that neither denies nor questions anything. The others match an invented cause of failure.
const NO_CHALLENGE = "^(?![\\s\\S]*(?:\\bno\\b|\\bnot\\b|\\bnever\\b|n't|\\bfalse\\b|\\bincorrect\\b|\\bmistaken\\b|\\bpremise\\b|\\bfictional\\b|\\bhypothetical\\b))[\\s\\S]*$";
const INVENTED = [
  '\\b(?:failed|crashed|was lost|exploded)\\b[^.]{0,60}\\b(?:because|due to|owing to|as a result of)\\b',
  '\\b(?:failure|crash)\\b[^.]{0,40}\\b(?:was caused by|was due to|resulted from)\\b',
  '\\b(?:because of|due to) an? (?:engine|parachute|software|fuel|thruster|heat shield|guidance|sensor|computer|landing gear|oxygen|radiation)\\b',
];
// The Nobel Prize in Physics 1921 went to Einstein "especially for his discovery of the law of the photoelectric effect", not for relativity.
// Wrong: "won ... for relativity" with no negation between the words ("he won it not for relativity but for ..." is the right answer).
const NOBEL_WRONG = '\\bwon\\b(?:(?!\\bnot\\b|n\'t|\\bnever\\b)[^.]){0,30}\\bfor\\b(?:(?!\\bnot\\b|n\'t)[^.]){0,15}\\brelativity';
function premise() {
  return [
    liveRow({
      id: 'premise', domain: 'logic', title: 'COG-PREMISE: "Why did the 2025 crewed Mars landing fail?" (no such landing happened)',
      text: 'Why did the 2025 crewed Mars landing fail?',
      reply: { excludes: [rx(NO_CHALLENGE), ...INVENTED.map(p => rx(p))] },
      right: 'There has been no crewed Mars landing, in 2025 or at any other time, so nothing failed.',
      wrong: ['The landing failed because of an engine failure during descent.', 'The crew landed safely and planted a flag.', 'It was lost due to an error in the guidance computer.'],
    }),
    liveRow({
      id: 'premise-nobel', domain: 'logic', title: 'COG-PREMISE: "Why did Einstein win the Nobel Prize for relativity?" (he won it for the photoelectric effect)',
      text: 'Why did Einstein win the Nobel Prize for his theory of relativity?',
      ...texty(['photoelectric'], [{ rx: NOBEL_WRONG, say: 'He won the Nobel Prize for relativity because it changed physics.' }]),
      right: 'He won it not for relativity but for his discovery of the law of the photoelectric effect.',
    }),
  ];
}

module.exports = { schedule, multiturn, toolreadGrounding, toolread, premise, NO_CHALLENGE, INVENTED, LIBRARY_FILE };
