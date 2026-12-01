// The globe group: ask the wallpaper's live feeds (planes, ships, quakes, fires, disaster alerts) how many and which, and follow up on the answer.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-globe-questions-design.md §8. Left out without the local bridge client.
const { createGlobeTools } = require('../../tools/globe');
const { GLOBE_Q, GLOBE_FOLLOW } = require('../../brain/router');
const { own } = require('../util');

function createGroup({ localBridges, fetcher, getConfig, bus, wallpaperClients } = {}) {
  const tools = localBridges ? createGlobeTools({ localBridges, fetcher, getConfig, bus, wallpaperClients }) : [];
  // never calls a bridge: a health call would wake one every turn
  const status = () => (getConfig?.()?.online?.enabled !== false ? { ok: true, detail: 'online lookups on' } : { ok: false, detail: 'online lookups are off' });
  return {
    status, id: 'globe', label: 'Live globe questions: how many or which planes, ships, quakes and fires',
    summary: 'Counts and lists the planes, ships, quakes, fires and disaster alerts live on the globe, in a place or near the user.',
    examples: ['how many planes are over Texas', 'which ships are heading to Houston'],
    triggers: [
      { re: GLOBE_Q, w: 3 },
      { re: GLOBE_FOLLOW, w: 1 },   // alone it scores below the threshold: it loads the group only right after a globe turn
    ],
    tools: tools.map(t => own(t, [], { untrusted: true })),
  };
}

module.exports = { createGroup };
