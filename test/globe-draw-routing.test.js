// Plan 21 Task 3: voice routing of the drawing tools (map-drawing spec "Voice routing"): GLOBE_OUTLINE, GLOBE_DISTANCE, GLOBE_PIN, GLOBE_CIRCLE, GLOBE_CLEAR_MAP (weight 3 each) and the weak GLOBE_UNDO.
const test = require('node:test');
const assert = require('node:assert/strict');
const { route, GLOBE_Q, GLOBE_FOLLOW, GLOBE_THIS, GLOBE_VIEW, GLOBE_TRACK, GLOBE_FILTER, GLOBE_OUTLINE, GLOBE_DISTANCE, GLOBE_PIN, GLOBE_CIRCLE, GLOBE_CLEAR_MAP, GLOBE_UNDO, RADIO_Q } = require('../src/core/brain/router');
const { loadGroups, buildCatalog, selectGroups } = require('../src/core/skills');
const { toolDeps } = require('./helpers/tool-deps');

const cat = buildCatalog(loadGroups(toolDeps()));
const globeGroup = cat.groups.find(g => g.id === 'globe');

const OUTLINE = ['outline Texas', 'Outline Japan on the map', 'outline Japan on the globe', 'trace the border of France', 'trace the borders of Germany', 'highlight the Gulf of Mexico', 'Outline the Gulf of Mexico', 'outline the United States', 'outline California',
  'outline Georgia, USA', 'can you outline Texas please', 'hey jarvis outline Brazil', 'jarvis, highlight Texas on the map', 'draw an outline of Italy', 'show me the border of Spain', 'outline Texas for me', 'outline Texas.'];
const NOT_OUTLINE = ['outline an essay about Texas', 'outline the plan', 'outline the talk', 'outline the presentation', 'outline my paper', 'outline the story', 'outline the document', 'outline the report', 'outline the article',
  'outline the book', 'outline the speech', 'outline the project', 'outline the lecture', 'outline the slides', 'outline the chapter', 'outline the proposal', 'outline the steps', 'outline the history of Rome', 'highlight the text',
  'highlight this paragraph', 'highlight it', 'outline it', 'outline', 'highlight', 'what is an outline', 'write an outline about Texas', 'outline a plan for Japan'];

const DISTANCE = ['how far is Paris from London', 'How far is Paris from London?', 'how far is Tokyo from here', 'how far is Tokyo from home', 'how far is Tokyo from me', 'how far is it from Paris to London', 'distance between Rome and Berlin',
  'what is the distance between Rome and Berlin', "what's the distance from Denver to Chicago", 'how far apart are Rome and Berlin', 'how far apart are Cairo and Nairobi', 'how far are Rome and Berlin from each other', 'how far is New York from Los Angeles',
  'how far is Mount Everest from Kathmandu', 'how far is Paris from my house', 'jarvis how far is Tokyo from here', 'how far is Paris from London in miles', 'how far away is Tokyo from here'];
const NOT_DISTANCE = ['how far is the moon', 'how far is Mars', 'how far is the sun', 'how far is Mars from Earth', 'how far is the moon from here', 'how far is Alpha Centauri', 'how far is it to the airport', 'how far is the nearest gas station from here',
  'how far is Paris from London by car', 'how far is Denver from Chicago driving', 'how long does it take to get from Paris to London', 'how far is it', 'how far can a cheetah run', 'how far is a marathon', 'how far is my house from the school',
  'how far is the light year', 'distance learning', 'how far along is my download'];

const PIN = ['drop a pin on Mount Everest', 'Drop a pin on Mount Everest.', 'put a pin in Paris', 'pin Tokyo on the map', 'drop a pin in Denver', 'place a pin on Sydney', 'drop a pin on home', 'drop a pin here', 'pin Paris on the globe',
  'can you drop a pin on Kathmandu please', 'drop a map pin on London', 'put a pin on the map at Cairo'];
const NOT_PIN = ['pin this tab', 'pin the window', 'pin it to the taskbar', 'pin Chrome to the taskbar', 'put a pin in that', 'put a pin in it', 'put a pin in the discussion', 'drop a pin in the meeting', 'pin this message', 'pin Tokyo', 'pin', 'pin the folder to the start menu',
  'drop a pin', 'put a pin in the idea'];

const CIRCLE = ['draw a 200 km circle around home', 'draw a 50 mile circle around Denver', 'a 50 mile circle around Denver', 'Draw a 200 kilometer circle around me', 'draw a 100 kilometre circle around Paris', 'draw a circle of 200 km around home',
  'draw a circle with a 50 mile radius around Denver', 'make a 25 mile circle around here', 'draw a two hundred kilometer circle around me', 'draw a 10 km radius circle around Tokyo', 'draw me a 300 mi circle around Chicago', 'put a 20 mile circle on home'];
const NOT_CIRCLE = ['draw a circle in my notes', 'draw a circle', 'draw a big circle around Denver', 'a circle around the text', 'draw a 50 mile circle', 'what is the radius of a circle', 'circle the number on the screen', 'draw a circle around this',
  'draw a circle in paint', 'how big is a 50 mile circle'];

const CLEAR = ['clear the map', 'Clear the map.', 'clear the drawings', 'remove the pins', 'remove the last mark', 'undo the outline', 'clear everything on the globe', 'clear the globe', 'reset the globe', 'clear all the drawings', 'remove the last pin',
  'remove the last drawing', 'erase the drawings', 'wipe the map', 'delete the pins from the map', 'undo the last circle', 'please clear the map', 'jarvis clear the map', 'clear everything on the map', 'remove the outlines', 'remove the circle'];
const NOT_CLEAR = ['clear the filter', 'clear the plane filter', 'clear the timer', 'clear my history', 'clear the cache', 'clear the table', 'clear my calendar', 'clear the screen', 'remove the pin from the taskbar', 'clear my notes', 'clear the queue',
  'clear the browser history', 'remove the last song', 'remove the last item from my list', 'undo the last email', 'clear it', 'clear', 'reset my password', 'clear the clipboard', 'delete the pins from my board'];

const UNDO = ['remove the last one', 'Remove the last one', 'undo that', 'undo', 'undo it', 'remove that one', 'delete the last one', 'get rid of the latest one'];

test('every drawing sentence of the spec and the eval rows matches its regex, is a tool turn, and loads the globe group', () => {
  const rows = [[GLOBE_OUTLINE, OUTLINE], [GLOBE_DISTANCE, DISTANCE], [GLOBE_PIN, PIN], [GLOBE_CIRCLE, CIRCLE], [GLOBE_CLEAR_MAP, CLEAR]];
  for (const [re, qs] of rows) {
    for (const q of qs) {
      assert.ok(re.test(q), `${re === GLOBE_OUTLINE ? 'OUTLINE' : re === GLOBE_DISTANCE ? 'DISTANCE' : re === GLOBE_PIN ? 'PIN' : re === GLOBE_CIRCLE ? 'CIRCLE' : 'CLEAR'}: ${q}`);
      for (const selection of [false, true]) {
        assert.equal(route(q, { selection }).tools, true, `route (${selection}): ${q}`);
        assert.ok(selectGroups(q, { selection }, cat).includes('globe'), `group (${selection}): ${q} -> ${selectGroups(q, { selection }, cat)}`);
      }
    }
  }
});

test('the must-not-match sentences match no drawing regex and do not load the globe group on the drawing regexes\' account', () => {
  const groups = [[GLOBE_OUTLINE, NOT_OUTLINE], [GLOBE_DISTANCE, NOT_DISTANCE], [GLOBE_PIN, NOT_PIN], [GLOBE_CIRCLE, NOT_CIRCLE], [GLOBE_CLEAR_MAP, NOT_CLEAR]];
  for (const [re, qs] of groups) {
    for (const q of qs) {
      assert.ok(!re.test(q), `${q}`);
      if (GLOBE_Q.test(q) || GLOBE_THIS.test(q) || GLOBE_VIEW.test(q) || GLOBE_TRACK.test(q) || GLOBE_FILTER.test(q) || RADIO_Q.test(q)) continue;   // an older regex's own
      if ([GLOBE_OUTLINE, GLOBE_DISTANCE, GLOBE_PIN, GLOBE_CIRCLE, GLOBE_CLEAR_MAP].some(r => r.test(q))) assert.fail(`another drawing regex took: ${q}`);
      for (const selection of [false, true]) assert.ok(!selectGroups(q, { selection }, cat).includes('globe'), `group (${selection}): ${q}`);
    }
  }
});

test('the five drawing regexes are disjoint from each other and from the older globe regexes on their own sentences', () => {
  const all = [GLOBE_OUTLINE, GLOBE_DISTANCE, GLOBE_PIN, GLOBE_CIRCLE, GLOBE_CLEAR_MAP];
  for (const [i, qs] of [OUTLINE, DISTANCE, PIN, CIRCLE, CLEAR].entries()) {
    for (const q of qs) {
      all.forEach((re, j) => { if (j !== i) assert.ok(!re.test(q), `regex ${j} took the sentence of ${i}: ${q}`); });
      assert.ok(!GLOBE_FILTER.test(q), `GLOBE_FILTER: ${q}`);
      assert.ok(!GLOBE_TRACK.test(q), `GLOBE_TRACK: ${q}`);
      assert.ok(!GLOBE_FOLLOW.test(q), `GLOBE_FOLLOW: ${q}`);
      assert.ok(!GLOBE_THIS.test(q) && !GLOBE_VIEW.test(q), `THIS/VIEW: ${q}`);
      assert.ok(!RADIO_Q.test(q), `RADIO_Q: ${q}`);
    }
  }
  assert.ok(!GLOBE_CLEAR_MAP.test('clear the filter') && GLOBE_FILTER.test('clear the filter'), 'that is GLOBE_FILTER');
});

test('the group carries the five triggers at weight 3 and the weak undo at weight 1, and its examples name the new sentences', () => {
  for (const re of [GLOBE_OUTLINE, GLOBE_DISTANCE, GLOBE_PIN, GLOBE_CIRCLE, GLOBE_CLEAR_MAP]) assert.ok(globeGroup.triggers.some(t => t.re === re && t.w === 3 && t.when === undefined));
  assert.ok(globeGroup.triggers.some(t => t.re === GLOBE_UNDO && t.w === 1));
  for (const e of ['outline Texas', 'how far is Paris from London', 'drop a pin on Mount Everest', 'clear the map']) assert.ok(globeGroup.examples.includes(e), e);
});

test('a bare "remove the last one" or "undo that" loads the globe group only right after a globe turn', () => {
  for (const q of UNDO) {
    assert.ok(GLOBE_UNDO.test(q), q);
    assert.ok(!selectGroups(q, {}, cat).includes('globe'), `alone: ${q}`);
    assert.ok(selectGroups(q, { lastGroups: ['globe'] }, cat).includes('globe'), `after a globe turn: ${q}`);
  }
  for (const q of ['remove the last one from the queue please', 'what is the last one', 'undo the changes in my file']) assert.ok(!GLOBE_UNDO.test(q), q);
  assert.ok(!GLOBE_UNDO.test('remove the last mark') || GLOBE_CLEAR_MAP.test('remove the last mark'));
});

test('"outline an essay about Texas" and "how far is the moon" do not load the globe group (the two spec negatives)', () => {
  for (const q of ['outline an essay about Texas', 'how far is the moon']) {
    for (const selection of [false, true]) assert.ok(!selectGroups(q, { selection }, cat).includes('globe'), `${q} (${selection})`);
  }
});

test('the older globe sentences still route as they did', () => {
  for (const q of ['how many planes are over Texas', 'show only military planes', 'track that plane', 'what am I looking at on the globe', 'zoom into Texas', "when's the next launch"]) {
    assert.ok(selectGroups(q, { selection: true }, cat).includes('globe') || /zoom|launch/.test(q), q);
  }
  assert.ok(!GLOBE_OUTLINE.test('zoom into Texas') && !GLOBE_CLEAR_MAP.test('show only military planes'));
});
