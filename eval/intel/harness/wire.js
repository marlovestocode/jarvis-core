'use strict';
// The second half of buildCore: everything main.js builds between the tool runner and `createOrchestrator({ ... })`, and that call's options.
// wireOrchestrator({ ctx, groups, timeoutMs, log }) → the options object, in main.js's key order. It fills ctx.live, ctx.routines, ctx.brief and
// ctx.context as main.js does. The comments name the main.js part each block mirrors; ./core.js lists what is a test double.
const path = require('node:path');
const brain = require('../../../src/core/brain');
const skills = require('../../../src/core/skills');
const { createRanker } = require('../../../src/core/skills/rank');
const { instant } = require('../../../src/core/brain/instant');
const { liveIntent, liveReply } = require('../../../src/core/brain/instant-live');
const { clarify } = require('../../../src/core/skills/clarify');
const { createBrief } = require('../../../src/core/brief');
const { createBriefSkill } = require('../../../src/core/skills/brief');
const { createRoutineStore } = require('../../../src/core/routines/store');
const { createRoutineRunner } = require('../../../src/core/routines/run');
const { createRoutinesSkill } = require('../../../src/core/routines/skill');
const { takeSnapshot, undoSnapshot } = require('../../../src/core/routines/snapshot');
const { matchText } = require('../../../src/core/media/rank');
const { createMediaSkill } = require('../../../src/core/media/skill');
const { createLyricsSkill } = require('../../../src/core/lyrics/skill');
const { promptLine: mediaPromptLine } = require('../../../src/core/media/say');
const { resolve: resolveDialect } = require('../../../src/core/voice/dialect');
const { createLiveState, liveLine } = require('../../../src/core/livestate');
const { timersSource } = require('../../../src/core/livestate/sources');
const livePersist = require('../../../src/core/livestate/persist');
const { createActiveWindow } = require('../../../src/core/livestate/active-window');
const { createAssembler } = require('../../../src/core/context/assemble');
const { liveProvider, taskProvider } = require('../../../src/core/context/providers');

function wireOrchestrator({ ctx, groups, timeoutMs, log }) {
  const dataDir = ctx.dataDir;
  const tasks = ctx.tasks;
  ctx.mediaSkill = createMediaSkill({ service: ctx.media, ytm: ctx.ytm, ytPlaylists: ctx.ytPlaylists });
  ctx.lyricsSkill = createLyricsSkill({ lyrics: ctx.lyrics, ytm: ctx.ytm, getConfig: ctx.getConfig });

  // saved routines: stored steps run by the task runner; the fast path below matches their names
  ctx.routineStore = createRoutineStore({ file: path.join(dataDir, 'routines.json'), log });
  ctx.routines = createRoutineRunner({
    store: ctx.routineStore, runner: tasks, confirm: ctx.confirm, tokens: ctx.routineTokens, log,
    snapshot: ({ steps }) => takeSnapshot({ host: ctx.pcHost, media: ctx.media, steps, isOpen: async name => (await ctx.pcHost.windows()).some(w => matchText(name, w.app) >= 0.6) }),
    undo: ({ snapshot }) => undoSnapshot({ host: ctx.pcHost, media: ctx.media, snapshot, openApp: async name => { const r = await ctx.tools.run('open_app', { name }, { turn: { source: 'routine', tainted: false } }); if (!r.ok) throw new Error(r.text); } }),
  });
  ctx.routinesSkill = createRoutinesSkill({ store: ctx.routineStore, routines: ctx.routines });
  ctx.brief = createBrief({ tools: ctx.tools, getConfig: ctx.getConfig });
  ctx.briefSkill = createBriefSkill({ brief: ctx.brief });
  const toolRanker = createRanker(ctx.toolList);

  const askOrDecline = (text, o) => { const c = clarify(text, o); if (!c) return null; ctx.bus.emit('clarify', { kind: c.kind, reason: c.reason }); return { reply: c.reply, ok: true, ask: c.kind === 'ask' }; };
  const liveInstant = async (text, o = {}) => {
    const i = liveIntent(text);
    if (!i) return null;
    let r;
    try { r = await ctx.tools.run(i.tool, {}, { turn: { source: o.source || 'text', tainted: false } }); } catch { return null; }
    const reply = r?.ok ? liveReply(i, r.text) : null;
    return reply ? { reply, tool: i.tool, ok: true } : null;
  };
  const skillOr = (name, fn) => async (text, o) => { try { return await fn(text, o); } catch (err) { log(`${name} failed:`, err?.message || err); return null; } };
  const routinesFast = skillOr('routines skill', (text, o) => ctx.routinesSkill.handle(text, o));
  const tasksFast = skillOr('task skill', (text, o) => ctx.tasksSkill.handle(text, o));
  const briefFast = skillOr('brief skill', (text, o) => ctx.briefSkill.handle(text, o));

  // LiveState: what is happening right now, for the prompt and for follow-ups. Restored from <data>/livestate.json like main.js does after a restart.
  let lastMedia = null;
  ctx.live = createLiveState({ bus: ctx.bus, log, restore: livePersist.load(dataDir), save: snap => livePersist.save(dataDir, snap) });
  const activeWindow = createActiveWindow({ host: ctx.pcHost, includeTitle: () => ctx.getConfig().livestate?.windowTitle === true });
  ctx.live.register(activeWindow.name, activeWindow.read);
  ctx.live.register('media', () => (lastMedia && Date.now() - lastMedia.at <= 60000 && Array.isArray(lastMedia.st?.sessions) ? { playing: lastMedia.st.sessions.some(s => s.status === 'playing') } : null));
  ctx.live.register('timers', timersSource({ list: () => ctx.scheduler?.list?.() || [] }));
  ctx.live.register('confirm', () => { const a = ctx.confirm?.pending?.(); if (!a?.summary) return null; const group = a.tool ? ctx.catalog?.groupOf?.(a.tool) : null; return group ? { summary: a.summary, group } : { summary: a.summary }; });
  ctx.live.register('task', () => tasks?.active() ?? null);
  ctx.live.register('groups', () => { const list = ctx.orc?.getLastGroups?.(); const at = ctx.orc?.getLastGroupsAt?.(); return Array.isArray(list) ? { list, at: typeof at === 'number' ? at : 0 } : null; });
  const contextProviders = [liveProvider({ live: ctx.live })];
  if (tasks) contextProviders.push(taskProvider({ tasks }));
  ctx.context = createAssembler({ providers: contextProviders });

  const capsLine = () => {
    const c = ctx.config, on = v => (v ? 'on' : 'off');
    return [
      `wake word "Jarvis" is ${on(c.wakeEnabled)} (also the voice hotkey ${c.hotkeys.voice})`,
      'recognises the owner\'s voice: not enrolled',
      `YouTube Music extension: ${ctx.ytmLink.connected ? 'connected' : 'not connected'}`,
      `listening log: ${c.music.logPlays ? `${ctx.playLog.count()} plays recorded` : 'off'} (music_stats tool)`,
      skills.capsLine(ctx.catalog, { browser: !c.browser.enabled ? 'off' : ctx.ytmLink.connected ? 'connected' : 'not connected' }),
      `speech-to-text ${c.engines.stt}${c.sttGpu ? ' on GPU' : ''}, saved memory of the user`,
    ].join('; ') + '.';
  };
  const userInfo = () => { const c = ctx.config; return { name: c.user.name, about: c.user.about, city: c.location.city, units: c.location.units, teams: c.sports.follow.map(f => f.team), playlists: ctx.ytPlaylists.count?.() || 0, voiceEnrolled: false }; };
  // the media line is read fresh for the turn; main.js races the read against a 600 ms timer it never clears, here the timer is cleared
  const mediaState = async () => {
    let timer;
    try { return await Promise.race([ctx.media.state(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('slow')), 600); })]); } finally { clearTimeout(timer); }
  };

  return {
    live: ctx.live, catalog: ctx.catalog, context: ctx.context, embed: ctx.embedTexts, toolIndex: ctx.toolIndex, ledger: ctx.ledger, workmem: ctx.workmem,
    bus: ctx.bus, sessions: ctx.sessions, providers: ctx.providers, tools: ctx.tools, getConfig: ctx.getConfig,
    sessionsFor: null,   // residents' own chat stores (main.js); the eval has no resident
    systemPrompt: brain.systemPrompt, stamp: brain.nowLine, route: brain.route,
    selectGroups: (text, o) => skills.selectGroups(text, o, ctx.catalog),
    viewState: ctx.viewState,
    promptInfo: async ({ hints } = {}) => {
      let media;
      try { const st = await mediaState(); lastMedia = { st, at: Date.now() }; media = mediaPromptLine(st); } catch { media = undefined; }
      let profile = { text: '', ids: [] };
      try { profile = ctx.memorySystem.profile({ brief: hints?.tools === false }); } catch (err) { log('memory profile failed:', err.message); }
      return { dialect: resolveDialect(ctx.config.speech), hardware: undefined, media, library: ctx.ytPlaylists.digest() || undefined, memory: profile.text || undefined, memoryIds: profile.ids, user: userInfo(), caps: capsLine(), hotkeys: ctx.config.hotkeys, live: (() => { try { return liveLine(ctx.live.snapshot()); } catch { return ''; } })() };
    },
    fastPath: async (text, o) => (await ctx.confirm.handle(text, o)) || (await ctx.memorySkill.handle(text, o)) || (await ctx.lyricsSkill.handle(text, o)) || (await tasksFast(text, o)) || (await briefFast(text, o)) || (await routinesFast(text, o)) || ctx.mediaSkill.handle(text, o) || askOrDecline(text, o) || instant(text, { now: new Date() }) || (await liveInstant(text, o)),
    rankTools: (text, specs) => toolRanker.order(text, specs),
    learnTool: (text, name) => toolRanker.learn(text, name),
    onQuestionLost: () => ctx.confirm.clear(),
    memoryBlock: ctx.memorySystem.block,
    timeoutMs,
  };
}

module.exports = { wireOrchestrator };
