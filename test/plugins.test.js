'use strict';
// Plugin manifest and host (blueprint section 5 "Extensibility"). StockMan's boundary and the lists group join through manifests;
// remotePolicy only DESCRIBES the hand-kept REMOTE_TOOLS, and a test pins that it equals what the allowlist holds.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateManifest } = require('../src/core/plugins/manifest');
const { createPluginHost } = require('../src/core/plugins/host');
const { stockmanPlugin } = require('../src/core/stockman/plugin');
const { listsPlugin } = require('../src/core/lists/plugin');
const { tripsPlugin } = require('../src/core/trips/plugin');
const { REMOTE_TOOL_NAMES, PHONE_ONLY_NAMES } = require('../src/core/tools/registry');
const { createBus } = require('../src/core/bus');
const { toolDeps } = require('./helpers/tool-deps');
const { createTaskTools } = require('../src/core/tools/tasks');
const { loadGroups, buildCatalog } = require('../src/core/skills');

const good = (over = {}) => ({ id: 'demo', tools: ['demo_a', 'demo_b'], groups: ['demo'], events: ['demo'], remotePolicy: ['demo_a'], ...over });

test('manifest: a valid one passes; every kind of mistake is named', () => {
  assert.deepEqual(validateManifest(good()), []);
  assert.deepEqual(validateManifest({ id: 'x' }), []);
  assert.match(validateManifest(null)[0], /object/);
  assert.match(validateManifest(good({ id: 'Bad Id' })).join(), /id must be/);
  assert.match(validateManifest(good({ extra: 1 })).join(), /unknown field extra/);
  assert.match(validateManifest(good({ tools: ['a', 'a'] })).join(), /tools must be a list of unique/);
  assert.match(validateManifest(good({ remotePolicy: ['other_tool'] })).join(), /only name tools of this plugin/);
  assert.match(validateManifest({ id: 'x', remotePolicy: ['a'] }).join(), /needs tools/);
  assert.match(validateManifest(good({ create: 'no' })).join(), /create must be a function/);
  assert.match(validateManifest(good({ bootStage: { stage: 's' } })).join(), /bootStage must be/);
  assert.match(validateManifest(good({ routes: { bridge: 'x' } })).join(), /routes must be/);
  assert.deepEqual(validateManifest(good({ bootStage: { stage: 's', run() {} }, routes: { bridge: 'x', build() {} }, create() {}, start() {}, stop() {}, health() {}, catalog() {} })), []);
});

test('host: lists in order, isolates a failing plugin, and merges what each plugin gives', async () => {
  const log = [], ctx = { order: [] };
  const host = createPluginHost({ ctx, log: m => log.push(m) });
  host
    .use({ id: 'one', create: c => c.order.push('create one'), start: c => c.order.push('start one'), catalog: () => ({ a: 1 }), bootStage: { stage: 'one', run: async () => 'ok one' }, routes: { bridge: 'oneRoute', build: () => ({ r: 1 }) }, stop: c => c.order.push('stop one'), health: () => ({ up: true }) })
    .use({ id: 'two', create: () => { throw new Error('boom'); }, catalog: () => ({ b: 2 }), routes: { bridge: 'twoRoute', build: () => { throw new Error('route boom'); } }, health: () => { throw new Error('h'); } })
    .use({ id: 'three', create: c => c.order.push('create three'), stop: c => c.order.push('stop three') });
  assert.deepEqual(host.list(), ['one', 'two', 'three']);
  host.create();
  host.start();
  assert.deepEqual(ctx.order, ['create one', 'create three', 'start one']);
  assert.deepEqual(log, ['two unavailable: boom']);
  assert.deepEqual(host.catalogDeps(), { a: 1, b: 2 });
  assert.deepEqual(host.bridgeParams(), { oneRoute: { r: 1 }, twoRoute: null });
  assert.equal(log.at(-1), 'two route failed: route boom');
  assert.deepEqual(host.health(), { one: { up: true }, two: null });
  for (const stop of host.stops()) stop();
  assert.deepEqual(ctx.order.slice(-2), ['stop one', 'stop three']);
  const stages = host.bootStages();
  assert.equal(stages.length, 1);
  assert.equal(stages[0].stage, 'one');
  assert.equal(await stages[0].run(), 'ok one');
});

test('host: refuses an invalid manifest, a duplicate id, and a tool or group claimed twice', () => {
  const host = createPluginHost({ ctx: {} });
  assert.throws(() => host.use({ id: 'Bad' }), /plugin Bad: id must be/);
  host.use({ id: 'a', tools: ['t_one'], groups: ['g'] });
  assert.throws(() => host.use({ id: 'a' }), /already listed/);
  assert.throws(() => host.use({ id: 'b', tools: ['t_one'] }), /tool t_one already belongs to a/);
  assert.throws(() => host.use({ id: 'c', groups: ['g'] }), /group g already belongs to a/);
});

// the real catalog the app builds (host dependencies stubbed by the test helper)
const d = toolDeps(); d.tasks = createTaskTools({ runner: {} });
const catalog = buildCatalog(loadGroups(d));
const toolsOf = id => catalog.groups.find(g => g.id === id).tools.map(t => t.name);

test('the real plugins have valid manifests and list the tools of their real skill groups', () => {
  for (const p of [stockmanPlugin, listsPlugin, tripsPlugin]) assert.deepEqual(validateManifest(p), [], p.id);
  assert.deepEqual([...stockmanPlugin.tools].sort(), toolsOf('stockman').sort());
  assert.deepEqual([...listsPlugin.tools].sort(), toolsOf('lists').sort());
  assert.deepEqual([...tripsPlugin.tools].sort(), toolsOf('trips').sort());
  for (const p of [stockmanPlugin, listsPlugin, tripsPlugin]) for (const g of p.groups) assert.ok(catalog.groups.some(x => x.id === g), `group ${g}`);
});

test('remotePolicy equals what the hand-kept REMOTE_TOOLS already holds for these tools (it describes, never derives)', () => {
  const heldBy = plugin => plugin.tools.filter(t => REMOTE_TOOL_NAMES.includes(t)).sort();
  assert.deepEqual([...stockmanPlugin.remotePolicy].sort(), heldBy(stockmanPlugin));
  assert.deepEqual([...listsPlugin.remotePolicy].sort(), heldBy(listsPlugin));
  assert.deepEqual([...tripsPlugin.remotePolicy].sort(), heldBy(tripsPlugin));
  for (const n of ['place_save', 'place_forget']) assert.ok(!REMOTE_TOOL_NAMES.includes(n), n);
  // the car (owner OK 2026-12-06) and agent mode's task tools (owner OK 2026-12-08) and the PC's music (owner asked 2026-12-09): the paired phone only, never Discord
  assert.deepEqual(PHONE_ONLY_NAMES, ['vehicle_set', 'task_run', 'task_control', 'media_control', 'media_status', 'youtube_music']);
  assert.deepEqual(REMOTE_TOOL_NAMES.filter(n => n.startsWith('stockman_')).sort(), [...stockmanPlugin.remotePolicy].sort());
  assert.ok(!REMOTE_TOOL_NAMES.includes('list_clear'));
  assert.ok(!listsPlugin.remotePolicy.includes('list_clear'));
});

test('the stockman plugin: engine is made, the route serves the page files, and the stop hooks run in order', async () => {
  const stopped = [];
  const ctx = { dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'jc-plug-')), bus: createBus(), log: () => {}, getConfig: () => ({ online: {} }), cortex: null };
  stockmanPlugin.create(ctx);
  assert.ok(ctx.stockman && typeof ctx.stockman.request === 'function');
  assert.equal(ctx.stockmanCortex, undefined);   // no cortex, no writer, as before
  assert.deepEqual(stockmanPlugin.catalog(ctx), { stockman: ctx.stockman });
  assert.deepEqual(stockmanPlugin.catalog({}), {});
  const route = stockmanPlugin.routes.build(ctx);
  assert.ok(route.files.html.length > 0 && route.files.js.length > 0 && route.files.css.length > 0 && route.files.echarts.length > 0);
  assert.equal(typeof route.state, 'function');
  assert.equal(stockmanPlugin.routes.build({}), null);
  assert.equal(stockmanPlugin.routes.bridge, 'stockman');
  assert.deepEqual(await stockmanPlugin.bootStage.run({}), { ok: false, detail: 'unavailable' });
  assert.equal(stockmanPlugin.health({}), null);
  ctx.hourly = { stop: () => stopped.push('hourly') };
  ctx.stockmanCortex = { stop: () => stopped.push('writer') };
  ctx.stockman = { stop: async () => { stopped.push('engine'); } };
  stockmanPlugin.stop(ctx);
  assert.deepEqual(stopped, ['hourly', 'writer', 'engine']);
});

test('main.js lists the plugins and no longer hand-wires StockMan or the lists store', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(src, /createPluginHost\(\{ ctx, log: ctx\.log \}\)\s*\.use\(require\('\.\.\/core\/lists\/plugin'\)\.listsPlugin\)\s*\.use\(require\('\.\.\/core\/stockman\/plugin'\)\.stockmanPlugin\)/);
  assert.doesNotMatch(src, /createStockmanProcess|createCortexWriter|createHourlyReporter|createListStore/);
  assert.match(src, /\.\.\.ctx\.plugins\.catalogDeps\(\)/);
  assert.match(src, /\.\.\.ctx\.plugins\.bridgeParams\(\)/);
  assert.match(src, /\.\.\.ctx\.plugins\.bootStages\(\)/);
  assert.match(src, /\.\.\.ctx\.plugins\.stops\(\)/);
  assert.match(src, /ctx\.plugins\.create\(\);[\s\S]*ctx\.plugins\.start\(\);/);
});
