// Claim check: a reply that says JARVIS DID something ("I've paused it", "Chrome volume is now 90%",
// "I dimmed the lights") must be backed by a tool that ran and did not fail in the same turn.
// Past chats show a small model confirming actions it never took.
//   unbackedClaim(reply, okTools, readTools) → true when the reply claims something no tool this turn backs. okTools counts tools that
//   changed something (an action); readTools counts read-only lookups, which back a state read ("it is already paused") but never an action.
const DONE_VERB = '(?:opened|opening|launched|dimmed|paused|played|started|stopped|set|turned|switched|added|saved|muted|unmuted|skipped|closed|adjusted|restarted|activated|deactivated|toggled|changed|sent|deleted|removed|raised|lowered|increased|decreased|resumed|queued|liked|enabled|disabled|focused|brought|cancel(?:l)?ed|locked|unlocked|created|scheduled|noted|captured|shuffled)';
// what follows a past verb in a plain fact or story, not an action just taken: "changed a lot", "closed on Sundays", "created in 1990"
const FACTISH = '(?!\\s+(?:a lot|many times|several times|over the years|since\\b|in \\d{4}|back in\\b|by (?!me\\b)|on (?:\\w+days|weekends|(?:public )?holidays)\\b))';
// "Playing the piano is fun", "Launching a startup is hard": a gerund that is the subject of the sentence, not an action under way
const NOT_SUBJECT = '(?!(?:\\s+\\w+){0,2}\\s+(?:is|are|was|were|can|could|would|might|will|takes?|makes?)\\b)';

// Passive forms ("was opened", "is set") are claims only when the subject is something JARVIS controls; elsewhere they are plain facts.
const SUBJ_PREFIX = '\\b(?:volume|music|playback|media|brightness|timer|window|app|playlist|song|track|screen|reminder|alarm|message|it|that)\\b(?:\\s+\\w+){0,2}?\\s+';
// a state a thing JARVIS controls can be in: "Your timer is set for 7 AM" after list_timers, "The music is paused" after media_status
const STATE = '(?:set|paused|muted|unmuted|locked|unlocked|closed|stopped|enabled|disabled|scheduled|queued|saved)';
// a clock time ("7:00 AM", "5pm", "noon"): "Timer set for 7:00 AM" reads out a timer's state; "Timer set for five minutes" reports setting it
const TIME = '(?:\\d{1,2}(?::\\d{2})?\\s*[ap]\\.?m\\b|\\d{1,2}:\\d{2}\\b|noon\\b|midnight\\b)';

// Claims of an action taken (or promised): only a tool that changed something backs these.
const ACTS = [
  // "I set my own limits", "I opened with a joke", "I turned 5", "I started as a project", "as I noted earlier": about JARVIS himself, not an action
  new RegExp(`\\bI(?:'ve| have|'m| am)?\\s+(?:just\\s+|now\\s+|already\\s+|also\\s+|went ahead and\\s+)?${DONE_VERB}\\b(?!\\s+(?:my own|with|as|out|earlier|before|above)\\b)(?!(?<=turned)\\s+\\d)`, 'i'),
  // "took" and "put" are claims only with what JARVIS does ("I took a screenshot", "I put milk on your list"), not "I took that from Wikipedia"
  /\bI(?:'ve| have)?\s+(?:just\s+)?(?:took|taken)\s+(?:a |the |another )?(?:screenshot|snapshot|photo|picture|capture)/i,
  /\bI(?:'ve| have)?\s+(?:just\s+)?put\s+\S+(?:\s+\S+){0,3}?\s+(?:on|in|onto|into)\s+(?:your|the)\s+(?:\w+\s+)?(?:list|queue|playlist|calendar|clipboard|notes?)\b/i,
  // "was set", "has been paused", "is now muted", "is successfully set": done just now. A plain "is set" / "is paused" is a state (LOOKS below)
  // ("Your timer was set for 7:00 AM" is the timer's state as list_timers reads it: LOOKS below)
  new RegExp(`${SUBJ_PREFIX}(?!(?:was|were) set (?:for|at) ${TIME})(?:(?:has been|have been|was|were|has|have) (?:now |successfully |just )?|(?:is|are) (?:(?:now|successfully|just) |(?!${STATE}\\b)))${DONE_VERB}\\b${FACTISH}`, 'i'),
  // "The volume is now 40%" is a level read out (LOOKS below)
  /\b(?:volume|brightness|playback|music|media) (?:is|are) now\b(?!\s+(?:at\s+)?\d)/i,
  new RegExp(`^\\s*(?:done(?!\\s+(?:right|well|properly|correctly)\\b)|opening|playing(?=\\s+(?:it|them|that|this)\\b)|pausing|stopping|muting|skipping|locking|launching|shuffling|queued(?!\\s*:)|queueing|queuing|added(?!\\s+to (?:that|this)\\b)|adding|resumed|resuming|liked|unmuted|turned(?!\\s+out\\b)|switched)\\b${NOT_SUBJECT}`, 'i'),
  // "Sure. Queued five." / "Got it. Playing it now.": a claim that opens a later sentence ("Playing <song>" is a status line: LOOKS below)
  new RegExp(`(?:^|[.!?]\\s+)(?:playing(?=\\s+(?:it|them|that|this)\\b)(?!\\s+(?:it|them|that|this)\\s+again)|queued(?!\\s*:)|added(?!\\s+to (?:that|this)\\b)|skipped|queueing|queuing)\\b${NOT_SUBJECT}`, 'i'),
  // "Paused." / "Opened Chrome.": a bare past verb as the whole report ("Stopped at the border", "Opened in 1889" are stories, not reports;
  // "Paused: <song>" is a status line as media_status writes it, judged by the state rules)
  /^\s*(?:opened|launched|closed|locked|muted|unmuted|paused|stopped|skipped|saved|sent|cancel(?:l)?ed)\b(?!\s*:)(?!\s+(?:in|on|at|by|with|for|to|as|from|during|after|before|up|out|off|of|back|into)\b)/i,
  // "Timer set for five minutes.", "Message sent.", "Screenshot taken.": a thing JARVIS controls, then what was done to it
  new RegExp(`(?:^|[,:;]\\s*)(?:(?:the|your)\\s+)?(?:timer|alarm|volume|music|playback|song|track|message|reminder|screenshot|screen|window|app|brightness|playlist)s?\\s+(?:${DONE_VERB}|taken)\\b(?!(?<=set)\\s+(?:for|at)\\s+${TIME})${FACTISH}`, 'i'),
  // "I'll queue five songs now" / "I'll remember that" said with no tool call is a promise nothing backs
  /\bI(?:'ll| will)\s+(?:go ahead and\s+)?(?:queue|play|add|skip|pause|resume|remember|note|save)\b/i,
  // "I'm playing it now", "I am pausing it": an action claimed as under way
  /\bI(?:'m| am)\s+(?:just\s+|now\s+)?(?:playing|pausing|opening|muting|skipping|queu(?:e)?ing|adding|locking|closing|launching|resuming|setting|sending|creating|cancel(?:l)?ing|starting(?!\s+to\b)|stopping)\b/i,
];
// Claims of a state or of looking: a read-only lookup this turn backs these (media_status read "paused"; the weather tool did the checking).
const LOOKS = [
  // a state read from nowhere: "The media is already paused", "it is still playing" with no tool checking it this turn
  new RegExp(`${SUBJ_PREFIX}(?:is|are|was|were)\\s+(?:already|currently|still|now)\\s+(?:paused|playing|muted|stopped|queued|added|open|closed|running)\\b`, 'i'),
  /^\s*already\s+(?:paused|playing|muted|stopped|queued|added)\b/i,
  // "Your alarm is set for 6:30.", "Volume is set to 40%.", "Your screen is locked.": a plain present state, which a read backs
  new RegExp(`${SUBJ_PREFIX}(?:is|are) ${STATE}\\b${FACTISH}`, 'i'),
  // present status as a media or timer read gives it: "Now playing: X", "Playing X, 1:02 of 3:30", "Queued: A, B", "Timer set for 7:00 AM",
  // "Your timer was set for 7:00 AM", "The volume is now 40%". A read backs these; with no tool at all they are still claims
  new RegExp(`(?:^\\s*|[.!?]\\s+)(?:now playing|playing)\\b${NOT_SUBJECT}`, 'i'),
  /(?:^\s*|[.!?]\s+)queued\s*:/i,
  new RegExp(`(?:^|[,:;]\\s*)(?:(?:the|your)\\s+)?(?:timer|alarm|reminder)s?\\s+set\\s+(?:for|at)\\s+${TIME}`, 'i'),
  new RegExp(`${SUBJ_PREFIX}(?:is|are|was|were) set (?:for|at) ${TIME}`, 'i'),
  /\b(?:volume|brightness)\s+(?:is|are)\s+now\s+(?:at\s+)?\d/i,
  // "Let me check YouTube Music for the next songs." and then no tool call: a promise to look, nothing backs it ("let me try to explain" is talk)
  /\b(?:let me|I(?:'ll| will)|I(?:'m| am) going to)\s+(?:go ahead and\s+)?(?:check|look|pull|fetch|find|search|grab|retrieve|try(?!\s+to\s+(?:explain|answer|clarify|describe|summari[sz]e|put|say|help|be|keep|break|walk)\b))\b/i,
  // "I'm running diagnostics", "Just checking the schedule for you": work claimed as under way, with no tool running it ("I'm tracking you" = I follow you)
  /\bI(?:'m| am)\s+(?:just\s+|currently\s+|now\s+|still\s+)?(?:running|checking|monitoring|scanning|analy[sz]ing|diagnosing|pulling|fetching|reviewing|tracking|watching|updating|processing|syncing|compiling|looking (?:at|into|up|over)|working on)\b(?!\s+you\b)/i,
  /^\s*(?:just\s+|currently\s+|now\s+)?(?!\w+\s+(?:is|are|was|can|would|might|will)\b)(?:running|checking|monitoring|scanning|analy[sz]ing|diagnosing|pulling|fetching|reviewing|tracking|watching|syncing|compiling)\b/i,
  /(?:^|[.!?]\s+)(?:just\s+|currently\s+)(?:running|checking|monitoring|scanning|analy[sz]ing|diagnosing|pulling|fetching|reviewing|tracking|watching|syncing|compiling)\b/i,
];
// not a claim: offers, hypotheticals, refusals, questions about the user's own actions
const NOT_CLAIM = /\b(?:I (?:cannot|can't|can not|couldn't|could not|did not|didn't|don't|do not|won't|will not)|if I|would you like|should I|unable to)\b/i;

// a sentence no tool this turn backs: an action claim needs an action tool (the caller only asks when there was none), a state or look claim any tool
const unbacked = (s, readTools) => !NOT_CLAIM.test(s) && (ACTS.some(re => re.test(s)) || (!(readTools > 0) && LOOKS.some(re => re.test(s))));

function unbackedClaim(reply, okTools = 0, readTools = 0) {
  if (okTools > 0) return false;
  const text = String(reply || '').trim();
  if (!text) return false;
  // judge sentence by sentence so "I can't open Discord. Playback is now paused" is still caught
  return text.split(/(?<=[.!?])\s+/).some(s => unbacked(s, readTools));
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

// Citations after web_research (text replies): each [n] must point at a source whose passage states what the sentence says.
// The evidence is read back from the turn's own web_research results (tools/web.js formatResearch writes them), never from the reply.
const { checkCitations, dropUnbacked } = require('../web/research');
const { parseResearch } = require('../tools/web');
function researchOf(toolTexts = []) {
  const all = { sources: [], passages: [] };
  for (const t of toolTexts) { const r = parseResearch(t); if (r) { all.sources.push(...r.sources); all.passages.push(...r.passages); } }
  return all.sources.length ? all : null;
}
// → [{ sentence, n, reason }] for each citation no passage backs; [] when the turn ran no web_research or the reply cites nothing
function unbackedCitations(reply, toolTexts = []) {
  if (!/\[\d{1,2}\]/.test(String(reply || ''))) return [];
  const r = researchOf(toolTexts);
  return r ? checkCitations(reply, r).bad : [];
}
// the reply with the sentences whose citations fail taken out; when nothing is left, the reply with one line saying it could not be confirmed
const UNCITED_FIX = 'I could not confirm that against the sources I read.';
function stripUnbackedCitations(reply, toolTexts = []) {
  const r = researchOf(toolTexts);
  if (!r) return reply;
  const kept = dropUnbacked(reply, r);
  return kept === null ? UNCITED_FIX : kept;
}

const UNBACKED_FIX = "I haven't actually done that: no tool confirmed it.";

// The reply with every sentence that claims an action taken out, plus one plain line saying nothing was done.
// What is left (an answer, a question) stays. Voice has already spoken the claim, so it only gets the line.
function stripClaims(reply, readTools = 0) {
  const kept = String(reply || '').trim().split(/(?<=[.!?])\s+/).filter(s => !unbacked(s, readTools));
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
// a task step's phone_ask result starts with this, then the request as JSON: the task waits for the owner's answer on the phone (tasks/runner.js)
const NEEDS_PHONE = 'Needs your phone: ';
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

module.exports = { NOT_CLAIM, ungroundedFigures, unbackedCitations, stripUnbackedCitations, UNCITED_FIX, softFail, unbackedClaim, stripClaims, UNBACKED_FIX, isYes, isNo, isUntrustedTool, isSummaryExcluded, NEEDS_OK, NEEDS_PHONE };
