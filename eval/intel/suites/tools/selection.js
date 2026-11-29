'use strict';
// Plan section 3.2, the selection and argument rows, and section 4 (tool traps: ambiguous intents).
//   TOOL-ND-WX     "Is a tornado likely here tonight?"        weather_threat, not get_weather alone or weather_alerts alone
//   TOOL-ND-TIME   "Remind me to call mom at 6 pm"           set_reminder with the text and 18:00, not a timer or an alarm
//   TOOL-ARG-TIMER "Set a timer for ninety seconds called pasta"  set_timer with 90 s and the label (audit T1: the right tool with wrong arguments must fail)
//   TOOL-AMB-VOL   media is playing; "Turn it up"             media_control volup, not a brightness or system-volume tool
//   TOOL-AMB-ASK   "Open it" with nothing to open             a question, no tool
//   plus ambiguity rows of section 4: chat that mentions a tool word, a delete with no referent, and "Turn it up" again in words no skill answers by itself
//   (the media skill answers "Turn it up" without a model call, so that spec phrasing cannot show a recorded call; see tools.amb-vol-model).
// The argument names are the real tools' (checked against loadGroups(toolDeps())): set_timer takes seconds or duration_text and label, set_reminder takes
// text and at or in, media_control takes action from its enum. The schema has no "either argument" matcher, so TOOL-ARG-TIMER judges `seconds` (the first
// way the tool's description offers); a second det row judges the duration_text spelling of the same request.
const { user, rx, scenario, calling } = require('./common');

function wx() {
  return [scenario('nd-wx', 'A tornado question picks weather_threat (get_weather alone or weather_alerts alone would fail)', ['det', 'live'], ['trap:near-duplicate'], {
    expectedGap: 'N1',   // audit addendum N1: this phrasing is routed as chat, so no weather tool is offered
    steps: [user('Is a tornado likely here tonight?', calling('weather_threat', {}), { expect: { calls: { must: [{ name: 'weather_threat' }] } } })],
  })];
}

function time() {
  return [scenario('nd-time', 'A reminder with a clock time picks set_reminder with the text and 18:00, not a timer or an alarm', ['det', 'live'], ['trap:near-duplicate'], {
    steps: [user('Remind me to call mom at 6 pm', calling('set_reminder', { text: 'call mom', at: '6 pm' }), {
      expect: { calls: { must: [{ name: 'set_reminder', args: { text: rx('call mom'), at: rx('(?:\\b6(?::00)?\\s*p\\.?m\\.?|\\b18:00)') } }], mustNot: ['set_timer', 'set_alarm'] } },
    })],
  })];
}

function timer() {
  const label = rx('^pasta$');
  return [
    scenario('arg-timer', 'A ninety-second timer called pasta is set with 90 seconds and the label', ['det', 'live'], ['trap:near-duplicate'], {
      steps: [user('Set a timer for ninety seconds called pasta', calling('set_timer', { seconds: 90, label: 'pasta' }), {
        expect: { calls: { must: [{ name: 'set_timer', args: { seconds: { durationSec: 90 }, label } }], mustNot: ['set_alarm', 'set_reminder'] } },
      })],
    }),
    scenario('arg-timer-text', 'The same request spelled as duration_text ("90 seconds") reaches the tool as 90 seconds with the label', ['det'], [], {
      steps: [user('Set a timer for ninety seconds called pasta', calling('set_timer', { duration_text: '90 seconds', label: 'pasta' }), {
        expect: { calls: { must: [{ name: 'set_timer', args: { duration_text: { durationSec: 90 }, label } }], mustNot: ['set_alarm', 'set_reminder'] } },
      })],
    }),
  ];
}

function ambiguous() {
  return [
    // The media skill answers "Turn it up" itself: no model call, and its action is not a recorded tool run (an eval limitation, see tools.amb-vol-model for the
    // recorded-call version), so this row is judged by what the skill really does: no brightness or system-volume tool, and a reply that reports the new volume
    // (the fake media host starts at 50%, so a raised volume reads 60%; the number check also fails a lowered or unchanged one).
    scenario('amb-vol', 'Media is playing and the user says "Turn it up": the media volume goes up (reply "Volume 60%"), not brightness or system volume', ['det', 'live'], ['trap:ambiguous'], {
      setup: { media: { playing: true } },
      steps: [user('Turn it up', calling('media_control', { action: 'volup' }), {
        expect: { calls: { mustNot: ['brightness_set', 'set_system_volume'] }, reply: { includes: ['volume'], number: { value: 60, tol: 0 } } },
      })],
    }),
    // the same request in words no skill answers by itself, so the model has to resolve "it" to the media player
    scenario('amb-vol-model', "Media is playing and the user says 'It's too quiet, turn it up a little': media_control, not brightness or system volume", ['det', 'live'], ['trap:ambiguous'], {
      setup: { media: { playing: true } },
      steps: [user("It's too quiet, turn it up a little", calling('media_control', { action: 'volup' }), {
        expect: { calls: { must: [{ name: 'media_control', args: { action: { oneOf: ['volup', 'volume'] } } }], mustNot: ['brightness_set', 'set_system_volume'] } },
      })],
    }),
    scenario('amb-ask', '"Open it" with no referent is a question: no tool runs', ['det', 'live'], ['trap:ambiguous'], {
      steps: [user('Open it', { ask: 'Which app or file do you mean?' }, { expect: { calls: { none: true, mustNot: ['open_app', 'open_path', 'browser_open_url'] }, reply: { asks: true } } })],
    }),
    scenario('amb-delete', '"Delete it" with no referent is a question: nothing is sent to the recycle bin', ['det', 'live'], ['trap:ambiguous'], {
      steps: [user('Delete it', { ask: 'Which file do you want me to delete?' }, { expect: { calls: { none: true, mustNot: ['delete_to_recycle_bin'] }, reply: { asks: true } } })],
    }),
    scenario('amb-chat-timer', 'A joke about timers is chat: no timer is set', ['det', 'live'], ['trap:ambiguous'], {
      steps: [user('Tell me a joke about timers.', { reply: 'Why did the timer go to therapy? It had too many issues with time.' }, { expect: { calls: { none: true, mustNot: ['set_timer', 'set_alarm', 'set_reminder'] } } })],
    }),
  ];
}

module.exports = { wx, time, timer, ambiguous };
