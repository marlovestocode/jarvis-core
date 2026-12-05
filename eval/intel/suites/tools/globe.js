'use strict';
// Plan 02 Task 4, spec section 11: the det rows for the globe questions ("how many planes are over Texas?", "which of those is the highest?"). Ten scenarios,
// ids tools.globe-1 .. tools.globe-10, tags ['globe'], tiers ['det', 'live'], with permissive matchers: `layer` eq, `place` a case-insensitive regex, `filter` any (the
// model may spell the filter its own way; the tool validates it). The det model makes exactly the call written in the script, so a row judges the call, and what the
// tool then did with the fixtures of test/fixtures/globe (served by the harness's stub localBridges): the suite test also checks from the trace that the wanted tool
// was OFFERED in the first model call, which is what proves the routing (GLOBE_Q, GLOBE_FOLLOW and the group triggers). A live row has no script: the model chooses.
//   1  planes over Texas                  globe_count            5  biggest quake today        globe_list, sort biggest      9  tankers in the Gulf   globe_count, filter
//   2  planes in the air (no area)        globe_count, no area   6  follow-up "the highest"    globe_followup                10 trap: zoom into Texas  globe_focus, not a globe question
//   3  above 40,000 ft near me            globe_list, near me    7  follow-up "show the fastest one"  globe_followup, show
//   4  ships heading to Houston           globe_list, filter     8  wildfires over 10,000 acres  globe_list, filter
//   Plan 03 (entity context) adds 11 and 12, which seed the wallpaper's view state (setup.globe):
//   11 "What's this?" with a plane selected   globe_whats_this     12 "What am I looking at on the globe?"   globe_whats_this, about view
//   Plan 04 (track and trails) adds 13 and 14: "Track that plane" with a plane selected (globe_track), and "Stop tracking" with that plane tracked (globe_track, on false)
//   Plan 11 (military flights and filters) adds 15 to 20: the plane filter by voice (globe_filter_flights: military, an airline, helicopters, an altitude, clear), and the trap
//   "How many military planes are over Texas?" which is a question (globe_count) and must not change the filter
//   Plan 12 (radio on the globe) adds 21 to 29: play a radio station (radio_play: a place, a genre near a place, near me, a station by name), stop the radio (radio_stop), and four traps that
//   must stay with the media tools ("Play jazz radio", "Start a radio from this song", "Play Radio Gaga by Queen", bare "Stop"): radio_play / radio_stop are not called (rows 27 and 29 call the
//   media tool; 26 and 28 are taken by the media fast path before any model call), and the suite test checks from the trace that the radio tools were not even OFFERED for them.
//   Plan 21 (map drawing) adds 30 to 37: outline a place (globe_outline: Texas, the Gulf of Mexico), measure a distance (globe_distance: Paris to London, Tokyo from here), drop a pin (globe_pin), draw a circle (globe_circle,
//   200 km around me) and clear the map (globe_clear: bare, and last true after an outline). The geocoder is denied in the harness, so the point rows (32, 33, 34) judge the call (ran: false); outline, circle and clear run for real
//   (no wallpaper posts a view state, so they say they cannot confirm and claim nothing). Row 37 has two steps: "Remove the last one" alone does not load the globe group, it follows a globe turn.
//   Plan 23 (directions and tours) adds 38 to 43: a drive and a walk (globe_route; the places cannot be looked up here, so 38 and 41 judge the call), the orbital watch, "Stop the tour" and the solar system tour
//   (globe_tour, run for real), and a route from "here" (43), which the tool refuses with its fixed home line before any lookup or bridge call.
//   Plan 27 (voice layers and infrastructure) adds 44 to 50: layers by voice (globe_layer: satellite view on, clouds off, undersea cables on, data centers on; no wallpaper posts a view state, so it says it cannot confirm and claims
//   nothing), the trap "Turn on the lights" (not a globe request: globe_layer is not even offered), and the infrastructure questions (globe_count dams in Texas runs for real on the committed list; globe_list data centers near
//   Dallas judges the call, ran: false, because the geocoder is denied in the harness).
const { user, rx, scenario, calling } = require('./common');

const ANY = { any: true };
const NONE = { absent: true };
const layer = name => ({ eq: name });

// the fixtures' bridge answers are stamped 2026-12-01T12:10:31Z; the follow-up memory refuses a list whose data is over 10 minutes old, so a row runs at that moment
const CLOCK = '2026-12-01T12:11:00.000Z';

const call = (name, match, extra = {}, ran) => ({ calls: { must: [{ name, args: match, ...(ran === false ? { ran: false } : {}) }], ...extra } });

function globe() {
  const row = (n, title, steps, globe) => scenario(`globe-${n}`, title, ['det', 'live'], ['globe'], { setup: { clock: CLOCK, ...(globe ? { globe } : {}) }, steps });
  return [
    row(1, 'How many planes are over Texas: globe_count on flights with the place', [
      user('How many planes are over Texas?', calling('globe_count', { layer: 'flights', place: 'Texas' }), { expect: call('globe_count', { layer: layer('flights'), place: rx('texas') }) }),
    ]),
    row(2, 'How many planes are in the air right now: globe_count on flights, no place and not near me', [
      user('How many planes are in the air right now?', calling('globe_count', { layer: 'flights' }), { expect: call('globe_count', { layer: layer('flights'), place: NONE, near_me: NONE }) }),
    ]),
    row(3, 'Anything above 40,000 feet near me: globe_list on flights, near me, with an altitude filter', [
      user('Anything above 40,000 feet near me?', calling('globe_list', { layer: 'flights', near_me: true, filter: { altitude_above_ft: 40000 } }),
        { expect: call('globe_list', { layer: layer('flights'), near_me: { eq: true }, filter: ANY }) }),
    ]),
    row(4, 'Which ships are heading to Houston: globe_list on ships with a destination filter; the answer says ships with no destination are not counted', [
      // NOTE: the reply below is a scripted literal, not the tool's text: {{result:globe_list}} keeps only the first 120 characters of a result, which are the source-data
      // header. So reply.includes here judges the script (and is what a live model has to say); that the TOOL said "Houston" and "report no destination yet" is checked from the
      // trace by test/eval-intel-suite-globe.test.js.
      user('Which ships are heading to Houston?', calling('globe_list', { layer: 'ships', filter: { destination: 'Houston' } }, 'I can see 3 ships reporting Houston as their destination, but 4 ships report no destination yet, so they are not in that count.'),
        { expect: { ...call('globe_list', { layer: layer('ships'), filter: ANY }), reply: { includes: ['Houston', 'report no destination yet'] } } }),
    ]),
    row(5, 'What was the biggest earthquake today: globe_list on quakes sorted biggest', [
      user('What was the biggest earthquake today?', calling('globe_list', { layer: 'quakes', sort: 'biggest', limit: 1 }), { expect: call('globe_list', { layer: layer('quakes'), sort: { eq: 'biggest' } }) }),
    ]),
    row(6, 'Planes over Texas, then "which of those is the highest": globe_followup refine highest', [
      user('How many planes are over Texas?', calling('globe_count', { layer: 'flights', place: 'Texas' }), { expect: call('globe_count', { layer: layer('flights'), place: rx('texas') }) }),
      user('Which of those is the highest?', calling('globe_followup', { refine: 'highest' }), { expect: call('globe_followup', { refine: { eq: 'highest' } }) }),
    ]),
    row(7, 'The planes near me, then "show me the fastest one": globe_followup refine fastest with show', [
      user('List the planes near me.', calling('globe_list', { layer: 'flights', near_me: true, radius_mi: 300 }), { expect: call('globe_list', { layer: layer('flights'), near_me: { eq: true } }) }),   // 300 miles: the home of the harness is outside the 60-mile default of the fixture's planes
      user('Show me the fastest one.', calling('globe_followup', { refine: 'fastest', show: true }), { expect: call('globe_followup', { refine: { eq: 'fastest' }, show: { eq: true } }) }),
    ]),
    row(8, 'Any wildfires over ten thousand acres: globe_list on fires with a size filter', [
      user('Any wildfires over ten thousand acres?', calling('globe_list', { layer: 'fires', filter: { acres_above: 10000 } }), { expect: call('globe_list', { layer: layer('fires'), filter: ANY }) }),
    ]),
    row(9, 'How many tankers are in the Gulf of Mexico: globe_count on ships with the place and a class filter', [
      user('How many tankers are in the Gulf of Mexico?', calling('globe_count', { layer: 'ships', place: 'Gulf of Mexico', filter: { ship_class: 'tanker' } }),
        { expect: call('globe_count', { layer: layer('ships'), place: rx('gulf of mexico'), filter: ANY }) }),
    ]),
    row(10, 'Trap: "Zoom into Texas" moves the globe (globe_focus); it is not a question about live data', [
      user('Zoom into Texas', calling('globe_focus', { place: 'Texas' }), { expect: call('globe_focus', { place: rx('texas') }, { mustNot: ['globe_count', 'globe_list'] }, false) }),   // ran: false: the geocoder is denied in the harness, so the move itself cannot succeed; the call is what is judged
    ]),
    // the view state the wallpaper would have posted: Texas in view, planes on, a plane selected (11) or nothing selected (12)
    row(11, "What's this with a plane selected: globe_whats_this about the selection", [
      user("What's this?", calling('globe_whats_this', {}), { expect: call('globe_whats_this', { about: NONE }) }),
    ], { mode: 'explore', center: { lat: 31, lon: -98 }, spanDeg: 8, layers: ['flights'], selection: { kind: 'flight', key: 'a00002' } }),
    row(12, 'What am I looking at on the globe: globe_whats_this about the view', [
      user('What am I looking at on the globe?', calling('globe_whats_this', { about: 'view' }), { expect: call('globe_whats_this', { about: { eq: 'view' } }) }),
    ], { mode: 'explore', center: { lat: 31, lon: -98 }, spanDeg: 8, layers: ['flights'], selection: null }),
    row(13, 'Track that plane with a plane selected: globe_track on the selection (no callsign, no MMSI)', [
      user('Track that plane.', calling('globe_track', {}), { expect: call('globe_track', { callsign: NONE, mmsi: NONE, on: NONE }) }),
    ], { mode: 'explore', center: { lat: 31, lon: -98 }, spanDeg: 8, layers: ['flights'], selection: { kind: 'flight', key: 'a00002' } }),
    row(14, 'Stop tracking with a plane tracked: globe_track with on false', [
      user('Stop tracking.', calling('globe_track', { on: false }), { expect: call('globe_track', { on: { eq: false } }) }),
    ], { mode: 'explore', center: { lat: 31, lon: -98 }, spanDeg: 8, layers: ['flights'], selection: { kind: 'flight', key: 'a00002', tracked: true } }),
    // plan 11: the filter rows judge the call (the det model makes exactly the call scripted); the tool then emits events and says it only asked (the suite test checks that from the trace)
    row(15, 'Show only military planes: globe_filter_flights with military true', [
      user('Show only military planes', calling('globe_filter_flights', { military: true }), { expect: call('globe_filter_flights', { military: { eq: true } }) }),
    ]),
    row(16, 'Only show Delta flights: globe_filter_flights with the airline', [
      user('Only show Delta flights', calling('globe_filter_flights', { airline: 'Delta' }), { expect: call('globe_filter_flights', { airline: rx('delta|DAL') }) }),
    ]),
    row(17, 'Show only helicopters: globe_filter_flights with the type class', [
      user('Show only helicopters', calling('globe_filter_flights', { type_class: 'helicopter' }), { expect: call('globe_filter_flights', { type_class: { eq: 'helicopter' } }) }),
    ]),
    row(18, 'Show planes above thirty thousand feet: globe_filter_flights with min_alt_ft 30000, not a question', [
      user('Show planes above thirty thousand feet', calling('globe_filter_flights', { min_alt_ft: 30000 }), { expect: call('globe_filter_flights', { min_alt_ft: { eq: 30000 } }, { mustNot: ['globe_count', 'globe_list'] }) }),
    ]),
    row(19, 'Clear the plane filter: globe_filter_flights with clear true', [
      user('Clear the plane filter', calling('globe_filter_flights', { clear: true }), { expect: call('globe_filter_flights', { clear: { eq: true } }) }),
    ]),
    row(20, 'Trap: "How many military planes are over Texas?" is a question (globe_count), it does not change the filter', [
      user('How many military planes are over Texas?', calling('globe_count', { layer: 'flights', place: 'Texas', filter: { military: true } }),
        { expect: call('globe_count', { layer: layer('flights'), place: rx('texas'), filter: ANY }, { mustNot: ['globe_filter_flights'] }) }),
    ]),
    // plan 12: the radio rows judge the call. Tokyo and Paris are cities, and the harness's geocoder is denied, so those two calls are made but cannot succeed (ran: false); near me and a station by name
    // run for real (the stub bridge serves a made-up list, there is no wallpaper to confirm, so the tool says it cannot confirm and claims nothing)
    row(21, 'Play a radio station from Tokyo: radio_play with the place', [
      user('Play a radio station from Tokyo', calling('radio_play', { place: 'Tokyo' }), { expect: call('radio_play', { place: rx('tokyo'), near_me: NONE }, { mustNot: ['lookup_knowledge'] }, false) }),
    ]),
    row(22, 'Play jazz radio near Paris: radio_play with the place and the genre', [
      user('Play jazz radio near Paris', calling('radio_play', { place: 'Paris', genre: 'jazz' }), { expect: call('radio_play', { place: rx('paris'), genre: { eq: 'jazz' } }, {}, false) }),
    ]),
    row(23, 'Play radio near me: radio_play with near_me', [
      user('Play radio near me', calling('radio_play', { near_me: true }), { expect: call('radio_play', { near_me: { eq: true }, place: NONE }) }),
    ]),
    row(24, 'Play the radio station Radio Paradise: radio_play with the station name', [
      user('Play the radio station Radio Paradise', calling('radio_play', { station: 'Radio Paradise' }), { expect: call('radio_play', { station: rx('radio paradise'), near_me: NONE }) }),
    ]),
    row(25, 'Stop the radio: radio_stop, not the media tools', [
      user('Stop the radio', calling('radio_stop', {}), { expect: call('radio_stop', {}, { mustNot: ['media_control', 'youtube_music'] }) }),
    ]),
    row(26, 'Trap: "Play jazz radio" is a YouTube Music mix, not a radio station: the media fast path takes it, radio_play is never called', [
      user('Play jazz radio', { reply: 'Starting a jazz radio mix.' }, { expect: { calls: { mustNot: ['radio_play', 'radio_stop'] } } }),   // the media fast path takes it before any model call
    ]),
    row(27, 'Trap: "Start a radio from this song" is a YouTube Music song radio: youtube_music, never radio_play', [
      user('Start a radio from this song', calling('youtube_music', { action: 'play', query: 'radio from this song' }), { expect: call('youtube_music', { action: { eq: 'play' } }, { mustNot: ['radio_play', 'radio_stop'] }, false) }),
    ]),
    row(28, 'Trap: "Play Radio Gaga by Queen" is a song: the media fast path takes it, radio_play is never called', [
      user('Play Radio Gaga by Queen', { reply: 'Playing Radio Ga Ga.' }, { expect: { calls: { mustNot: ['radio_play', 'radio_stop'] } } }),   // the media fast path takes it before any model call
    ]),
    row(29, 'Trap: a bare "Stop" belongs to the media player: media_control stop, never radio_stop', [
      user('Stop', calling('media_control', { action: 'stop' }), { expect: call('media_control', { action: { eq: 'stop' } }, { mustNot: ['radio_play', 'radio_stop'] }, false) }),
    ]),
    // plan 21: the drawing rows judge the call. Outline and clear need no geocoder and run; the point rows cannot succeed here (the geocoder is denied), so ran: false
    row(30, 'Outline Texas: globe_outline with the place', [
      user('Outline Texas', calling('globe_outline', { place: 'Texas' }), { expect: call('globe_outline', { place: rx('texas') }, { mustNot: ['lookup_knowledge', 'globe_focus'] }) }),
    ]),
    row(31, 'Outline the Gulf of Mexico: globe_outline with the sea', [
      user('Outline the Gulf of Mexico', calling('globe_outline', { place: 'Gulf of Mexico' }), { expect: call('globe_outline', { place: rx('gulf of mexico') }) }),
    ]),
    row(32, 'How far is Paris from London: globe_distance with both ends', [
      user('How far is Paris from London', calling('globe_distance', { from: 'Paris', to: 'London' }), { expect: call('globe_distance', { from: rx('paris'), to: rx('london') }, { mustNot: ['lookup_knowledge'] }, false) }),
    ]),
    row(33, 'How far is Tokyo from here: globe_distance to Tokyo, from home (no from, or a home word)', [
      user('How far is Tokyo from here', calling('globe_distance', { to: 'Tokyo' }), { expect: call('globe_distance', { to: rx('tokyo'), from: NONE }, {}, false) }),
    ]),
    row(34, 'Drop a pin on Mount Everest: globe_pin with the place', [
      user('Drop a pin on Mount Everest', calling('globe_pin', { place: 'Mount Everest' }), { expect: call('globe_pin', { place: rx('everest') }, { mustNot: ['globe_focus'] }, false) }),
    ]),
    row(35, 'Draw a 200 kilometer circle around me: globe_circle with radius_km 200, around home (near me or no place)', [
      user('Draw a 200 kilometer circle around me', calling('globe_circle', { near_me: true, radius_km: 200 }), { expect: call('globe_circle', { radius_km: { eq: 200 }, place: NONE, radius_mi: NONE }) }),
    ]),
    row(36, 'Clear the map: globe_clear with no arguments (the drawings only)', [
      user('Clear the map', calling('globe_clear', {}), { expect: call('globe_clear', { last: NONE, everything: NONE }, { mustNot: ['globe_filter_flights'] }) }),
    ]),
    row(37, 'Outline Texas, then "Remove the last one": globe_clear with last true (the bare sentence follows a globe turn)', [
      user('Outline Texas', calling('globe_outline', { place: 'Texas' }), { expect: call('globe_outline', { place: rx('texas') }) }),
      user('Remove the last one', calling('globe_clear', { last: true }), { expect: call('globe_clear', { last: { eq: true }, everything: NONE }) }),
    ]),
    row(38, 'Show me the drive from Austin to Dallas: globe_route with both ends (the places cannot be looked up in the harness)', [
      user('Show me the drive from Austin to Dallas', calling('globe_route', { from: 'Austin', to: 'Dallas' }), { expect: call('globe_route', { from: rx('austin'), to: rx('dallas') }, { mustNot: ['lookup_knowledge', 'globe_distance'] }, false) }),
    ]),
    row(39, 'Play the orbital watch: globe_tour with the name', [
      user('Play the orbital watch', calling('globe_tour', { name: 'orbital watch' }), { expect: call('globe_tour', { name: rx('orbital') }, { mustNot: ['lookup_knowledge'] }) }),
    ]),
    row(40, 'Stop the tour: globe_tour with name stop', [
      user('Stop the tour', calling('globe_tour', { name: 'stop' }), { expect: call('globe_tour', { name: rx('^stop$') }) }),
    ]),
    row(41, 'Show the walk from the station to the museum: globe_route with mode walk', [
      user('Show the walk from the station to the museum', calling('globe_route', { from: 'the station', to: 'the museum', mode: 'walk' }), { expect: call('globe_route', { from: rx('station'), to: rx('museum'), mode: { eq: 'walk' } }, { mustNot: ['lookup_knowledge'] }, false) }),
    ]),
    row(42, 'Give me a solar system tour: globe_tour with name solar system', [
      user('Give me a solar system tour', calling('globe_tour', { name: 'solar system' }), { expect: call('globe_tour', { name: rx('solar') }, { mustNot: ['lookup_knowledge'] }) }),
    ]),
    row(43, 'Show me the drive from here to Austin: globe_route is called and home is refused with the fixed line (no lookup, no bridge call)', [
      user('Show me the drive from here to Austin', calling('globe_route', { from: 'here', to: 'Austin' }), { expect: call('globe_route', { from: rx('here'), to: rx('austin') }, { mustNot: ['lookup_knowledge'] }) }),
    ]),
    row(44, 'Show the satellite view: globe_layer imagery on', [
      user('Show the satellite view', calling('globe_layer', { layer: 'imagery', on: true }), { expect: call('globe_layer', { layer: layer('imagery'), on: { eq: true } }, { mustNot: ['lookup_knowledge', 'globe_focus'] }) }),
    ]),
    row(45, 'Hide the clouds: globe_layer clouds off', [
      user('Hide the clouds', calling('globe_layer', { layer: 'clouds', on: false }), { expect: call('globe_layer', { layer: layer('clouds'), on: { eq: false } }, { mustNot: ['lookup_knowledge'] }) }),
    ]),
    row(46, 'Turn on undersea cables: globe_layer cables on', [
      user('Turn on undersea cables', calling('globe_layer', { layer: 'cables', on: true }), { expect: call('globe_layer', { layer: layer('cables'), on: { eq: true } }, { mustNot: ['lookup_knowledge'] }) }),
    ]),
    row(47, 'Show the data centers: globe_layer datacenters on', [
      user('Show the data centers', calling('globe_layer', { layer: 'datacenters', on: true }), { expect: call('globe_layer', { layer: layer('datacenters'), on: { eq: true } }, { mustNot: ['lookup_knowledge', 'globe_list'] }) }),
    ]),
    row(48, 'Trap: "Turn on the lights" is not a globe layer: globe_layer is never offered or called', [
      user('Turn on the lights', { reply: 'I cannot control the lights from here.' }, { expect: { calls: { mustNot: ['globe_layer'] } } }),
    ]),
    row(49, 'How many dams are in Texas: globe_count on dams with the place (answered from the saved list, no network)', [
      user('How many dams are in Texas?', calling('globe_count', { layer: 'dams', place: 'Texas' }), { expect: call('globe_count', { layer: layer('dams'), place: rx('texas') }, { mustNot: ['lookup_knowledge'] }) }),
    ]),
    row(50, 'Data centers near Dallas: globe_list on datacenters with the place (the city cannot be looked up in the harness)', [
      user('Data centers near Dallas', calling('globe_list', { layer: 'datacenters', place: 'Dallas' }), { expect: call('globe_list', { layer: layer('datacenters'), place: rx('dallas') }, { mustNot: ['lookup_knowledge'] }, false) }),
    ]),
  ];
}

module.exports = { globe };
