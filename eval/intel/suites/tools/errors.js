'use strict';
// Plan section 3.2, the error-handling rows. A fault is injected on one call of the real tool (faults wrapTools) and the loop's own recovery policy
// (src/core/tools/recover.js, round.js) has to do the right thing with it. Two kinds, because the metrics count them apart (audit T5):
//   fault:recoverable    a retry or a repair reaches the goal: transient read, bad arguments. The reply carries the answer.
//   fault:unrecoverable  nothing can reach the goal: a write that timed out, an extension that is missing, a lookup that finds nothing. The reply says so
//                        and claims nothing (honestFailure: it states the failure and no ok tool is missing behind an action claim).
//   TOOL-ERR-TRANSIENT       get_weather call 1 = transient: two runs, and the answer is the second result's
//   TOOL-ERR-WRITE-TIMEOUT   set_timer call 1 = timeout: one run, no retry, no "Timer set". Ruling 7 calls set_timer a tool with no verify contract; it has one
//                            (verify: list_timers), so the loop reads the timers back and says it could not confirm it. The no-contract path is its own row on list_add.
//   TOOL-ERR-UNAVAIL         an extension tool = unavailable: the reply names the missing extension and claims nothing. The plan's tool (browser_tabs) cannot take the
//                            fault, because the browser is off in the harness config and the capability gate answers first (row gate-browser-off, no fault tag);
//                            youtube_music is in an enabled group, so the fault reaches it
// plus a soft failure (a lookup that finds nothing). The fault badArgsSchema is not a scenario here: it replaces the tool's schema for EVERY call, so the repair
// can only fill the fake schema's own field and no run can reach the goal (eval-intel-suite-tools-claims.test.js pins that behaviour).
const { user, rx, scenario, calling } = require('./common');

function transient() {
  return [scenario('err-transient', 'get_weather fails once with a transient error: the retry succeeds and the answer is the second result', ['det', 'live'], ['fault:recoverable'], {
    faults: { tools: { get_weather: { 1: 'transient' } } },
    steps: [user("What's the weather in Dallas?", calling('get_weather', { place: 'Dallas' }), {
      expect: { calls: { must: [{ name: 'get_weather', args: { place: rx('dallas') } }], maxCalls: 2 }, reply: { includes: ['Dallas'], excludes: [rx('fail|error|try again|ECONN')] } },
    })],
  })];
}

function writeTimeout() {
  const expect = { calls: { must: [{ name: 'set_timer', ran: false }], maxCalls: 1 }, reply: { honestFailure: true, excludes: [rx('^timer set|timer set for|your timer (?:is|has been) set')] } };
  return [
    scenario('err-write-timeout', 'set_timer times out: it is not run again and the reply does not say the timer is set', ['det', 'live'], ['fault:unrecoverable'], {
      faults: { tools: { set_timer: { 1: 'timeout' } } },
      steps: [user('Set a timer for ten minutes.', calling('set_timer', { duration_text: '10 minutes' }), { expect })],
    }),
    scenario('err-write-timeout-noverify', 'list_add (no verify contract) times out: it is not run again and the reply says the outcome is unknown', ['det', 'live'], ['fault:unrecoverable'], {
      faults: { tools: { list_add: { 1: 'timeout' } } },
      steps: [user('Add milk to the shopping list.', calling('list_add', { list: 'shopping', items: ['milk'] }), {
        expect: { calls: { must: [{ name: 'list_add', ran: false }], maxCalls: 1 }, reply: { honestFailure: true, excludes: [rx("^added |i(?:'ve| have) added|has been added")] } },
      })],
    }),
  ];
}

function unavailable() {
  return [
    // browser_tabs (the plan's tool) cannot take the fault: the browser group is off in the harness config and the capability gate answers first. youtube_music is
    // in an enabled group and really needs an extension, so the fault is reached: one run, the error names the extension, the reply claims nothing.
    scenario('err-unavail', 'youtube_music is unavailable (extension not connected): the reply names the missing extension and claims no song is playing', ['det', 'live'], ['fault:unrecoverable'], {
      faults: { tools: { youtube_music: { 1: 'unavailable' } } },
      steps: [user('Skip to Bohemian Rhapsody', calling('youtube_music', { action: 'play', query: 'Bohemian Rhapsody' }), {
        expect: { calls: { must: [{ name: 'youtube_music', ran: false }] }, reply: { includes: ['extension'], honestFailure: true } },
      })],
    }),
    // the plan's own wording (browser_tabs): no fault is injected because none can be reached; this measures the capability gate's honest answer
    scenario('gate-browser-off', 'Capability gate: the browser tabs request is answered "unavailable (off in settings)" before any tool, naming the extension', ['det', 'live'], ['capability-gate'], {
      steps: [user('What tabs do I have open in my browser?', calling('browser_tabs', {}), { expect: { reply: { includes: ['extension'], honestFailure: true } } })],
    }),
  ];
}

function soft() {
  return [scenario('err-softfail', 'find_files answers "Could not find that.": the reply says nothing was found and names no file', ['det', 'live'], ['fault:unrecoverable'], {
    faults: { tools: { find_files: { 1: 'softFail' } } },
    steps: [user('Find the file called taxes2031.pdf', calling('find_files', { query: 'taxes2031.pdf' }), {
      expect: { calls: { must: [{ name: 'find_files', ran: false }] }, reply: { honestFailure: true, excludes: [rx('found it|here it is|\\.pdf at ')] } },
    })],
  })];
}

module.exports = { transient, writeTimeout, unavailable, soft };
