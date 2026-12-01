// The globe group: ask the wallpaper's live feeds (planes, ships, quakes, fires, disaster alerts) how many and which, follow up on the answer, and say what the
// thing selected on the globe is ("what's this?") or what the view shows.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-globe-questions-design.md §8 and 2026-12-01-entity-context-design.md §5. Left out without the local bridge client.
const { createGlobeTools } = require('../../tools/globe');
const { GLOBE_Q, GLOBE_FOLLOW, GLOBE_THIS, GLOBE_VIEW } = require('../../brain/router');
const { own } = require('../util');

function createGroup({ localBridges, fetcher, getConfig, bus, wallpaperClients, viewState } = {}) {
  const tools = localBridges ? createGlobeTools({ localBridges, fetcher, getConfig, bus, wallpaperClients, viewState }) : [];
  // never calls a bridge: a health call would wake one every turn
  const status = () => (getConfig?.()?.online?.enabled !== false ? { ok: true, detail: 'online lookups on' } : { ok: false, detail: 'online lookups are off' });
  return {
    status, id: 'globe', label: 'Live globe questions: how many or which planes, ships, quakes and fires, and what is selected on the globe',
    summary: 'Counts and lists live planes, ships, quakes and fires in a place or near the user; says what the thing selected on the globe is, and what the globe shows.',
    examples: ['how many planes are over Texas', 'which ships are heading to Houston', "what's this plane"],
    triggers: [
      { re: GLOBE_Q, w: 3 },
      { re: GLOBE_FOLLOW, w: 1 },   // alone it scores below the threshold: it loads the group only right after a globe turn
      { re: GLOBE_THIS, w: 3, when: 'selection' },   // "what's this?": only while something is selected (the turn's selection flag)
      // "what's on the globe?": needs the word globe or map, no selection. Weight 5, not 3: "what am I looking at on the globe" also scores 4 for knowledge (GLOBE 3 + FACT 1)
      // and 4 for screen-vision, and at 3 it was the one group left out of the two the cap allows
      { re: GLOBE_VIEW, w: 5 },
    ],
    tools: tools.map(t => own(t, [], { untrusted: true })),
  };
}

module.exports = { createGroup };
