const test = require('node:test');
const assert = require('node:assert/strict');
const { createBus } = require('../src/core/bus');
const { createWallpaperMedia, parseCommand, mmss } = require('../src/core/media/wallpaper');

// a fake YouTube Music: status() answers what `st` holds; every call is recorded
function fakeYtm(st = {}) {
  const calls = [];
  const y = {
    connected: true, st, calls,
    async status() { calls.push(['status']); if (y.fail) throw new Error('boom'); return y.st; },
    async shuffle() { calls.push(['shuffle']); return { ok: true }; },
    async repeat(mode) { calls.push(['repeat', mode]); return { ok: true, value: mode }; },
    async like(value) { calls.push(['like', value]); return { ok: true, value }; },
  };
  return y;
}
const song = (o = {}) => ({ playing: { videoId: 'v1', title: 'Low Orbit', artist: 'The Satellites', album: 'Night', state: 1, time: 12.4, duration: 214, like: 'INDIFFERENT', ...o },
  queue: { index: 0, repeat: 'NONE', items: [{ title: 'Low Orbit', artist: 'The Satellites', duration: '3:34' }, { title: 'Static Bloom', artist: 'Mira Vale', duration: '3:07' }, { title: 'Glass Engine', artist: 'Arc Reactor', duration: '1:04:03' }], automix: [{ title: 'Auto One', artist: 'X', duration: '2:00' }] } });

function rig({ ytm = fakeYtm(song()), media = null, ytPlaylists = null, now } = {}) {
  const bus = createBus(), events = [];
  bus.on('media', e => events.push(e));
  let t = 1000;
  const wm = createWallpaperMedia({ bus, ytm, media, ytPlaylists, now: now || (() => t) });
  return { bus, events, wm, ytm, tick: ms => { t += ms; } };
}

test('mmss reads YouTube Music lengths', () => {
  assert.deepEqual([mmss('3:34'), mmss('1:04:03'), mmss(''), mmss('x')], [214, 3843, 0, 0]);
});

test('a poll pushes the player state as a media event, words only through words()', async () => {
  const { wm, events } = rig();
  await wm.poll();
  assert.equal(events.length, 1);
  const e = events[0];
  assert.deepEqual([e.state, e.pos, e.dur, typeof e.track], ['playing', 12.4, 214, 'number']);
  assert.equal(e.title, undefined, 'no words on the event');
  assert.deepEqual(wm.words(), { title: 'Low Orbit', artist: 'The Satellites', album: 'Night' });
});

test('the track number changes with the song, and stays for the same song', async () => {
  const { wm, events, ytm, tick } = rig();
  await wm.poll(); tick(2500); await wm.poll();
  assert.equal(events[0].track, events[1].track, 'a heartbeat keeps the number');
  ytm.st = song({ videoId: 'v2', title: 'Static Bloom' }); tick(1000); await wm.poll();
  assert.notEqual(events[2].track, events[1].track);
});

test('unchanged state is not re-sent within the heartbeat', async () => {
  const { wm, events, tick } = rig();
  await wm.poll(); tick(500); await wm.poll();
  assert.equal(events.length, 1);
  tick(1600); await wm.poll();
  assert.equal(events.length, 2);
});

test('player states map to playing / buffering / paused', async () => {
  const { wm, events, ytm, tick } = rig();
  for (const [s, want] of [[1, 'playing'], [3, 'buffering'], [2, 'paused'], [0, 'paused']]) { ytm.st = song({ state: s }); tick(10); await wm.poll(); assert.equal(events.at(-1).state, want); }
});

test('a YouTube Music tab paused long ago (or never played) does not claim the card', async () => {
  const { wm, events, ytm, tick } = rig({ ytm: fakeYtm(song({ state: 2 })) });
  await wm.poll();
  assert.deepEqual(events.map(e => e.state), [], 'never played since JARVIS started: nothing claimed');
  ytm.st = song({ state: 1 }); await wm.poll();
  ytm.st = song({ state: 2 }); tick(60_000); await wm.poll();
  assert.equal(events.at(-1).state, 'paused');
  tick(11 * 60_000); await wm.poll();
  assert.equal(events.at(-1).state, 'stopped', 'paused for over 10 minutes: let other players show');
  assert.equal(wm.words(), null);
});

test('nothing in the tab, the extension gone, or a failing read → one stopped event', async () => {
  const { wm, events, ytm, tick } = rig();
  await wm.poll();
  ytm.st = { playing: null, queue: null }; tick(10); await wm.poll(); tick(5000); await wm.poll();
  assert.deepEqual(events.map(e => e.state), ['playing', 'stopped']);
  ytm.st = song(); tick(10); await wm.poll();
  ytm.connected = false; tick(10); await wm.poll();
  ytm.connected = true; ytm.st = song(); tick(10); await wm.poll();
  ytm.fail = true; tick(10); await wm.poll();
  assert.deepEqual(events.map(e => e.state), ['playing', 'stopped', 'playing', 'stopped', 'playing', 'stopped']);
});

test('parseCommand: the allow-list, the enums and the clamps', () => {
  for (const a of ['toggle', 'play', 'pause', 'next', 'prev', 'like']) assert.deepEqual(parseCommand({ action: a }), { action: a });
  assert.deepEqual(parseCommand({ action: 'seek', to: -4 }), { action: 'seek', to: 0 });
  assert.deepEqual(parseCommand({ action: 'shuffle' }), { action: 'shuffle' });
  assert.deepEqual(parseCommand({ action: 'repeat', mode: 'all' }), { action: 'repeat', mode: 'all' });
  assert.deepEqual(parseCommand({ action: 'volume', to: 140 }), { action: 'volume', to: 100 });
  assert.deepEqual(parseCommand({ action: 'volume', by: -50 }), { action: 'volume', by: -20 });
  assert.deepEqual(parseCommand({ action: 'save', playlist: 'PL_a-1', expect: { title: 'T', artist: 'A' } }), { action: 'save', playlist: 'PL_a-1', expect: { title: 'T', artist: 'A' } });
  for (const bad of [null, 'x', {}, { action: 'delete' }, { action: 'seek' }, { action: 'seek', to: 'x' }, { action: 'repeat', mode: 'twice' }, { action: 'shuffle', on: 'yes' },
    { action: 'volume' }, { action: 'save' }, { action: 'save', playlist: 'bad id!' }, { action: 'save', playlist: 'x'.repeat(65) }, { action: '__proto__' }]) assert.ok(parseCommand(bad).error, JSON.stringify(bad));
});

test('commands: transport goes to the YouTube Music session, toggles go to the extension', async () => {
  const acts = [];
  const media = { act: async c => { acts.push(c); return { ok: true }; } };
  const { wm, ytm } = rig({ media });
  await wm.poll();
  assert.deepEqual(await wm.command({ action: 'toggle' }), { code: 204 });
  assert.deepEqual(acts[0], { action: 'toggle', app: 'youtube' });
  assert.equal((await wm.command({ action: 'seek', to: 999 })).code, 204);
  assert.deepEqual(acts[1], { action: 'seek', to: 214, app: 'youtube' }, 'seek clamped to the song');
  await wm.command({ action: 'like' });
  assert.deepEqual(ytm.calls.at(-1), ['like', 'LIKE']);
  await wm.command({ action: 'repeat' });
  assert.deepEqual(ytm.calls.at(-1), ['repeat', 'list'], 'no mode: the next one (NONE → all)');
  await wm.command({ action: 'repeat', mode: 'one' });
  assert.deepEqual(ytm.calls.at(-1), ['repeat', 'track']);
  await wm.command({ action: 'shuffle' });
  assert.deepEqual(ytm.calls.at(-1), ['shuffle']);
});

test('commands: without YouTube Music, transport goes to whatever Windows plays; YouTube-only ones answer 409', async () => {
  const acts = [];
  const media = { act: async c => { acts.push(c); return c.action === 'next' ? { ok: false, none: true } : { ok: true }; } };
  const y = fakeYtm({ playing: null }); y.connected = false;
  const { wm } = rig({ ytm: y, media });
  await wm.poll();
  assert.deepEqual(await wm.command({ action: 'play' }), { code: 204 });
  assert.deepEqual(acts[0], { action: 'play' });
  assert.deepEqual(await wm.command({ action: 'next' }), { code: 409, body: { error: 'nothing' } });
  assert.deepEqual(await wm.command({ action: 'like' }), { code: 409, body: { error: 'no-ytm' } });
  assert.deepEqual(await wm.command({ action: 'volume', to: 40 }), { code: 409, body: { error: 'unsupported' } });
  assert.equal((await wm.command({ action: 'nope' })).code, 400);
});

test('queue: the songs after the current one (then automix), words and seconds only, at most 10', async () => {
  const { wm } = rig();
  const q = await wm.queue();
  assert.deepEqual(q.items, [{ title: 'Static Bloom', artist: 'Mira Vale', dur: 187 }, { title: 'Glass Engine', artist: 'Arc Reactor', dur: 3843 }, { title: 'Auto One', artist: 'X', dur: 120 }]);
  const y = fakeYtm({ playing: null, queue: null }); y.connected = false;
  assert.deepEqual(await rig({ ytm: y }).wm.queue(), { items: [] });
});

test('playlists: only the ones the user made and can edit, ids titles and counts', async () => {
  const ytPlaylists = { library: async () => ({ playlists: [{ id: 'LM', title: 'Liked Music', editable: true, kind: 'liked', trackCount: 900 }, { id: 'PL1', title: 'Late Night', editable: true, kind: 'user', trackCount: 84 },
    { id: 'PL2', title: 'Saved One', editable: false, kind: 'saved', trackCount: 10 }, { id: 'RD1', title: 'Mix', editable: false, kind: 'auto' }] }) };
  const { wm } = rig({ ytPlaylists });
  assert.deepEqual(await wm.playlists(), { code: 200, body: { items: [{ id: 'PL1', title: 'Late Night', count: 84 }] } });
  const y = fakeYtm(); y.connected = false;
  assert.deepEqual(await rig({ ytm: y, ytPlaylists }).wm.playlists(), { code: 409, body: { error: 'no-ytm' } });
  assert.equal((await rig({ ytPlaylists: { library: async () => { throw new Error('x'); } } }).wm.playlists()).code, 503);
});

test('save: checks the song is still the one the person saw, then adds it by playlist id', async () => {
  const added = [];
  const ytPlaylists = { addCurrent: async id => { added.push(id); return { status: 'ok', playlist: { id, title: 'Late Night', editable: true } }; } };
  const { wm, ytm } = rig({ ytPlaylists });
  assert.deepEqual(await wm.command({ action: 'save', playlist: 'PL1', expect: { title: 'Low Orbit', artist: 'The Satellites' } }), { code: 200, body: { status: 'ok', playlist: { id: 'PL1', title: 'Late Night' } } });
  assert.deepEqual(added, ['PL1']);
  ytm.st = song({ videoId: 'v9', title: 'Something Else' });
  assert.deepEqual((await wm.command({ action: 'save', playlist: 'PL1', expect: { title: 'Low Orbit' } })).body, { status: 'changed' });
  assert.deepEqual(added, ['PL1'], 'nothing saved');
  ytm.st = { playing: null };
  assert.deepEqual((await wm.command({ action: 'save', playlist: 'PL1' })).body, { status: 'nothing' });
});

test('save: addCurrent statuses pass through; odd ones and errors become failed', async () => {
  let next;
  const ytPlaylists = { addCurrent: async () => { if (next instanceof Error) throw next; return next; } };
  const { wm } = rig({ ytPlaylists });
  for (const [r, want] of [[{ status: 'duplicate', playlist: { id: 'P', title: 'T' } }, 'duplicate'], [{ status: 'readonly' }, 'readonly'], [{ status: 'ambiguous' }, 'failed'], [new Error('AUTH'), 'failed']]) {
    next = r; assert.equal((await wm.command({ action: 'save', playlist: 'P' })).body.status, want);
  }
});

test('start() polls only while a wallpaper listens, and stop() ends it', async () => {
  const { wm, ytm } = rig();
  let listening = false;
  wm.start({ active: () => listening, everyMs: 5 });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(ytm.calls.filter(c => c[0] === 'status').length, 0);
  listening = true;
  await new Promise(r => setTimeout(r, 40));
  assert.ok(ytm.calls.filter(c => c[0] === 'status').length >= 2);
  wm.stop();
  const n = ytm.calls.length;
  await new Promise(r => setTimeout(r, 30));
  assert.equal(ytm.calls.length, n);
});
