// Stub dependencies that make defaultTools build every tool (no real PC, network or timers).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBus } = require('../../src/core/bus');
const { DEFAULTS } = require('../../src/core/config');
const { createTimerStore } = require('../../src/core/timers/store');
const { createScheduler } = require('../../src/core/timers/scheduler');
const { createConfirm } = require('../../src/core/pc/confirm');
const { createActionLog } = require('../../src/core/pc/actions-log');
const { createFakePcHost } = require('./fake-pc-host');
const { createTokens } = require('../../src/core/routines/close-tool');
require('./tmp-cleanup');   // its jtd- folders go when the process exits (eval scripts use this helper outside npm test too)

// A stand-in for the plan-01 loopback client: serves the globe fixtures (trimmed real bridge answers) for the three routes the globe tools read, and a made-up radio list for /world/radio (any query: the stub does not filter).
function stubLocalBridges() {
  const fx = n => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'globe', n + '.json'), 'utf8'));
  const bodies = { '/flights': 'flights', '/ships': 'ships', '/world': 'world', '/world/radio': 'radio' };
  return { get: async (name, p) => (Object.hasOwn(bodies, p) ? { ok: true, body: fx(bodies[p]) } : { ok: false, reason: 'path not allowed' }), health: async () => ({ ok: false, reason: 'not running' }) };
}

// the lists store and the price book on it, as the lists plugin makes them (no fetcher: the regional fallback stays off)
function listsAndPrices(dir) {
  const lists = require('../../src/core/lists/store').createListStore({ file: path.join(dir, 'lists.json') });
  return { lists, prices: require('../../src/core/prices').createPrices({ dataDir: dir, lists, getConfig: () => DEFAULTS }) };
}

function toolDeps() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jtd-'));
  const any = new Proxy({}, { get: (t, k) => (k === 'then' ? undefined : () => ({})) });
  const scheduler = createScheduler({ store: createTimerStore({ file: path.join(dir, 't.json') }), bus: createBus(), setTimer: () => 1, clearTimer: () => {} });
  const roots = ['C:\t\Desktop', 'C:\t\Documents', 'C:\t\Downloads', 'C:\t\Projects'];
  const pc = { host: createFakePcHost(), getAllowlist: async () => [], roots, confirm: createConfirm({}), actionLog: createActionLog({ file: path.join(dir, 'a.log') }) };
  const browserLink = { connected: false, request: async () => { throw new Error('no extension in tests'); } };
  const analytics = { metrics: { summary: () => 'ok', query: () => ({}) }, openDashboard: async () => 'http://127.0.0.1:47801/ai/dashboard' };
  const self = { getChecks: () => [], about: () => ({ version: '0.0.0', startedAt: 0 }), logFile: path.join(dir, 'jarvis.log'), dataDir: dir };
  return { phoneGlance: require('../../src/core/phone/glance').createGlance(), localBridges: stubLocalBridges(), self, analytics, browserLink, getStatus: async () => ({}), fetch: async () => ({}), fetcher: any, web: any, kiwix: any, getConfig: () => DEFAULTS, applySettings: () => [], bus: createBus(), media: any, ytm: any, lyrics: any, ytPlaylists: any, memory: any, chats: any, cortex: any, playLog: any, scheduler, ...listsAndPrices(dir), pc, vision: { client: { describe: async () => 'a screen' } }, routines: { tokens: createTokens() }, trips: { service: any, store: any, vehicleLookup: null, getConfig: () => DEFAULTS, hasKey: () => false }, stockman: require('../../src/core/stockman').createStockman({ env: {}, dataDir: dir, provider: require('../../src/core/stockman').createMockProvider() }) };
}

// the real tool objects for some names, as the prompt now takes them (its guidance line is the tool's own hint)
function realTools(names) {
  const { loadGroups, buildCatalog } = require('../../src/core/skills');
  const cat = buildCatalog(loadGroups(toolDeps()));
  return names.map(n => cat.tools.find(t => t.name === n) || { name: n });
}

module.exports = { toolDeps, realTools };
