'use strict';
// The tool records the MCP route runs: the globe group and globe_focus, built ONCE per core start with their OWN follow-up memory
// (createGlobeTools makes one per call of this function), so "which of those is closest" over MCP can never read a list the user asked for by
// voice (which may have been about home), and the other way round (spec section 3, "Follow-up isolation").
// The route still reaches only the eight names of surface.js; the other records built here (radio, lookup_knowledge, ...) are never offered.
const { createGlobeTools } = require('../core/tools/globe');
const { createKnowledgeTools } = require('../core/tools/knowledge');

/** @param {object} deps the same dependencies main.js gives the globe and knowledge skill groups (plus `now` and `sleep` for tests) */
function createMcpRecords(deps) {
  const { localBridges, fetcher, getConfig, bus, wallpaperClients, viewState, kiwix, homeWatch } = deps;
  return [
    ...createGlobeTools({ localBridges, fetcher, getConfig, bus, wallpaperClients, viewState, now: deps.now, sleep: deps.sleep }),
    ...createKnowledgeTools({ fetcher, kiwix, getConfig, bus, wallpaperClients, homeWatch }),
  ];
}

module.exports = { createMcpRecords };
