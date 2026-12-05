// The wallpaper's music player (jarvis-desktop, wallpaper/js/ui-music.js) through the bridge, after jarvis-desktop's
// docs/jarvis-core-media-routes.md:
//   - YouTube Music's own player state, read from the extension (ytm.status()) about once a second while a wallpaper is
//     listening, goes out as 'media' bus events { state, pos, dur, track }: numbers and an enum only (the bridge allowlists them);
//     track is a number that changes with the song, never its id
//   - words(): the playing song's title, artist and album for GET /ai/media (the wallpaper asks once per new track)
//   - command(body): POST /ai/media. Play, pause, next, previous and seek go to Windows' media session of the YouTube Music tab
//     (any player when YouTube Music has nothing); like, repeat, shuffle and save go to the extension
//   - queue(): what plays next; playlists(): the playlists the song can be saved to
// A YouTube Music tab that was paused more than PAUSED_CLAIM_MS ago (or never played since JARVIS started) is not claimed, so the
// wallpaper shows whatever else Windows is playing.
const PAUSED_CLAIM_MS = 10 * 60_000;
const HEARTBEAT_MS = 2000;          // the wallpaper trusts the core's state for 4 s
const QUEUE_MAX = 10;
const PLAYLISTS_MAX = 200;
const ACTIONS = new Set(['toggle', 'play', 'pause', 'next', 'prev', 'seek', 'shuffle', 'repeat', 'volume', 'like', 'save']);
const TRANSPORT = new Set(['toggle', 'play', 'pause', 'next', 'prev', 'seek']);
const REPEAT_FROM_MODE = { off: 'none', all: 'list', one: 'track' };
const REPEAT_NEXT = { NONE: 'list', ALL: 'track', ONE: 'none' };
const SAVE_STATUS = new Set(['ok', 'duplicate', 'full', 'readonly', 'nothing', 'notFound', 'failed']);
const PLAYLIST_ID = /^[A-Za-z0-9_-]{1,64}$/;

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const fin = v => typeof v === 'number' && Number.isFinite(v);
const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : '');
const same = (a, b) => str(a).trim().toLowerCase() === str(b).trim().toLowerCase();
// "3:34" / "1:04:03" → seconds (0 when it is not a length)
function mmss(s) {
  if (!/^\d{1,2}(:\d{2}){1,2}$/.test(String(s || '').trim())) return 0;
  return String(s).trim().split(':').reduce((a, x) => a * 60 + Number(x), 0);
}

// the request body → a checked command, or { error } (the bridge answers 400)
function parseCommand(b) {
  if (!b || typeof b !== 'object' || typeof b.action !== 'string' || !ACTIONS.has(b.action)) return { error: 'action' };
  const a = b.action;
  if (a === 'seek') return fin(b.to) ? { action: a, to: Math.max(0, b.to) } : { error: 'to' };
  if (a === 'shuffle') { if (b.on !== undefined && typeof b.on !== 'boolean') return { error: 'on' }; return b.on === undefined ? { action: a } : { action: a, on: b.on }; }
  if (a === 'repeat') { if (b.mode === undefined) return { action: a }; return REPEAT_FROM_MODE[b.mode] ? { action: a, mode: b.mode } : { error: 'mode' }; }
  if (a === 'volume') return fin(b.to) ? { action: a, to: clamp(b.to, 0, 100) } : fin(b.by) ? { action: a, by: clamp(b.by, -20, 20) } : { error: 'volume' };
  if (a === 'save') {
    if (typeof b.playlist !== 'string' || !PLAYLIST_ID.test(b.playlist)) return { error: 'playlist' };
    const e = b.expect && typeof b.expect === 'object' ? { title: str(b.expect.title), artist: str(b.expect.artist) } : null;
    return e ? { action: a, playlist: b.playlist, expect: e } : { action: a, playlist: b.playlist };
  }
  return { action: a };
}

function createWallpaperMedia({ bus, ytm, media = null, ytPlaylists = null, now = Date.now, log = () => {} }) {
  let snap = null;            // the last read: { playing, queue } while YouTube Music claims the card, else null
  let sent = null;            // the last event sent: { state, track, at }
  let lastPlayingAt = -Infinity, trackNo = 0, trackVid = null;
  let timer = null, running = false, polling = false;

  const stateOf = p => (p.state === 1 ? 'playing' : p.state === 3 ? 'buffering' : 'paused');
  function emit(state, p) {
    const t = now();
    if (state === 'stopped') { if (sent && sent.state !== 'stopped') { sent = { state, track: trackNo, at: t }; bus.emit('media', { state: 'stopped', track: trackNo }); } return; }
    if (sent && sent.state === state && sent.track === trackNo && t - sent.at < HEARTBEAT_MS) return;
    sent = { state, track: trackNo, at: t };
    bus.emit('media', { state, pos: fin(p.time) ? p.time : 0, dur: fin(p.duration) ? p.duration : 0, track: trackNo });
  }
  async function poll() {
    if (polling) return; polling = true;
    try {
      let s = null;
      if (ytm?.connected) { try { s = await ytm.status(); } catch (err) { s = null; } }
      const p = s?.playing;
      if (!p || !p.videoId) { snap = null; emit('stopped'); return; }
      if (p.videoId !== trackVid) { trackVid = p.videoId; trackNo++; }
      if (p.state === 1 || p.state === 3) lastPlayingAt = now();
      if (now() - lastPlayingAt > PAUSED_CLAIM_MS) { snap = null; emit('stopped'); return; }
      snap = { playing: p, queue: s.queue || null };
      emit(stateOf(p), p);
    } finally { polling = false; }
  }

  function words() {
    const p = snap?.playing;
    return p ? { title: str(p.title), artist: str(p.artist), album: str(p.album) } : null;
  }

  const ok = () => ({ code: 204 });
  const conflict = error => ({ code: 409, body: { error } });
  async function command(raw) {
    const c = parseCommand(raw);
    if (c.error) return { code: 400, body: { error: c.error } };
    if (c.action === 'save') return { code: 200, body: await save(c) };
    if (c.action === 'volume') return conflict('unsupported');   // the player's own volume is not reachable; the wallpaper uses Windows' volume
    if (TRANSPORT.has(c.action)) {
      if (!media?.act) return { code: 503, body: { error: 'media' } };
      const cmd = { action: c.action };
      if (c.action === 'seek') cmd.to = snap?.playing?.duration > 0 ? Math.min(c.to, snap.playing.duration) : c.to;
      if (snap) cmd.app = 'youtube';
      let r;
      try { r = await media.act(cmd); } catch (err) { log('wallpaper media:', err.message); return { code: 502, body: { error: 'failed' } }; }
      return r?.ok ? ok() : r?.none ? conflict('nothing') : r?.unsupported ? conflict('unsupported') : r?.clarify ? conflict('which') : { code: 502, body: { error: 'failed' } };
    }
    if (!ytm?.connected || !snap) return conflict('no-ytm');
    try {
      if (c.action === 'like') await ytm.like(snap.playing.like === 'LIKE' ? 'INDIFFERENT' : 'LIKE');
      else if (c.action === 'repeat') await ytm.repeat(c.mode ? REPEAT_FROM_MODE[c.mode] : REPEAT_NEXT[snap.queue?.repeat] || 'list');
      else if (c.action === 'shuffle') { const r = await ytm.shuffle(); if (!r?.ok) return conflict('empty'); }
    } catch (err) { log('wallpaper media:', err.message); return { code: 502, body: { error: 'failed' } }; }
    return ok();
  }

  async function save(c) {
    if (!ytPlaylists?.addCurrent || !ytm?.connected) return { status: 'nothing' };
    let p;
    try { p = (await ytm.status())?.playing; } catch { p = null; }
    if (!p?.videoId) return { status: 'nothing' };
    if (c.expect && ((c.expect.title && !same(c.expect.title, p.title)) || (c.expect.artist && p.artist && !same(c.expect.artist, p.artist)))) return { status: 'changed' };
    let r;
    try { r = await ytPlaylists.addCurrent(c.playlist); } catch (err) { log('wallpaper media: save:', err.message); return { status: 'failed' }; }
    const status = SAVE_STATUS.has(r?.status) ? r.status : 'failed';
    return r?.playlist ? { status, playlist: { id: str(r.playlist.id, 64), title: str(r.playlist.title, 200) } } : { status };
  }

  async function queue() {
    if (!ytm?.connected) return { items: [] };
    let q;
    try { q = (await ytm.status())?.queue; } catch { q = null; }
    if (!q || !Array.isArray(q.items)) return { items: [] };
    const after = [...q.items.slice((q.index || 0) + 1), ...(Array.isArray(q.automix) ? q.automix : [])].slice(0, QUEUE_MAX);
    return { items: after.map(x => ({ title: str(x?.title, 200), artist: str(x?.artist, 200), dur: mmss(x?.duration) })).filter(x => x.title) };
  }

  async function playlists() {
    if (!ytm?.connected) return conflict('no-ytm');
    if (!ytPlaylists?.library) return { code: 503, body: { error: 'failed' } };
    try {
      const { playlists: list } = await ytPlaylists.library();
      const items = (list || []).filter(p => p && p.editable && p.kind === 'user' && PLAYLIST_ID.test(String(p.id)))
        .slice(0, PLAYLISTS_MAX).map(p => ({ id: p.id, title: str(p.title, 200), count: fin(p.trackCount) ? p.trackCount : null }));
      return { code: 200, body: { items } };
    } catch (err) { log('wallpaper media: playlists:', err.message); return { code: 503, body: { error: 'failed' } }; }
  }

  // poll about once a second while the song plays, every 2 s otherwise, and not at all while no wallpaper is listening
  function start({ active = () => true, everyMs = 1000 } = {}) {
    if (running) return; running = true;
    const loop = async () => {
      if (!running) return;
      if (active()) await poll().catch(err => log('wallpaper media:', err.message));
      else if (snap) { snap = null; sent = null; }
      if (!running) return;
      timer = setTimeout(loop, sent?.state === 'playing' || sent?.state === 'buffering' ? everyMs : everyMs * 2);
      timer.unref?.();
    };
    loop();
  }
  function stop() { running = false; clearTimeout(timer); }

  return { poll, words, command, queue, playlists, start, stop };
}

module.exports = { createWallpaperMedia, parseCommand, mmss, PAUSED_CLAIM_MS };
