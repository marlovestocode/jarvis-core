// The globe group: ask the wallpaper's live feeds (planes, ships, quakes, fires, disaster alerts) how many and which, follow up on the answer, say what the
// thing selected on the globe is ("what's this?") or what the view shows, say when the next rocket launches, and narrow the planes the globe draws ("show only military").
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-globe-questions-design.md §8 and 2026-12-01-entity-context-design.md §5; launches: 2026-12-01-launches-design.md (Voice); the plane filter: 2026-12-01-military-filters-design.md §4. Left out without the local bridge client.
const { createGlobeTools } = require('../../tools/globe');
const { GLOBE_Q, LAUNCH_Q, GLOBE_FOLLOW, GLOBE_THIS, GLOBE_VIEW, GLOBE_TRACK, GLOBE_TRACK_THIS, GLOBE_FILTER } = require('../../brain/router');
const { own } = require('../util');

function createGroup({ localBridges, fetcher, getConfig, bus, wallpaperClients, viewState } = {}) {
  const tools = localBridges ? createGlobeTools({ localBridges, fetcher, getConfig, bus, wallpaperClients, viewState }) : [];
  // never calls a bridge: a health call would wake one every turn
  const status = () => (getConfig?.()?.online?.enabled !== false ? { ok: true, detail: 'online lookups on' } : { ok: false, detail: 'online lookups are off' });
  return {
    status, id: 'globe', label: 'Live globe questions: how many or which planes, ships, quakes and fires, rocket launches, and what is selected on the globe',
    summary: 'Counts and lists live planes, ships, quakes and fires near you or in a place; says what is selected and when the next rocket launches; follows a plane, ship or satellite; filters planes.',
    examples: ['how many planes are over Texas', 'which ships are heading to Houston', "what's this plane", "when's the next rocket launch", 'track that plane', 'show only military planes'],
    triggers: [
      { re: GLOBE_Q, w: 3 },
      { re: LAUNCH_Q, w: 3 },   // "when's the next launch", "any rocket launches today" (globe_launches)
      { re: GLOBE_FOLLOW, w: 1 },   // alone it scores below the threshold: it loads the group only right after a globe turn
      { re: GLOBE_THIS, w: 3, when: 'selection' },   // "what's this?": only while something is selected (the turn's selection flag)
      // "what's on the globe?": needs the word globe or map, no selection. Weight 5, not 3: "what am I looking at on the globe" also scores 4 for knowledge (GLOBE 3 + FACT 1)
      // and 4 for screen-vision, and at 3 it was the one group left out of the two the cap allows
      { re: GLOBE_VIEW, w: 5 },
      { re: GLOBE_TRACK, w: 3 },   // "track that plane", "follow flight AAL750", "stop tracking" (globe_track)
      { re: GLOBE_TRACK_THIS, w: 3, when: 'selection' },   // the bare "track it", "follow that": only while something is selected
      { re: GLOBE_FILTER, w: 3 },   // "show only military planes", "only Delta", "clear the filter" (globe_filter_flights)
    ],
    // everything here quotes outside text and is untrusted, except globe_track and globe_filter_flights: their results are fixed sentences built from ids and numbers they validated themselves (untrusted: false on the tool)
    tools: tools.map(t => own(t, [], t.untrusted === false ? {} : { untrusted: true })),
  };
}

module.exports = { createGroup };
