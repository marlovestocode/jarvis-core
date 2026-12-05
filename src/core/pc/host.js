// Typed client for pc-host.ps1 (one long-lived PowerShell process, see createSpeechHost).
// Arguments are checked here before anything is sent; the script only ever receives JSON fields.
// request(cmd, args) → Promise<result>
const path = require('node:path');

const SCRIPT = path.join(__dirname, 'pc-host.ps1');
// How long each command may take before the caller stops waiting (the host handles one line at a time, so a hung
// command blocks the ones behind it too: their own limits then fail them in turn). Commands not listed wait without
// a limit: recycle (Windows may ask the user and a big folder is slow), power (sleep returns only after the PC wakes).
const QUICK_MS = 10000;
const LIMIT_MS = {
  startApps: 30000, launch: 15000, audioDevices: 15000, audioSetDefault: 15000, screenshot: 15000,
  wifi: 20000, bluetooth: 20000, setWifi: 30000, setBluetooth: 30000,   // netsh / PnP queries; WinRT calls wait up to 8 s each
  ping: QUICK_MS, windows: QUICK_MS, foreground: QUICK_MS, monitors: QUICK_MS, place: QUICK_MS, moveToMonitor: QUICK_MS,
  desktopSwitch: QUICK_MS, desktopMove: QUICK_MS, alive: QUICK_MS, closeMain: QUICK_MS, kill: QUICK_MS, focus: QUICK_MS,
  brightness: QUICK_MS, setBrightness: QUICK_MS, displays: QUICK_MS, nightLight: QUICK_MS, battery: QUICK_MS, powerPlans: QUICK_MS,
  windowText: QUICK_MS,   // the host stops reading after 2.5 s; the first call also compiles the reader
  processTop: 15000, setPowerPlan: QUICK_MS, focusAssist: QUICK_MS, clipboardRead: QUICK_MS, clipboardWrite: QUICK_MS, lock: QUICK_MS,
};
const POWER = ['shutdown', 'restart', 'sleep'];

// ConvertTo-Json turns a one-item array into a bare value; null means none
const isRect = r => r && ['x', 'y', 'w', 'h'].every(k => Number.isFinite(r[k]));
const cleanRect = r => ({ x: r.x, y: r.y, w: r.w, h: r.h });
const LAYOUTS = ['left', 'right', 'top_left', 'top_right', 'bottom_left', 'bottom_right', 'maximize', 'minimize', 'restore', 'center'];
const list = r => (r === null || r === undefined ? [] : [].concat(r));
const isId = n => Number.isInteger(n) && n > 0;
function needId(n, what) { if (!isId(n)) throw new Error(`Bad ${what}`); return n; }
function needText(s, what) {
  if (typeof s !== 'string' || !s.trim() || /[\r\n\0]/.test(s) || s.length > 1024) throw new Error(`Bad ${what}`);
  return s;
}

function createPcHost({ request }) {
  const call = async (cmd, args = {}) => request(cmd, args, LIMIT_MS[cmd] ? { timeoutMs: LIMIT_MS[cmd] } : undefined);
  const wrap = fn => async (...a) => fn(...a);   // argument errors become rejections, like host errors

  return {
    startApps: wrap(async () => list(await call('startApps')).filter(a => a && typeof a.name === 'string' && typeof a.appId === 'string' && a.name && a.appId)),
    launch: wrap(async target => { await call('launch', { target: needText(target, 'target') }); return true; }),
    // responding and rect are only present when the host reported them
    windows: wrap(async () => list(await call('windows')).filter(w => w && isId(w.hwnd) && isId(w.pid) && typeof w.title === 'string').map(w => ({ hwnd: w.hwnd, pid: w.pid, app: String(w.app || ''), title: w.title, ...(typeof w.responding === 'boolean' ? { responding: w.responding } : {}), ...(isRect(w.rect) ? { rect: cleanRect(w.rect) } : {}) }))),
    foreground: wrap(async () => { const r = await call('foreground'); return isId(r) ? r : null; }),
    monitors: wrap(async () => list(await call('monitors')).filter(m => m && Number.isInteger(m.n) && m.n > 0 && isRect(m)).map(m => ({ n: m.n, primary: !!m.primary, ...cleanRect(m) }))),
    // { ok, rect, state } read back from Windows after the move
    place: wrap(async (hwnd, layout) => {
      needId(hwnd, 'hwnd');
      if (!LAYOUTS.includes(layout)) throw new Error('Bad layout');
      const r = await call('place', { hwnd, layout });
      return { ok: r?.ok === true, rect: isRect(r?.rect) ? cleanRect(r.rect) : null, state: ['normal', 'minimized', 'maximized'].includes(r?.state) ? r.state : null };
    }),
    moveToMonitor: wrap(async (hwnd, n) => {
      needId(hwnd, 'hwnd'); needId(n, 'monitor');
      const r = await call('moveToMonitor', { hwnd, n });
      return { ok: r?.ok === true, rect: isRect(r?.rect) ? cleanRect(r.rect) : null };
    }),
    // true only when Windows is verified to be on the target desktop; false = not possible here
    desktopSwitch: wrap(async target => {
      if (target !== 'next' && target !== 'previous' && !(Number.isInteger(target) && target >= 1 && target <= 20)) throw new Error('Bad desktop');
      return (await call('desktopSwitch', { target })) === true;
    }),
    desktopMove: wrap(async (hwnd, n) => {
      needId(hwnd, 'hwnd');
      if (!(Number.isInteger(n) && n >= 1 && n <= 20)) throw new Error('Bad desktop');
      return (await call('desktopMove', { hwnd, n })) === true;
    }),
    alive: wrap(async pids => {
      if (!Array.isArray(pids)) throw new Error('Bad pid list');
      pids.forEach(p => needId(p, 'pid'));
      return list(await call('alive', { pids })).filter(isId);
    }),
    closeMain: wrap(async pid => (await call('closeMain', { pid: needId(pid, 'pid') })) === true),
    kill: wrap(async pid => (await call('kill', { pid: needId(pid, 'pid') })) === true),
    focus: wrap(async hwnd => (await call('focus', { hwnd: needId(hwnd, 'hwnd') })) === true),
    recycle: wrap(async p => {
      needText(p, 'path');
      if (!path.win32.isAbsolute(p) || /^[\\/]{2}/.test(p)) throw new Error('Recycle needs an absolute local path');
      // { gone, inBin }: gone from its folder, and found in the Recycle Bin (not erased)
      const r = await call('recycle', { path: p });
      return { gone: !!r?.gone, inBin: !!r?.inBin };
    }),
    audioDevices: wrap(async () => list(await call('audioDevices')).filter(d => d && typeof d.id === 'string' && d.id && typeof d.name === 'string').map(d => ({ id: d.id, name: d.name, default: !!d.default }))),
    // heaviest apps by memory or CPU time: [{ name, count, memMB, cpuSec }]
    processTop: wrap(async (by = 'memory', count = 5) => {
      if (by !== 'memory' && by !== 'cpu') throw new Error('Bad sort (memory or cpu)');
      const n = Math.max(1, Math.min(25, Math.round(Number(count)) || 5));
      return list(await call('processTop', { by, count: n })).filter(p => p && typeof p.name === 'string').map(p => ({ name: p.name, count: Number(p.count) || 1, memMB: Number(p.memMB) || 0, cpuSec: Number(p.cpuSec) || 0 }));
    }),
    audioSetDefault: wrap(async id => (await call('audioSetDefault', { id: needText(id, 'device id') })) === true),
    // percent of the built-in panel, or null when this display has no brightness control
    brightness: wrap(async () => { const r = await call('brightness'); return Number.isFinite(r) ? r : null; }),
    setBrightness: wrap(async percent => {
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error('Bad brightness');
      const r = await call('setBrightness', { percent: Math.round(percent) });
      return Number.isFinite(r) ? r : null;
    }),
    displays: wrap(async () => list(await call('displays')).filter(d => d && Number.isInteger(d.n) && d.n > 0 && Number.isFinite(d.w) && Number.isFinite(d.h)).map(d => ({ n: d.n, primary: !!d.primary, w: d.w, h: d.h, hz: Number.isFinite(d.hz) ? d.hz : null }))),
    // the state after the call (true/false), or null when this PC cannot report it
    nightLight: wrap(async on => {
      if (on !== undefined && typeof on !== 'boolean') throw new Error('Bad night light value');
      const r = await call('nightLight', on === undefined ? {} : { on });
      return typeof r === 'boolean' ? r : null;
    }),
    // { enabled, ssid|null, signal|null }
    wifi: wrap(async () => { const r = await call('wifi'); return { enabled: r?.enabled === true, ssid: typeof r?.ssid === 'string' && r.ssid ? r.ssid : null, signal: Number.isFinite(r?.signal) ? r.signal : null }; }),
    setWifi: wrap(async on => { if (typeof on !== 'boolean') throw new Error('Bad Wi-Fi value'); return (await call('setWifi', { on })) === true; }),
    bluetooth: wrap(async () => { const r = await call('bluetooth'); return { enabled: r?.enabled === true, devices: list(r?.devices).filter(d => d && typeof d.name === 'string' && d.name).map(d => ({ name: d.name, connected: d.connected === true })) }; }),
    setBluetooth: wrap(async on => { if (typeof on !== 'boolean') throw new Error('Bad Bluetooth value'); return (await call('setBluetooth', { on })) === true; }),
    // null = no battery (a desktop)
    battery: wrap(async () => { const r = await call('battery'); return r && Number.isFinite(r.percent) ? { percent: r.percent, charging: r.charging === true, minutes: Number.isFinite(r.minutes) ? r.minutes : null } : null; }),
    powerPlans: wrap(async () => list(await call('powerPlans')).filter(p => p && typeof p.id === 'string' && p.id && typeof p.name === 'string').map(p => ({ id: p.id, name: p.name, active: p.active === true }))),
    setPowerPlan: wrap(async id => { if (typeof id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(id)) throw new Error('Bad power plan id'); return (await call('setPowerPlan', { id })) === true; }),
    // focus assist / do not disturb: the state after the call, or null when this PC cannot report it
    focusAssist: wrap(async on => {
      if (on !== undefined && typeof on !== 'boolean') throw new Error('Bad focus assist value');
      const r = await call('focusAssist', on === undefined ? {} : { on });
      return typeof r === 'boolean' ? r : null;
    }),
    clipboardRead: wrap(async () => { const r = await call('clipboardRead'); return typeof r === 'string' ? r : null; }),
    clipboardWrite: wrap(async text => {
      if (typeof text !== 'string' || !text || text.length > 100000) throw new Error('Bad clipboard text');
      return (await call('clipboardWrite', { text })) === true;
    }),
    // { path, w, h } for a file under a path the caller built, or { clipboard: true, w, h }
    screenshot: wrap(async ({ mode, hwnd, rect, to, path: file } = {}) => {
      if (!['screen', 'window', 'region'].includes(mode)) throw new Error('Bad screenshot mode');
      if (!['file', 'clipboard'].includes(to)) throw new Error('Bad screenshot target');
      const args = { mode, to };
      if (to === 'file') {
        const bad = typeof file !== 'string' || file.length > 260 || !path.win32.isAbsolute(file)
          || /^[\\/]{2}/.test(file)                 // UNC / device paths
          || file.slice(2).includes(':')             // alternate data streams
          || /(^|[\\/])\.\.([\\/]|$)/.test(file)     // ..
          || !/\.png$/i.test(file);
        if (bad) throw new Error('Bad screenshot path');
        args.path = file;
      }
      if (mode === 'window') args.hwnd = needId(hwnd, 'hwnd');
      if (mode === 'region') {
        if (!rect || !['x', 'y', 'w', 'h'].every(k => Number.isInteger(rect[k])) || rect.w < 1 || rect.h < 1 || rect.w > 16000 || rect.h > 16000) throw new Error('Bad screenshot region');
        args.rect = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
      }
      const r = await call('screenshot', args);
      if (!r || !Number.isFinite(r.w) || !Number.isFinite(r.h)) throw new Error('The screenshot failed');
      return r.clipboard === true ? { clipboard: true, w: r.w, h: r.h } : { path: String(r.path || ''), w: r.w, h: r.h };
    }),
    // { text, nodes, cut }: the window's visible text (UI Automation), at most maxChars; outside text, so callers treat it as untrusted
    windowText: wrap(async (hwnd, { maxChars = 6000 } = {}) => {
      needId(hwnd, 'hwnd');
      if (!(Number.isInteger(maxChars) && maxChars >= 100 && maxChars <= 20000)) throw new Error('Bad text limit');
      const r = await call('windowText', { hwnd, max: maxChars });
      if (!r || typeof r.text !== 'string') throw new Error('The window text could not be read');
      return { text: r.text.slice(0, maxChars), nodes: Number.isInteger(r.nodes) ? r.nodes : 0, cut: r.cut === true };
    }),
    lock: wrap(async () => (await call('lock')) === true),
    power: wrap(async mode => {
      if (!POWER.includes(mode)) throw new Error('Bad power mode');
      return (await call('power', { mode })) === true;
    }),
  };
}

module.exports = { createPcHost, SCRIPT, LAYOUTS, LIMIT_MS };
