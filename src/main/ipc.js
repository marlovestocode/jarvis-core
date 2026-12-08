// core ↔ renderer. Every handler is thin; the logic lives in src/core.
const { ipcMain, clipboard, globalShortcut } = require('electron');
const { applyPatch, describe } = require('../core/settings');
const { searchPlaces, toPlace } = require('../core/knowledge/location');
const { createMemoryHandlers } = require('./memory-ipc');
const { createRoutineHandlers } = require('./routines-ipc');

function registerIpc(ctx) {
  const { orchestrator, sessions, windows } = ctx;

  const currentSession = () => {
    let s = ctx.sessionId ? sessions.load(ctx.sessionId) : null;
    if (!s) {
      const recent = sessions.list()[0];
      s = recent ? sessions.load(recent.id) : null;
    }
    if (!s) { s = sessions.create(); sessions.save(s); }
    ctx.sessionId = s.id;
    return s;
  };
  ctx.currentSession = currentSession;

  async function send(text) {
    currentSession();
    try {
      const res = await orchestrator.send(ctx.sessionId, text, { source: 'text' });
      ctx.sessionId = res.sessionId;
      // "when I text, talk back": say a typed message's answer out loud when the setting is on. announce() only speaks while the voice is idle,
      // so it never talks over a voice turn, and it goes through the same speaking path as every reply (Esc and "stop" cut it).
      if (ctx.getConfig?.()?.speech?.speakChatReplies && res.reply && !res.error && !res.stopped) { try { Promise.resolve(ctx.voice?.announce?.(res.reply)).catch(() => {}); } catch { /* speaking is a nicety */ } }
      return res;
    } catch (err) {
      return { error: err.message === 'BUSY' ? 'BUSY' : String(err.message || err), reply: '', stopped: false };
    }
  }

  const h = (ch, fn) => { ipcMain.removeHandler(ch); ipcMain.handle(ch, (_e, ...a) => fn(...a)); };

  h('ai:send', text => send(String(text || '').slice(0, 200000)));
  h('ai:stop', () => { orchestrator.stop({ local: true }); ctx.voice?.cancel(); });
  // leaving a chat lets memory summarize it (when it is ready and JARVIS is idle)
  const switched = prev => { if (prev && prev !== ctx.sessionId) ctx.onSessionSwitch?.(prev); };
  h('ai:new', () => { const prev = ctx.sessionId; const s = sessions.create(); sessions.save(s); ctx.sessionId = s.id; switched(prev); return s; });
  h('ai:open', id => { const prev = ctx.sessionId; const s = sessions.load(id); if (s) ctx.sessionId = s.id; switched(prev); return s || currentSession(); });
  h('ai:current', () => currentSession());
  h('ai:clear', () => {
    if (orchestrator.busy) return currentSession();
    const s = currentSession(); s.messages = []; sessions.save(s); return s;
  });
  h('ai:retry', async () => {
    if (orchestrator.busy) return { error: 'BUSY' };
    const s = currentSession();
    while (s.messages.length && s.messages.at(-1).role !== 'user') s.messages.pop();
    const last = s.messages.pop();
    if (!last) return { error: 'Nothing to retry' };
    sessions.save(s);
    return send(last.content);
  });
  h('ai:list', () => sessions.list());
  h('ai:hide', () => windows.hideChat());
  // Esc: stop a reply, else cut speech, else hide.
  h('ai:escape', () => {
    if (orchestrator.busyLocal) { orchestrator.stop({ local: true }); ctx.voice?.cancel(); return 'stopped'; }
    if (ctx.voice && (ctx.voice.speaking || ctx.voice.active)) { ctx.voice.cancel(); return 'cancelled'; }
    windows.hideChat();
    return 'hidden';
  });
  h('ai:copy', text => { clipboard.writeText(String(text)); });
  h('ai:settings', () => { windows.showSettings(); });
  h('ai:voice', () => ctx.startVoice?.());
  h('ai:status', () => orchestrator.announce());

  // ---- settings window ----
  const describeNow = async () => describe({ config: ctx.config, providers: ctx.providers, engines: ctx.engines, hotkeyFailures: ctx.hotkeys.failed, library: await ctx.kiwix.info() });
  h('settings:get', () => describeNow());
  h('settings:health', () => ctx.serviceHealth?.() ?? {});
  // ---- phone app (Settings → PHONE): status, on/off (saved through ctx.saveConfig), pair code, unpair, unblock ----
  h('phone:status', () => ctx.phone?.status() ?? null);
  h('phone:enable', async on => {
    if (!ctx.phone) return null;
    ctx.saveConfig({ ...ctx.config, phone: { ...ctx.config.phone, enabled: on === true } });
    return on === true ? ctx.phone.start() : ctx.phone.stop();
  });
  // a pair code for the owner's phone, or for a resident (Mom) when { role: 'resident' } (plan 2026-12-05-phone-resident.md)
  h('phone:code', o => ctx.phone?.newCode(o && o.role === 'resident' ? { role: 'resident', name: String(o.name || 'Mom').slice(0, 24) } : {}) ?? null);
  h('phone:unpair', id => ctx.phone?.unpair(String(id)) ?? false);
  h('phone:unblock', key => ctx.phone?.unblock(String(key)) ?? false);
  h('phone:panic', () => { ctx.phone?.panic('the PC'); return ctx.phone?.status() ?? null; });
  h('phone:resume', () => { ctx.phone?.resume(); return ctx.phone?.status() ?? null; });
  h('phone:notifyUnlock', on => { ctx.saveConfig({ ...ctx.config, phone: { ...ctx.config.phone, notifyUnlock: on === true } }); return ctx.config.phone.notifyUnlock; });
  // push alerts: the content-free ping through Google (source 'phone', switch online.phone, off by default)
  h('phone:push', on => { ctx.saveConfig({ ...ctx.config, online: { ...ctx.config.online, phone: on === true } }); return ctx.phone?.status() ?? null; });
  h('phone:testPush', () => ctx.phone?.notify('Test alert from your PC. Push alerts work.', 'info') ?? false);
  h('settings:places', async query => {
    if (typeof query !== 'string' || !query.trim() || query.length > 200) return { places: [], error: 'Enter a city (max 200 characters)' };
    try { return { places: (await searchPlaces(ctx.fetcher, query)).slice(0, 10).map(toPlace) }; }
    catch (err) { return { places: [], error: err.message }; }
  });
  h('settings:set', async patch => {
    const { config, errors } = applyPatch(ctx.config, patch, { providers: ctx.providers, engines: ctx.engines });
    const modelChanged = JSON.stringify(config.ollama) !== JSON.stringify(ctx.config.ollama) || config.provider !== ctx.config.provider;
    ctx.saveConfig(config);
    ctx.applyHotkeys();
    if ('startAtLogin' in patch) ctx.applyLogin?.();
    if (modelChanged) ctx.providers.get(ctx.config.provider)?.warm?.().catch?.(() => {}); // load the new model now, not on the first question
    ctx.voice?.applyWake();
    ctx.updateMic?.();
    orchestrator.announce();
    return { ...(await describeNow()), errors };
  });
  // your voice: enrol (about 12 s of speech), forget, status. Only numbers are stored.
  const voiceStatus = () => ({ available: ctx.speaker.available(), enrolled: ctx.speaker.enrolled(), count: ctx.speaker.count(), enrolling: !!ctx.enrollBuf, voices: ctx.speaker.voices?.() || [] });
  h('speaker:status', () => voiceStatus());
  h('speaker:enroll', async o => { const r = await ctx.enrollVoice({ append: !!(o && o.append) }); return { ...r, ...voiceStatus() }; });
  // guided enrolment: the sentences to read, listen to one, finish (append = add another person), cancel
  h('speaker:phrases', () => require('../core/voice/speaker/enroll').PHRASES);
  h('speaker:record', async () => ({ ...(await ctx.enrollPhrase()), ...voiceStatus() }));
  h('speaker:finish', async o => { const r = await ctx.enrollFinish({ append: !!(o && o.append), name: o && typeof o.name === 'string' ? o.name : '', role: o && (o.role === 'resident' || o.role === 'family') ? o.role : 'family' }); return { ...r, ...voiceStatus() }; });
  h('speaker:cancel', () => { ctx.enrollCancel(); return voiceStatus(); });
  h('speaker:remove', id => { ctx.speaker.remove(String(id || '')); return voiceStatus(); });
  h('speaker:clear', () => { ctx.speaker.clear(); return voiceStatus(); });
  // while a hotkey field is capturing, release global shortcuts so the keypress reaches the field
  let capturing = false;
  let watched = null;   // the settings window whose close puts the hotkeys back: one listener per window, not one per capture
  h('settings:capture', on => {
    if (on && !capturing) {
      capturing = true;
      globalShortcut.unregisterAll();
      ctx.hotkeys = { failed: ctx.hotkeys.failed, registered: [] };
      const win = windows.settings;
      if (win && win !== watched) { watched = win; win.once('closed', () => { if (watched === win) watched = null; if (capturing) { capturing = false; ctx.applyHotkeys(); } }); }
    } else if (!on && capturing) {
      capturing = false;
      ctx.applyHotkeys();
    }
  });
  // Settings → Memory (W1 §6): every verb validates its payload in memory-ipc.js
  if (ctx.memory && ctx.cortex) for (const [ch, fn] of Object.entries(createMemoryHandlers(ctx))) h(ch, fn);
  // Settings → Routines: list, save, remove (the store validates; routines run by voice)
  if (ctx.routineStore) for (const [ch, fn] of Object.entries(createRoutineHandlers(ctx))) h(ch, fn);
  h('settings:close', () => { if (windows.settings && !windows.settings.isDestroyed()) windows.settings.close(); });
}

module.exports = { registerIpc };
