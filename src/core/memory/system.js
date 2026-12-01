// The memory system as main.js wires it (W1 §3–§7): opens the cortex at <data>/cortex.db, imports memory.json once,
// and builds facts, the prompt block, chats, the extractor and the capture scheduler on it. Everything holds a live
// handle to the cortex, so when the embedding model appears (found at boot, or installed from Settings) the cortex
// is reopened with it in place and old nodes join the embed queue (E8). No model is ever pulled from here unless
// installEmbedder() is called, which Settings does only after the user's click and a confirm dialog.
const path = require('node:path');
const cortexLib = require('../cortex');
const { createOllamaEmbedder } = require('../cortex/embedder');
const { importMemoryJson } = require('./import');
const { createMemory } = require('./facts');
const { createMemoryBlock } = require('./block');
const { createChats } = require('./chats');
const { createExtractor } = require('./extract');
const { createCaptureScheduler } = require('./scheduler');
const { aboutText } = require('../tools/memory');

const TICK_MS = 5000, SLICE_MS = 8, DAY = 864e5;
const PENDING_DAYS = 14, EXPIRE_EVERY_MS = 6 * 3600e3, SILENT_MS = DAY, LAG_SESSIONS = 20;
const { isPoison } = require('./poison');
const { localOrigin } = require('../net/services');

// POST /api/pull to the local Ollama only; resolves when the model is in (stream off)
async function ollamaPull({ host, model, fetch = globalThis.fetch }) {
  const h = localOrigin(host);
  if (!h) throw new Error('Ollama host must be local');
  const res = await fetch(h + '/api/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: false }), redirect: 'error', signal: AbortSignal.timeout(30 * 60e3) });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  return { ok: true };
}

function createMemorySystem({
  dataDir, log = () => {}, bus = null, sessions, getConfig = () => ({}), isIdle = () => true, notify = () => {}, complete,
  isUntrusted = () => false, isPrivate = () => false, now = Date.now,
  makeEmbedder = () => createOllamaEmbedder({ getConfig, model: getConfig()?.cortex?.embedModel || 'nomic-embed-text' }),
  pull = model => ollamaPull({ host: getConfig()?.ollama?.host, model }),
  openCortex = opts => cortexLib.open(opts),
}) {
  const file = path.join(dataDir, 'cortex.db');
  const model = () => getConfig()?.cortex?.embedModel || 'nomic-embed-text';
  const ref = { c: openCortex({ file, log, bus, embedder: null, isIdle, now }), embedder: null };
  // a stable handle: every property read goes to the cortex open right now
  const cortex = new Proxy({}, { get: (_, k) => { const v = ref.c[k]; return typeof v === 'function' ? v.bind(ref.c) : v; } });

  try { importMemoryJson({ cortex, file: path.join(dataDir, 'memory.json'), log }); } catch (err) { log('memory import failed: ' + err.message); }

  const memory = createMemory({ cortex });
  const chats = createChats({ cortex, sessions });
  const block = createMemoryBlock({ cortex, memory, getConfig });
  const extractor = createExtractor({ complete, memory, chats, isUntrusted, isPrivate });
  const scheduler = createCaptureScheduler({ sessions, extractor, chats, isIdle, getConfig, notify, log, now });

  let closed = false;
  // close first, then open: the old handle's close writes clean_close=1, the new open writes 0 and keeps crash detection on
  function reopen(embedder) {
    if (closed) return;
    try { ref.c.close(); } catch (err) { log('cortex close: ' + err.message); }
    ref.c = openCortex({ file, log, bus, embedder, isIdle, now });
    ref.embedder = embedder;
    log(`cortex: ${embedder ? 'embedding with ' + embedder.id : 'keyword recall only'}`);
  }

  // is the model there? then use it (one /api/tags call at boot; nothing is downloaded)
  async function findEmbedder() {
    const e = makeEmbedder();
    if (!e) return false;
    const st = await e.status().catch(() => ({ ok: false }));
    if (st.ok && !ref.embedder) reopen(e);
    return !!st.ok;
  }
  const ready = findEmbedder().catch(err => { log('embedder check failed: ' + err.message); return false; });

  let pulling = false;
  async function embedderStatus() {
    const s = ref.c.stats();
    return { model: model(), installed: !!ref.embedder, mode: s.mode, queue: s.queue, pulling };
  }
  async function installEmbedder() {
    if (ref.embedder) return { installed: true };
    if (pulling) return { installed: false, pulling: true };   // a second click while it downloads
    pulling = true;
    try { await pull(model()); } finally { pulling = false; }
    const ok = await findEmbedder();
    return { installed: ok };
  }

  // unreviewed proposals older than PENDING_DAYS go, checked every 6 h (CL-0115)
  let lastExpire = 0;
  function expire() {
    if (now() - lastExpire < EXPIRE_EVERY_MS) return;
    lastExpire = now();
    const n = memory.expirePending({ days: PENDING_DAYS });
    if (n) log(`memory: ${n} unreviewed proposal${n === 1 ? '' : 's'} older than ${PENDING_DAYS} days removed`);
  }

  let ticking = false;
  async function tick() {
    if (ticking || !isIdle()) return;
    ticking = true;
    try {
      expire();
      await ref.c.consolidate.tick({ deadlineMs: SLICE_MS });
      await scheduler.tick();
    } catch (err) { log('memory tick failed: ' + err.message); } finally { ticking = false; }
  }
  let timer = null;
  function start() {
    scheduler.sweep();
    timer = setInterval(() => { tick(); }, TICK_MS);
    timer.unref?.();
  }

  function onChatRemoved(id) { chats.remove(id); scheduler.forget(id); }

  // what the cortex holds and whether its writers are running (CL-0115). On 2026-11-20 the check said "0 waiting to be indexed" while
  // nothing but chat summaries had been written for days; these numbers make a writer that stopped visible.
  //   lastSummaryAt: newest active chat summary; captureLagMs: how long the newest chat worth summarizing (≥ 4 messages) has gone
  //   without one, 0 when caught up; poison: active chat or fact nodes that match isPoison (stored before the filter).
  function health() {
    const census = ref.c.census() || { nodes: {}, events: {} };
    const lastSummary = ref.c.node.list({ kind: 'chat', status: 'active', limit: 1, order: 'updated' })?.[0] || null;
    const lastSummaryAt = lastSummary ? lastSummary.updated : null;
    let captureLagMs = 0;
    try {
      for (const meta of sessions.list().slice(0, LAG_SESSIONS)) {
        const s = sessions.load(meta.id);
        if (!s || !Array.isArray(s.messages) || s.messages.length < 4 || (s.updated || 0) <= chats.floor(s.id)) continue;
        const node = chats.find(s.id);
        if (!node || node.updated < (s.updated || 0)) captureLagMs = Math.max(captureLagMs, now() - (s.updated || 0));
        break;   // the newest chat worth summarizing decides
      }
    } catch { /* sessions unreadable: no lag figure */ }
    let poison = 0;
    for (const kind of ['chat', 'fact']) {
      for (let off = 0; ; off += 500) {
        const page = ref.c.node.list({ kind, status: 'active', limit: 500, offset: off }) || [];
        poison += page.filter(n => isPoison(n.text)).length;
        if (page.length < 500) break;
      }
    }
    const oldest = memory.oldestPendingAt();
    return { nodes: census.nodes, events: census.events, pending: memory.stats().pending, pendingAgeMs: oldest ? now() - oldest : 0, lastSummaryAt, captureLagMs, poison };
  }

  // self-check (checks.js): ok text, off (no embedding model: keyword recall still works), or a problem
  function check() {
    const h = ref.c.health(), s = ref.c.stats();
    if (!h.ok) return { level: 'bad', detail: h.readOnly ? 'the cortex is read-only (a migration failed)' : `the cortex is running in memory: ${h.quickCheck || 'cannot open ' + file}` };
    const age = h.lastBackupAt ? Math.floor((now() - h.lastBackupAt) / DAY) : null;
    let hl = null;
    try { hl = health(); } catch { /* counts are extra; the check still answers */ }
    const days = ms => (ms < DAY ? 'under a day' : Math.floor(ms / DAY) + (ms < 2 * DAY ? ' day' : ' days'));
    const kinds = hl ? Object.entries(hl.nodes).map(([k, st]) => `${k} ${Object.values(st).reduce((a, b) => a + b, 0)}`).join(', ') : '';
    const evs = hl ? Object.entries(hl.events).map(([k, e]) => `${k} ${e.n}`).join(', ') : '';
    const detail = `${s.nodes} nodes${kinds ? ` (${kinds})` : ''}, ${s.edges} links, ${s.events ?? 0} events${evs ? ` (${evs})` : ''}, ${s.vectors} vectors; `
      + `${s.queue} waiting to be indexed; ${hl ? `${hl.pending} to review${hl.pending ? ` (oldest ${days(hl.pendingAgeMs)})` : ''}; ` : ''}`
      + `last backup ${age === null ? 'not yet' : age === 0 ? 'today' : age + ' days ago'}`;
    const problems = [];
    if (hl && hl.captureLagMs > SILENT_MS && getConfig()?.memory?.autoCapture !== false) problems.push(`chat summaries have not been written for ${days(hl.captureLagMs)} although there are chats to summarize`);
    if (hl && hl.poison) problems.push(`${hl.poison} stored memor${hl.poison === 1 ? 'y says' : 'ies say'} what JARVIS cannot do or how a chat went wrong (review them in Memory)`);
    if (problems.length) return { level: 'bad', detail: `${problems.join('; ')}. ${detail}` };
    if (!ref.embedder) return { level: 'off', detail: `${model()} is not installed, keyword recall only (Settings, Memory, Install). ${detail}` };
    return { level: 'ok', detail: `${h.embedder}; ${detail}` };
  }

  function close() {
    closed = true;
    if (timer) clearInterval(timer);
    scheduler.abort();
    ref.c.close();
  }

  return {
    cortex, memory, chats, block, extractor, scheduler, ready,
    profile: ({ brief = false } = {}) => block.profile({ brief }),
    about: topic => aboutText(cortex, topic),
    // the live embedder for callers outside the cortex (tool discovery); rejects when there is none so they fall back to lexical
    embed: async (texts, opts) => { if (!ref.embedder) throw new Error('no embedder'); return ref.embedder.embed(texts, opts); },
    embedderStatus, installEmbedder, tick, start, close, check, health, onChatRemoved,
    stats: () => { const s = ref.c.stats(); return { nodes: s.nodes, edges: s.edges, vectors: s.vectors, bytes: s.bytes, matrixBytes: s.matrixBytes, queue: s.queue }; },
    trim: () => ref.c.trim(),
  };
}

module.exports = { createMemorySystem, ollamaPull };
