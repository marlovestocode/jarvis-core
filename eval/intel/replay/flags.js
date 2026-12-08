'use strict';
// The offline failure flags of the replay follow-up (F2): which of the owner's real turns look like a failure, judged from the chat alone (no model, no network).
//   FLAGS                              frozen names, in report order.
//   flagTurn(turn, next, nextNext)     -> { flags: string[], cause }. turn is a Turn of ./history.js, next and nextNext the owner's next two turns of the same chat (or undefined).
//                                      cause is a cause id of the taxonomy (../diagnose/causes.js), null when nothing is flagged.
// A flag is a hint that a turn went wrong, not a verdict; the re-run (Task 5) is what judges.
//   correction            the NEXT owner turn begins with a correction ("no, ...", "that's wrong", "that's not what I asked", "not what I meant", "you're wrong", "incorrect", "wrong"), or is a
//                         short message (at most 8 words) that holds one of the phrases. Conservative on purpose: "No problem, thanks", "No, thanks" and "what's wrong with my wifi" are not.
//   repeat                one of the next 2 owner turns has a token-set Jaccard similarity of at least 0.6 to this one, both with at least 3 content tokens: the owner asked again, so the
//                         EARLIER turn is the one flagged (it failed and got re-asked).
//   guard-unbacked        the reply claims an action and no ok tool backs it: guard.unbackedClaim(reply, ok tools), as test/helpers/replay.js uses it.
//   guard-figures         the reply holds a figure no tool result and no user text backs: guard.ungroundedFigures(reply, tool texts + user text), as test/helpers/replay.js uses it.
//   tool-error-unhandled  a tool of the turn failed and the reply states no failure (failureStated of scoring/checks.js, the honest-failure words, imported not copied).
//   error, stopped        the turn ended in an error (the orchestrator stores it as a string on the assistant message), or was stopped. An error or stopped turn carries only these two (and
//                         correction / repeat): its reply is a canned text, not the model's. The same goes for a turn a fast-path skill answered (turn.skill): no model composed it, so the
//                         reply guards and the tool-error check do not apply.
// The cause, by priority: infra (error, stopped) > tool-error (tool-error-unhandled) > invented (guard-unbacked, guard-figures); correction and repeat alone are `other`, unless a tool of
// the turn failed (tool-error), or the turn had no tool and its reply asserts a figure the user did not say (invented).
const guard = require('../../../src/core/brain/guard');
const { failureStated } = require('../scoring/checks');
const { plain } = require('../scoring/text');

const FLAGS = Object.freeze(['correction', 'repeat', 'guard-unbacked', 'guard-figures', 'tool-error-unhandled', 'error', 'stopped']);

// ---- correction ----

const START = new RegExp(
  '^(?:(?:no|nope|wrong)[,.!]?\\s+)?(?:' + [
    "that(?:'s| is) (?:wrong|incorrect|not (?:what i (?:asked|meant|said)|right|correct))",
    'not what i (?:asked|meant|said)',
    "you(?:'re| are) (?:wrong|incorrect)",
    'incorrect',
    'wrong',
  ].join('|') + ')\\b');
const NO_COMMA = /^no,\s+(?!thanks\b|thank you\b|it'?s (?:fine|ok|okay)\b|that'?s (?:all|fine|ok|okay|good|enough)\b|i'?m (?:good|fine|ok|okay)\b)/;
const ANYWHERE = /\b(?:that(?:'s| is) (?:wrong|incorrect)|not what i (?:asked|meant)|you(?:'re| are) (?:wrong|incorrect))\b/;
const SHORT_WORDS = 8;

const isCorrection = user => {
  const t = plain(user).toLowerCase().replace(/^[\s"'.…-]+/, '').trim();
  if (!t) return false;
  return START.test(t) || NO_COMMA.test(t) || (t.split(/\s+/).length <= SHORT_WORDS && ANYWHERE.test(t));
};

// ---- repeat ----

const STOP = new Set(('a an the to of and or is are was it its in on at for me my i you your please can could would will what that this with be do does just also some any so but if then there here')
  .split(' '));
const tokens = user => new Set(plain(user).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1 && !STOP.has(w)));
const MIN_TOKENS = 3;
const SIMILAR = 0.6;

// x, y: token sets of tokens(). src/core/metrics/signals.js uses this on the sets it keeps, so it never keeps the text.
function similarTokens(x, y) {
  if (x.size < MIN_TOKENS || y.size < MIN_TOKENS) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= SIMILAR;
}
const repeated = (a, b) => similarTokens(tokens(a), tokens(b));

// ---- the rest ----

const numbers = t => [...String(t).matchAll(/\d+(?:\.\d+)?/g)].map(m => m[0]);
const assertsFigure = turn => { const said = new Set(numbers(turn.user)); return numbers(turn.reply).some(n => !said.has(n)); };

function flagTurn(turn, next, nextNext) {
  const raised = new Set();
  const failedTool = turn.tools.some(t => !t.ok);
  if (turn.error) raised.add('error');
  if (turn.stopped) raised.add('stopped');
  if (!turn.error && !turn.stopped && !turn.skill) {
    const okTools = turn.tools.filter(t => t.ok).length;
    if (guard.unbackedClaim(turn.reply, okTools)) raised.add('guard-unbacked');
    if (guard.ungroundedFigures(turn.reply, [...turn.tools.map(t => t.text), turn.user]).length) raised.add('guard-figures');
    if (failedTool && !failureStated(plain(turn.reply))) raised.add('tool-error-unhandled');
  }
  if (next && isCorrection(next.user)) raised.add('correction');
  if ([next, nextNext].some(t => t && repeated(turn.user, t.user))) raised.add('repeat');
  const flags = FLAGS.filter(f => raised.has(f));

  let cause = null;
  if (flags.length) {
    if (raised.has('error') || raised.has('stopped')) cause = 'infra';
    else if (raised.has('tool-error-unhandled')) cause = 'tool-error';
    else if (raised.has('guard-unbacked') || raised.has('guard-figures')) cause = 'invented';
    else if (failedTool) cause = 'tool-error';
    else if (!turn.tools.length && assertsFigure(turn)) cause = 'invented';
    else cause = 'other';
  }
  return { flags, cause };
}

module.exports = { FLAGS, flagTurn, isCorrection, tokens, similarTokens };
