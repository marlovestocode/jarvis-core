'use strict';
// The PC's music for the phone app (2026-12-08): what is playing, its controls and its synced lyrics, as data the phone builds its own
// player from (an Android media session on the lock screen and the Now Bar, the Music page). Nothing here plays audio: the music stays
// on the PC. YouTube Music (the JARVIS extension, media/ytmusic.js) is the source when its tab has a song; otherwise any Windows media
// session (media/service.js). Play, pause, skip, seek and the volume go through the media service, which checks the result against
// Windows' own state; like, repeat and shuffle go to the YouTube Music tab.
//   now()                 { ok, source, app, playing, track, position, at, volume, muted, like, repeat, next, can, sig }
//   wait(since, ms, signal)  the same, as soon as sig differs from since (a song change, play/pause, a seek, the volume), or after ms
//   control({ action, value })  then now(); { ok: false, error } when it could not be done
//   lyrics()              { ok, id, title, artist, lines: [{ t, text }], plain } for the song playing now (LRCLIB, cached on disk)

const ACTIONS = new Set(['play', 'pause', 'toggle', 'next', 'prev', 'seek', 'volume', 'mute', 'like', 'repeat', 'shuffle']);
const LIKE = new Set(['LIKE', 'DISLIKE', 'INDIFFERENT']);
const REPEAT = new Set(['none', 'list', 'track']);
const REPEAT_OF = { NONE: 'none', ALL: 'list', ONE: 'track' };
const ART_HOSTS = /^https:\/\/(?:i\.ytimg\.com|lh3\.googleusercontent\.com|yt3\.ggpht\.com)\//;
const POLL_MS = 1200;

const str = (v, n = 160) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const secs = v => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v) * 10) / 10 : null);

// "[01:02.34] words" lines → [{ t: ms, text }], sorted; a line with several stamps appears at each. Metadata tags ([ar:], [length:]) are skipped.
function parseLrc(lrc) {
  const out = [];
  for (const raw of String(lrc || '').split(/\r?\n/)) {
    const stamps = [];
    let rest = raw;
    for (;;) {
      const m = rest.match(/^\s*\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/);
      if (!m) break;
      const t = Math.round((Number(m[1]) * 60 + Number(m[2].replace(':', '.'))) * 1000);
      if (Number.isFinite(t)) stamps.push(t);
      rest = rest.slice(m[0].length);
    }
    const text = rest.trim();
    for (const t of stamps) out.push({ t, text });
  }
  return out.sort((a, b) => a.t - b.t).slice(0, 600);
}

// the song's art: the extension's own URL when it gave one on an allowed host, else YouTube's still for the video
function artOf(p) {
  if (typeof p?.art === 'string' && ART_HOSTS.test(p.art)) return p.art.slice(0, 400);
  return /^[\w-]{6,20}$/.test(String(p?.videoId || '')) ? `https://i.ytimg.com/vi/${p.videoId}/hqdefault.jpg` : null;
}

// what decides whether the phone needs a new copy: the song, playing or not, volume, like, repeat, up next, and last (after '@') the
// second the song started at by the PC's clock (paused: its position), so a seek or a pause shows while normal playback does not
function sigOf(st) {
  if (!st.track) return `none|${st.volume}|${st.muted}@0`;
  const mark = st.position === null ? 0 : st.playing ? Math.round(st.at / 1000 - st.position) : Math.round(st.position);
  return [st.source, st.track.id, st.playing ? 1 : 0, st.volume, st.muted, st.like, st.repeat, st.next.map(n => n.title).join('/')].join('|') + `@${mark}`;
}

// the same song and settings, and its start moved by under 3 s (the PC's position reads jitter a little)
function sameSig(a, b) {
  const i = a.lastIndexOf('@'), j = b.lastIndexOf('@');
  if (i < 0 || j < 0 || a.slice(0, i) !== b.slice(0, j)) return false;
  return Math.abs(Number(a.slice(i + 1)) - Number(b.slice(j + 1))) < 3;
}

function createPhoneMusic({ ytm = null, media = null, lyrics = null, log = () => {}, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  let lyricCache = null;   // { id, value } the last song's lyrics, so the page asking again costs nothing

  async function ytmStatus() {
    if (!ytm?.connected) return null;
    try { return await ytm.status(); } catch (err) { log(`phone music: YouTube Music status: ${err.message}`); return null; }
  }
  async function mediaState() {
    if (!media) return null;
    try { return await media.state(); } catch (err) { log(`phone music: media state: ${err.message}`); return null; }
  }

  async function now_() {
    const [s, m] = await Promise.all([ytmStatus(), mediaState()]);
    const at = now();
    const base = { ok: true, source: null, app: '', playing: false, track: null, position: null, at, volume: m?.system?.volume ?? null, muted: m?.system?.muted ?? null,
      like: null, repeat: null, next: [], can: { seek: false, like: false, repeat: false, shuffle: false } };
    const p = s?.playing;
    // YouTube Music's tab, when it has a song: playing (1) or buffering (3) count as playing
    if (p?.videoId && p.title) {
      const q = s.queue;
      const after = q ? [...(q.items || []).slice((q.index ?? 0) + 1), ...(q.automix || [])].slice(0, 5) : [];
      const st = {
        ...base, source: 'ytmusic', app: 'YouTube Music', playing: p.state === 1 || p.state === 3,
        track: { id: str(p.videoId, 20), title: str(p.title), artist: str(p.artist, 120), album: str(p.album), art: artOf(p), duration: secs(p.duration) },
        position: secs(p.time), like: LIKE.has(p.like) ? p.like : null, repeat: REPEAT_OF[q?.repeat] || null,
        next: after.map(x => ({ title: str(x.title), artist: str(x.artist, 120) })).filter(x => x.title),
        can: { seek: true, like: !!s.loggedIn, repeat: !!q, shuffle: !!q },
      };
      return { ...st, sig: sigOf(st) };
    }
    // any other player Windows knows about (Spotify, a browser tab, Media Player): play, pause, skip, seek where it allows
    const w = m?.sessions?.find(x => x.status === 'playing') || m?.sessions?.find(x => x.current) || null;
    if (w?.title) {
      const st = {
        ...base, source: 'pc', app: str(w.app, 40), playing: w.status === 'playing',
        track: { id: `${str(w.app, 40)}:${str(w.title, 80)}`, title: str(w.title), artist: str(w.artist, 120), album: str(w.album), art: null, duration: secs(w.duration) },
        position: secs(w.position), can: { seek: !!w.can?.seek, like: false, repeat: false, shuffle: false },
      };
      return { ...st, sig: sigOf(st) };
    }
    return { ...base, sig: sigOf(base) };
  }

  async function wait(since, ms = 25000, signal = null) {
    const t0 = now();
    for (;;) {
      const st = await now_();
      if (!sameSig(st.sig, String(since || '')) || now() - t0 >= ms || signal?.aborted) return st;
      await sleep(POLL_MS);
    }
  }

  // which session the media service should act on: the YouTube Music tab is a browser session ('youtube' picks the browser one)
  const appFor = st => (st.source === 'ytmusic' ? 'youtube' : st.app || undefined);

  async function control(cmd) {
    const action = String(cmd?.action || '');
    if (!ACTIONS.has(action)) return { ok: false, error: 'Unknown action.' };
    const st = await now_();
    const v = cmd.value;
    let r;
    try {
      switch (action) {
        case 'volume': {
          const set = Number(v);
          if (!Number.isFinite(set)) return { ok: false, error: 'Volume needs a number from 0 to 1.' };
          if (!media) return { ok: false, error: 'The PC volume is not available.' };
          r = await media.act({ action: 'volume', set: Math.max(0, Math.min(1, set)) });
          break;
        }
        case 'mute':
          if (!media) return { ok: false, error: 'The PC volume is not available.' };
          r = await media.act({ action: v === false ? 'unmute' : 'mute' });
          break;
        case 'like':
          if (st.source !== 'ytmusic' || !st.can.like) return { ok: false, error: 'Likes work on YouTube Music when you are signed in.' };
          if (!LIKE.has(v)) return { ok: false, error: 'Like, dislike or neither.' };
          r = await ytm.like(v);
          break;
        case 'repeat':
          if (st.source !== 'ytmusic') return { ok: false, error: 'Repeat works on YouTube Music.' };
          if (!REPEAT.has(v)) return { ok: false, error: 'Repeat is none, list or track.' };
          r = await ytm.repeat(v);
          break;
        case 'shuffle':
          if (st.source !== 'ytmusic') return { ok: false, error: 'Shuffle works on YouTube Music.' };
          r = await ytm.shuffle();
          break;
        case 'seek': {
          const to = Number(v);
          if (!st.track) return { ok: false, error: 'Nothing is playing on the PC.' };
          if (!st.can.seek || !Number.isFinite(to) || to < 0) return { ok: false, error: `${st.app || 'It'} doesn't allow seeking here.` };
          r = await media.act({ action: 'seek', to, app: appFor(st) });
          break;
        }
        default: {
          if (!st.track) return { ok: false, error: 'Nothing is playing on the PC.' };
          if (!media) return { ok: false, error: 'Media controls are not available on the PC.' };
          const want = action === 'toggle' ? (st.playing ? 'pause' : 'play') : action;
          r = await media.act({ action: want, app: appFor(st) });
          // Chrome can refuse a page's own play() (autoplay); Windows' play key always counts as a user action, and media.act sent it
          if (!r?.ok && want === 'play' && st.source === 'ytmusic' && ytm?.resumeBlocked) r = { ok: await ytm.resumeBlocked() };
        }
      }
    } catch (err) {
      log(`phone music: ${action} failed: ${String(err?.message || err).slice(0, 120)}`);
      return { ok: false, error: 'The PC could not do that right now.' };
    }
    const after = await now_();
    if (r && r.ok === false) return { ...after, ok: false, error: str(r.message, 160) || "It didn't change on the PC." };
    return after;
  }

  async function lyrics_() {
    if (!lyrics) return { ok: false, reason: 'off' };
    const st = await now_();
    if (!st.track) return { ok: false, reason: 'nothing-playing' };
    if (lyricCache?.id === st.track.id) return lyricCache.value;
    const r = await lyrics.get({ current: true });
    let value;
    if (r.ok) {
      const lines = parseLrc(r.rec.synced);
      value = { ok: true, id: st.track.id, title: str(r.rec.title), artist: str(r.rec.artist, 120), lines, plain: lines.length ? '' : String(r.rec.text || '').slice(0, 20000) };
    } else value = { ok: false, id: st.track.id, reason: ['not-found', 'instrumental', 'nothing-playing'].includes(r.reason) ? r.reason : 'error' };
    if (r.ok || r.reason === 'not-found' || r.reason === 'instrumental') lyricCache = { id: st.track.id, value };
    return value;
  }

  return { now: now_, wait, control, lyrics: lyrics_ };
}

module.exports = { createPhoneMusic, parseLrc, artOf, sigOf, sameSig };
