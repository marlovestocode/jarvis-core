// The globe group: ask the wallpaper's live feeds (planes, ships, quakes, fires, disaster alerts) how many and which, follow up on the answer, say what the
// thing selected on the globe is ("what's this?") or what the view shows, say when the next rocket launches, narrow the planes the globe draws ("show only military"), and play or stop a live radio station ("play a radio station from Tokyo").
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-globe-questions-design.md §8 and 2026-12-01-entity-context-design.md §5; launches: 2026-12-01-launches-design.md (Voice); the plane filter: 2026-12-01-military-filters-design.md §4; radio: 2026-12-01-radio-design.md (Voice). Left out without the local bridge client.
const { createGlobeTools } = require('../../tools/globe');
const { GLOBE_Q, LAUNCH_Q, GLOBE_FOLLOW, GLOBE_THIS, GLOBE_VIEW, GLOBE_TRACK, GLOBE_TRACK_THIS, GLOBE_FILTER, GLOBE_OUTLINE, GLOBE_DISTANCE, GLOBE_PIN, GLOBE_CIRCLE, GLOBE_CLEAR_MAP, GLOBE_ROUTE, GLOBE_TOUR, GLOBE_LAYER, GLOBE_UNDO, RADIO_Q } = require('../../brain/router');
const { own } = require('../util');

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'how many planes are over Texas',
  'which ships are heading to Houston',
  'when\'s the next rocket launch',
  'outline Texas',
  'drop a pin on Mount Everest',
  'show wildfires',
  'track that plane',
  'show the satellite view',
];

function createGroup({ localBridges, fetcher, getConfig, bus, wallpaperClients, viewState } = {}) {
  const tools = localBridges ? createGlobeTools({ localBridges, fetcher, getConfig, bus, wallpaperClients, viewState }) : [];
  // never calls a bridge: a health call would wake one every turn
  const status = () => (getConfig?.()?.online?.enabled !== false ? { ok: true, detail: 'online lookups on' } : { ok: false, detail: 'online lookups are off' });
  return {
    status, id: 'globe', phrasings: PHRASINGS, label: 'Live globe questions: how many or which planes, ships, quakes and fires, rocket launches, what is selected on the globe, live radio stations, and drawing on the globe (outlines, distances, pins, circles, routes) and camera tours',
    summary: 'Counts and lists live planes, ships, quakes, fires and saved dams and data centers; turns globe layers on or off; selection, planes, radio, drawing, routes, tours.',
    examples: ['how many planes are over Texas', 'which ships are heading to Houston', "what's this plane", "when's the next rocket launch", 'track that plane', 'show only military planes', 'play a radio station from Tokyo', 'outline Texas', 'how far is Paris from London', 'show me the drive from Austin to Dallas', 'play the orbital watch', 'drop a pin on Mount Everest', 'clear the map', 'show the satellite view', 'hide the clouds'],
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
      // map drawing (plan 21): outline a place, measure a distance, pin, circle, clear the map (globe_outline, globe_distance, globe_pin, globe_circle, globe_clear)
      { re: GLOBE_OUTLINE, w: 3 },   // "outline Texas", "trace the border of France"; "outline an essay about Texas" is not
      { re: GLOBE_DISTANCE, w: 3 },   // "how far is Paris from London"; "how far is the moon" is not
      { re: GLOBE_PIN, w: 3 },   // "drop a pin on Mount Everest"; "pin this tab" is not
      { re: GLOBE_CIRCLE, w: 3 },   // "draw a 200 km circle around home"
      { re: GLOBE_CLEAR_MAP, w: 3 },   // "clear the map", "remove the last mark"; "clear the filter" is GLOBE_FILTER
      // directions and tours (plan 23): globe_route, globe_tour
      { re: GLOBE_ROUTE, w: 3 },   // "show me the drive from Austin to Dallas", "directions from Waco to Fort Worth"; "plan a drive to Dallas" is not
      { re: GLOBE_TOUR, w: 5 },   // 5, not 3: with "play" the media group scores 3 and the globe group lost the tie. "play the orbital watch", "solar system tour", "fly the route", "stop the tour"; "tour of the house" is not
      { re: GLOBE_LAYER, w: 5 },   // plan 27 (globe_layer): "show the satellite view", "hide the clouds", "turn on undersea cables". 5, not 3: "turn on ..." also scores the system group; "turn on the lights" is not
      { re: GLOBE_UNDO, w: 1 },   // the bare "remove the last one", "undo that": alone it scores below the threshold, so it loads the group only right after a globe turn
      { re: RADIO_Q, w: 5 },   // "play a radio station from Tokyo", "play jazz radio near Paris", "stop the radio" (radio_play, radio_stop). 5, not 3: with "play" the media group scores 3 and a third group would be cut
    ],
    // everything here quotes outside text and is untrusted, except globe_track, globe_filter_flights, radio_stop and the five drawing tools (globe_outline, globe_distance, globe_pin, globe_circle, globe_clear) and globe_route, globe_tour and globe_layer: their results are fixed sentences built from ids and numbers they validated themselves (untrusted: false on the tool). radio_play is untrusted: it quotes a station name
    tools: tools.map(t => own(t, [], t.untrusted === false ? {} : { untrusted: true })),
  };
}

module.exports = { createGroup };
