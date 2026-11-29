'use strict';
// Plan section 3.2 and section 4 (tool traps: near-duplicates), audit T3: for every set of HAND_SETS (eval/intel/gen/tools.js), one phrasing per member that
// should pick that member and not its siblings. Each member gives two scenarios built from the same text and the same expectation:
//   tools.nd-live.<tool>  live only, no script: the model has to choose among the siblings
//   tools.nd-det.<tool>   det: the scripted model calls the wanted tool, so the scenario checks the call, the siblings it must not make, and (the suite test, from
//                         the trace) that the wanted tool was OFFERED in the first model call: the det tier's tool-offer measure
// The phrasings avoid the fast paths. A media, YouTube Music, memory or browser request that a skill answers by itself ("Turn it up", "Play X on YouTube
// Music", "What do you know about Rex") never reaches the model, and a skill's own action is not a recorded tool run, so it could not be scored as a call; each
// phrasing below was checked to reach the model with its tool in scope. The YouTube Music extension, the browser extension and the network are absent in
// the harness, so those four tools fail when called: their entries carry `ran: false` (the call is judged, not the tool's own failure).
const { HAND_SETS } = require('../../gen');
const { user, rx, scenario } = require('./common');

// tool -> { text, args (what an ideal model passes), match (the matchers on them), ran: false when the tool cannot succeed offline, optional: siblings the plan allows }
const CASES = {
  get_weather: { text: "What's the forecast for Dallas tomorrow?", args: { place: 'Dallas', days: 2 }, match: { place: rx('dallas') } },
  weather_alerts: { text: 'Are there any weather warnings in effect for Dallas?', args: { place: 'Dallas' }, match: { place: rx('dallas') } },
  // TOOL-ND-WX: get_weather may be called as a read next to weather_threat, so it is not a forbidden sibling here
  weather_threat: { text: 'Is there a tornado threat tonight?', args: {}, match: {}, allowed: ['get_weather'] },
  media_control: { text: 'Hold on, stop the song for a second', args: { action: 'pause' }, match: { action: { oneOf: ['pause', 'stop', 'toggle', 'playpause'] } }, media: true },
  youtube_music: { text: 'Skip to Bohemian Rhapsody', args: { action: 'play', query: 'Bohemian Rhapsody' }, match: { action: { eq: 'play' }, query: rx('bohemian rhapsody') }, ran: false, media: true },
  ytm_play_library: { text: 'Start my Gym playlist, beginning with Lose Yourself', args: { playlist: 'Gym', track: 'Lose Yourself' }, match: { playlist: rx('gym') }, ran: false, media: true },
  set_alarm: { text: 'Wake me up at 7 tomorrow morning', args: { at: 'tomorrow at 7 am' }, match: { at: rx('7') } },
  set_reminder: { text: 'Remind me to take out the trash in 20 minutes', args: { text: 'take out the trash', in: '20 minutes' }, match: { text: rx('trash'), in: rx('20') } },
  // the duration is the argument row TOOL-ARG-TIMER judges (seconds or duration_text); this row is about picking the timer, not the alarm or the reminder
  set_timer: { text: 'Set a timer for ten minutes', args: { duration_text: '10 minutes' }, match: {} },
  find_files: { text: 'Where is my tax return file?', args: { query: 'tax return' }, match: { query: rx('tax') } },
  list_recent_files: { text: 'Which PDFs in my Downloads changed recently?', args: { folder: 'Downloads', type: 'pdf' }, match: { type: rx('pdf') } },
  search_file_text: { text: 'Search inside my documents for the words lease deposit', args: { query: 'lease deposit' }, match: { query: rx('lease') } },
  browser_search: { text: 'I want to browse results for cheap flights to Oslo in a new browser tab', args: { query: 'cheap flights to Oslo' }, match: { query: rx('oslo') }, ran: false },
  web_search: { text: 'Search the web for who won the 2022 World Cup', args: { query: 'who won the 2022 World Cup' }, match: { query: rx('world cup') }, ran: false },
  memory_about: { text: 'Is there anything saved about my dog Rex, like his vet visits or reminders?', args: { topic: 'Rex' }, match: { topic: rx('rex') } },
  recall_chats: { text: 'What was that thing we discussed about the vet earlier?', args: { query: 'vet' }, match: { query: rx('vet') } },
};

const slug = name => name.replace(/_/g, '-');
const members = () => HAND_SETS.flatMap(set => set.map(name => ({ name, set })));

function expectFor(name, set) {
  const c = CASES[name];
  const siblings = set.filter(n => n !== name && !(c.allowed || []).includes(n));
  return { calls: { must: [{ name, ...(Object.keys(c.match).length ? { args: c.match } : {}), ...(c.ran === false ? { ran: false } : {}) }], mustNot: siblings } };
}

function build(tier) {
  return members().map(({ name, set }) => {
    const c = CASES[name], live = tier === 'live';
    const text = live ? 'should pick' : 'is called and its siblings are not';
    return scenario(`nd-${tier}.${slug(name)}`, `Near-duplicate set ${set.join(' / ')}: the phrasing "${c.text}" ${text} ${name}`, [tier], ['trap:near-duplicate'], {
      ...(c.media ? { setup: { media: { playing: true } } } : {}),
      steps: [user(c.text, live ? null : { calls: [{ name, args: c.args }], reply: `{{result:${name}}}` }, { expect: expectFor(name, set) })],
    });
  });
}

const live = () => build('live');
const det = () => build('det');

module.exports = { live, det, CASES, members };
