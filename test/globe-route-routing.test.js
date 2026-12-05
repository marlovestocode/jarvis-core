// Plan 23 Task 5: voice routing of globe_route and globe_tour: GLOBE_ROUTE and GLOBE_TOUR (weight 3 each), with the traps.
const test = require('node:test');
const assert = require('node:assert/strict');
const { route, GLOBE_ROUTE, GLOBE_TOUR, GLOBE_DISTANCE } = require('../src/core/brain/router');
const { loadGroups, buildCatalog, selectGroups } = require('../src/core/skills');
const { toolDeps } = require('./helpers/tool-deps');

const cat = buildCatalog(loadGroups(toolDeps()));
const globeGroup = cat.groups.find(g => g.id === 'globe');

const ROUTE = ['show me the drive from Austin to Dallas', 'Show me the drive from Austin to Dallas.', 'directions from Waco to Fort Worth', 'how do I get from Rome to Florence', 'walk from the station to the museum',
  'show the walk from the station to the museum', 'bike route from Boulder to Denver', 'drive from here to Austin', 'give me walking directions from Paris to Versailles', 'draw the route from Austin to Dallas',
  'can you show me the drive from Austin to Dallas please', 'show me the drive from Austin to Dallas and fly it', 'jarvis directions from Waco to Fort Worth'];
const NOT_ROUTE = ['plan a drive to Dallas', 'how long to work', 'how far is Paris from London', 'show me the drive', 'show me the route', 'directions', 'walk the dog', 'drive safe', 'take a walk from the office',
  'how do I get a refund', 'how do I get to work', 'what is the best route', 'drive to Dallas'];
const TOUR = ['play the orbital watch', 'Play the orbital watch.', 'night lights tour', 'give me a storm tour', 'home sweep', 'solar system tour', 'fly the route', 'take me along it', 'stop the tour', 'start the home sweep',
  'take me on the solar system tour', 'play the storm tour', 'stop the orbital watch', 'end the tour', 'jarvis play the orbital watch', 'give me a tour of the solar system', 'fly along the route'];
const NOT_TOUR = ['tour of the house', 'tour dates', 'tour de France standings', 'night lights', 'stop', 'stop the music', 'stop the timer', 'give me a tour of the house', 'when is the Taylor Swift tour', 'the storm tour dates',
  'play night lights', 'home sweep home', 'fly the plane', 'take me home'];

test('every route and tour sentence matches its regex, is a tool turn and loads the globe group', () => {
  for (const [re, qs] of [[GLOBE_ROUTE, ROUTE], [GLOBE_TOUR, TOUR]]) for (const q of qs) {
    assert.ok(re.test(q), `${re === GLOBE_ROUTE ? 'ROUTE' : 'TOUR'}: ${q}`);
    for (const selection of [false, true]) {
      assert.equal(route(q, { selection }).tools, true, `route (${selection}): ${q}`);
      assert.ok(selectGroups(q, { selection }, cat).includes('globe'), `group (${selection}): ${q}`);
    }
  }
});

test('the traps match neither regex', () => {
  for (const q of NOT_ROUTE) assert.ok(!GLOBE_ROUTE.test(q), `route: ${q}`);
  for (const q of NOT_TOUR) assert.ok(!GLOBE_TOUR.test(q), `tour: ${q}`);
});

test('the two regexes and GLOBE_DISTANCE are disjoint on each other\'s sentences', () => {
  for (const q of ROUTE) { assert.ok(!GLOBE_TOUR.test(q), q); assert.ok(!GLOBE_DISTANCE.test(q), q); }
  for (const q of TOUR) { assert.ok(!GLOBE_ROUTE.test(q), q); assert.ok(!GLOBE_DISTANCE.test(q), q); }
  assert.ok(!GLOBE_ROUTE.test('how far is Paris from London') && GLOBE_DISTANCE.test('how far is Paris from London'));
});

test('the group carries both triggers (tour at 5: "play" scores the media group 3) and names examples for them', () => {
  for (const re of [GLOBE_ROUTE, GLOBE_TOUR]) assert.ok(globeGroup.triggers.some(t => t.re === re && t.w === (re === GLOBE_TOUR ? 5 : 3) && t.when === undefined));
  for (const e of ['show me the drive from Austin to Dallas', 'play the orbital watch']) assert.ok(globeGroup.examples.includes(e), e);
});

test('the media fast path leaves the tour sentences alone ("play the orbital watch" is not a song search)', () => {
  const { parse } = require('../src/core/media/intent');
  for (const q of TOUR) assert.equal(parse(q), null, q);
  assert.equal(parse('play jazz').kind, 'find');
});
