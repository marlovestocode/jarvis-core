// Claim check: a reply that says JARVIS DID something ("I've paused it", "Chrome volume is now 90%",
// "I dimmed the lights") must be backed by a tool that ran and did not fail in the same turn.
// Past chats show a small model confirming actions it never took.
//   unbackedClaim(reply, okTools) → true when the reply claims an action and no tool confirmed anything.
const DONE_VERB = '(?:opened|opening|launched|dimmed|paused|played|started|stopped|set|turned|switched|added|saved|muted|unmuted|skipped|closed|adjusted|restarted|activated|deactivated|toggled|changed|sent|deleted|removed|raised|lowered|increased|decreased|resumed|queued|liked|enabled|disabled|focused|brought)';

// Passive forms ("was opened", "is set") are claims only when the subject is something JARVIS controls; elsewhere they are plain facts.
const SUBJ_PREFIX = '\\b(?:volume|music|playback|media|brightness|timer|window|app|it|that)\\b(?:\\s+\\w+){0,2}?\\s+';

const CLAIMS = [
  new RegExp(`\\bI(?:'ve| have|'m| am)?\\s+(?:just\\s+|now\\s+|already\\s+)?${DONE_VERB}\\b`, 'i'),
  new RegExp(`${SUBJ_PREFIX}(?:is|are|has been|have been|was|were|has|have) (?:now |successfully )?${DONE_VERB}\\b`, 'i'),
  /\b(?:volume|brightness|playback|music|media) (?:is|are) now\b/i,
  /^\s*(?:done|opening|playing|now playing|pausing|stopping|muting|skipping|queued|queueing|queuing|added|adding|resumed|resuming|liked|unmuted|turned|switched)\b/i,
  // "Sure. Queued five." / "Got it. Playing X.": a claim that opens a later sentence
  /(?:^|[.!?]\s+)(?:playing(?!\s+(?:it|them|that|this)\s+again)|queued|added|skipped|queueing|queuing)\b/i,
  // a state read from nowhere: "The media is already paused", "it is still playing" with no tool checking it this turn
  new RegExp(`${SUBJ_PREFIX}(?:is|are|was|were)\\s+(?:already|currently|still|now)\\s+(?:paused|playing|muted|stopped|queued|added|open|closed|running)\\b`, 'i'),
  /^\s*already\s+(?:paused|playing|muted|stopped|queued|added)\b/i,
  // "I'll queue five songs now" said with no tool call is a promise nothing backs
  /\bI(?:'ll| will)\s+(?:go ahead and\s+)?(?:queue|play|add|skip|pause|resume)\b/i,
  // "Let me check YouTube Music for the next songs." and then no tool call: a promise to look, nothing backs it
  /\b(?:let me|I(?:'ll| will)|I(?:'m| am) going to)\s+(?:go ahead and\s+)?(?:check|look|pull|fetch|find|search|grab|retrieve|try)\b/i,
  // "I'm running diagnostics", "Just checking the schedule for you": work claimed as under way, with no tool running it
  /\bI(?:'m| am)\s+(?:just\s+|currently\s+|now\s+|still\s+)?(?:running|checking|monitoring|scanning|analy[sz]ing|diagnosing|pulling|fetching|reviewing|tracking|watching|updating|processing|syncing|compiling|looking (?:at|into|up|over)|working on)\b/i,
  /^\s*(?:just\s+|currently\s+|now\s+)?(?!\w+\s+(?:is|are|was|can|would|might|will)\b)(?:running|checking|monitoring|scanning|analy[sz]ing|diagnosing|pulling|fetching|reviewing|tracking|watching|syncing|compiling)\b/i,
  /(?:^|[.!?]\s+)(?:just\s+|currently\s+)(?:running|checking|monitoring|scanning|analy[sz]ing|diagnosing|pulling|fetching|reviewing|tracking|watching|syncing|compiling)\b/i,
];
// not a claim: offers, hypotheticals, refusals, questions about the user's own actions
const NOT_CLAIM = /\b(?:I (?:cannot|can't|can not|couldn't|could not|did not|didn't|don't|do not|won't|will not)|if I|would you like|should I|unable to)\b/i;

function unbackedClaim(reply, okTools = 0) {
  if (okTools > 0) return false;
  const text = String(reply || '').trim();
  if (!text) return false;
  // judge sentence by sentence so "I can't open Discord. Playback is now paused" is still caught
  return text.split(/(?<=[.!?])\s+/).some(s => !NOT_CLAIM.test(s) && CLAIMS.some(re => re.test(s)));
}

// A tool can answer "ok" and still say it did nothing ("Could not find that window", "No change"). Such an answer never backs a claim
// that something was done: the reply must report what the tool said, not what the user hoped for.
const SOFT_FAIL = /^\s*(?:could ?n[o']?t|can ?n[o']?t|unable to|no such|not found|nothing (?:was )?(?:changed|done|found|happened|to do)|no change|failed|did ?n[o']?t|was ?n[o']?t|is ?n[o']?t|not (?:connected|available|supported|allowed))\b/i;
const softFail = text => SOFT_FAIL.test(String(text ?? ''));

// Precise figures in a reply (4 or more digits, or a decimal) that appear in nothing the tools returned and nothing the user said.
// A small model rounds, converts and sometimes invents; a figure it cannot trace to a result is the one to check. Years and values
// that are a rounding of a result pass. → the first few offending figures.
function ungroundedFigures(reply, evidence = []) {
  const nums = t => [...String(t ?? '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1').matchAll(/\d+(?:\.\d+)?/g)].map(m => m[0]);
  const have = nums(evidence.join(" "));
  const vals = have.map(Number);
  const bad = [];
  for (const n of nums(reply)) {
    if (n.replace('.', '').length < 4 || /^(?:19|20)\d\d$/.test(n) || have.includes(n)) continue;
    const v = Number(n);
    // a rounding of a result: equal to the reply's own last decimal place, or a round integer ("4800" for 4821) within 1 %
    const dec = (n.split('.')[1] || '').length, round = !n.includes('.') && n.endsWith('0');
    if (vals.some(h => Math.abs(h - v) <= 0.5 * 10 ** -dec + 1e-9 || (round && h !== 0 && Math.abs(h - v) / Math.abs(h) < 0.01))) continue;
    bad.push(n);
  }
  for (const m of mislabelledFigures(reply, evidence)) bad.push(m);
  return [...new Set(bad)].slice(0, 3);
}

// A figure under the wrong label: the tool said "P&L -0.00% vs SPY -0.31%" and the reply says "P&L -0.31% vs SPY -0.00%". Every number is in the
// evidence, so the check above passes it. Only ALL-CAPS labels (SPY, P&L, MRNA) are compared: for each one in the reply, the first number after it
// must be the first number after one of its occurrences in the evidence. A label the evidence never uses is not judged.
function mislabelledFigures(reply, evidence = []) {
  const ev = evidence.join(' ').replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  const text = String(reply ?? '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  const NEXT = /^[^0-9A-Za-z\n+−-]{0,12}([-+−]?\d+(?:\.\d+)?)/;
  const num = s => Number(String(s).replace('−', '-'));
  const same = (a, b) => Math.abs(Math.abs(num(a)) - Math.abs(num(b))) <= 0.5 * 10 ** -Math.min((String(a).split('.')[1] || '').length, (String(b).split('.')[1] || '').length) + 1e-9;
  const bad = [];
  for (const m of text.matchAll(/\b([A-Z][A-Z&]{1,5})\b(?=[^0-9A-Za-z\n+−-]{0,12}[-+−]?\d)/g)) {
    const next = NEXT.exec(text.slice(m.index + m[1].length));
    if (!next) continue;
    const after = [];
    for (const e of ev.matchAll(new RegExp(`\\b${m[1].replace(/[&]/g, '\\&')}\\b`, 'g'))) {
      const n = NEXT.exec(ev.slice(e.index + m[1].length));
      if (n) after.push(n[1]);
    }
    if (after.length && !after.some(a => same(a, next[1]))) bad.push(`${m[1]} ${next[1]}`);
  }
  return bad;
}

const UNBACKED_FIX = "I haven't actually done that: no tool confirmed it.";

// The reply with every sentence that claims an action taken out, plus one plain line saying nothing was done.
// What is left (an answer, a question) stays. Voice has already spoken the claim, so it only gets the line.
function stripClaims(reply) {
  const kept = String(reply || '').trim().split(/(?<=[.!?])\s+/).filter(s => NOT_CLAIM.test(s) || !CLAIMS.some(re => re.test(s)));
  return [...kept, UNBACKED_FIX].join(' ').trim();
}

// PC actions (src/core/pc/confirm.js). A risky action only runs after the user's own plain "yes" in
// the next turn. That answer is read from the user's text only (the fastPath), never from a tool
// result, page or file. The tools below return text from outside; after one of them runs in a turn,
// no confirm tool may start in that turn (so a page saying "move all files" cannot queue the move).
// The tool definition owns the flag: `untrusted: true` (see tools/registry.js). Unknown names are not untrusted.
const isUntrustedTool = (name, catalog) => catalog?.byName?.get(name)?.tool?.untrusted === true;
// `summaryExclude: true` keeps a turn out of the chat summary (the memory extractor) WITHOUT tainting it: for a tool whose own answer repeats something
// private (the home address read back) but whose result is the user's own data, so it still counts as done and may be spoken directly.
const isSummaryExcluded = (name, catalog) => catalog?.byName?.get(name)?.tool?.summaryExclude === true;
// a confirm tool's result starts with this: the turn ends and the question is the reply, word for word
const NEEDS_OK = 'Needs your OK: ';
const plain = t => String(t || '').toLowerCase().replace(/^\s*(?:(?:hey |ok(?:ay)? )?jarvis[,.!]?\s*)/, '').replace(/[.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
const YES = new Set(['yes', 'yeah', 'yep', 'yup', 'sure', 'confirm', 'confirmed', 'do it', 'go ahead', 'yes please', 'yes do it', 'ok do it', 'okay do it', 'yes go ahead', 'please do', 'do it now']);
const NO = new Set(['no', 'nope', 'cancel', 'stop', "don't", 'do not', 'never mind', 'nevermind', 'no thanks', 'forget it']);
// A natural yes: starts with a yes word, at most six words, no negation or change of plan ("yes, shut it down" yes; "yes but not that" no).
const YES_WORD = /^(?:yes|yeah|yep|yup|sure|confirm|confirmed|ok|okay|please)\b/;
const NEGATION = /\b(?:no|not|nope|never|cancel|stop|wait|but|however|except|instead|unless|don'?t|do not|dont|won'?t|can'?t)\b|n't\b/;
const isYes = t => {
  const p = plain(t);
  if (YES.has(p)) return true;
  const words = p.split(' ').filter(Boolean);
  return words.length <= 6 && YES_WORD.test(p) && !NEGATION.test(p);
};
const isNo = t => NO.has(plain(t));

module.exports = { NOT_CLAIM, ungroundedFigures, softFail, unbackedClaim, stripClaims, UNBACKED_FIX, isYes, isNo, isUntrustedTool, isSummaryExcluded, NEEDS_OK };
