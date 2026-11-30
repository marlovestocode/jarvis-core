'use strict';
// StockMan's boundary with jarvis, as a plugin manifest (core/plugins/manifest.js). Everything main.js used to hand-wire for StockMan:
// the engine process (ctx.stockman), the closed-trade writer into the cortex, its skill group, the bridge's dashboard route, the boot stage,
// the hourly phone report and the shutdown hooks. Nothing inside StockMan changed: the engine, ledger, scoring and schema are not read here.
// remotePolicy lists the stockman_* tools that the hand-kept REMOTE_TOOLS already allows over remote chat; it grants nothing (a test pins it).
const fs = require('node:fs');
const path = require('node:path');

const UI = path.join(__dirname, '../../ui');
const read = (rel, empty) => { try { return fs.readFileSync(path.join(UI, rel)); } catch { return empty; } };

const TOOLS = ['stockman_status', 'stockman_research', 'stockman_stock', 'stockman_market', 'stockman_trades', 'stockman_scoreboard', 'stockman_risk', 'stockman_watch'];

const stockmanPlugin = Object.freeze({
  id: 'stockman',
  tools: TOOLS,
  groups: ['stockman'],
  events: ['stockman'],
  remotePolicy: TOOLS,

  // StockMan engine (vault D16): its own child process, started at boot and stopped on quit, which owns <data>/stockman.db. jarvis only
  // supervises it and asks it through messages. A failure here leaves JARVIS without it.
  create(ctx) {
    ctx.stockman = require('./process').createStockmanProcess({ bus: ctx.bus, log: ctx.log, getConfig: ctx.getConfig, dataDir: ctx.dataDir });
    // closed StockMan paper trades -> cortex (vault D30): a writer outside any turn, source tool/stockman-engine, numbers from the ledger only
    try {
      if (ctx.stockman && ctx.cortex) {
        ctx.stockmanCortex = require('./jarvis/cortex-writer').createCortexWriter({ cortex: ctx.cortex, request: (op, args) => ctx.stockman.request(op, args), bus: ctx.bus, log: ctx.log });
        ctx.stockmanCortex.start();
      }
    } catch (err) { ctx.log(`stockman cortex writer unavailable: ${err.message}`); }
  },

  catalog: ctx => (ctx.stockman ? { stockman: ctx.stockman } : {}),

  bootStage: {
    stage: 'stockman',
    run: async ctx => {
      if (!ctx.stockman) return { ok: false, detail: 'unavailable' };
      await ctx.stockman.start();
      const h = ctx.stockman.health();
      return h.started ? `database v${h.db.version}, ${h.stocks.provider}` : { ok: false, detail: 'off' };
    },
  },

  // the StockMan page (src/ui/stockman) at /ai/stockman on the same bridge, numbers from the engine process (worker op `dashboard`)
  routes: {
    bridge: 'stockman',
    build: ctx => (ctx.stockman ? { state: () => ctx.stockman.request('dashboard'), files: { html: read('stockman/index.html', Buffer.from('')), js: read('stockman/stockman.js', Buffer.from('')), css: read('stockman/stockman.css', Buffer.from('')), echarts: read('vendor/echarts.min.js', null) } } : null),
  },

  health: ctx => (ctx.stockman ? ctx.stockman.health() : null),

  // hourly report to the phone (CL-0101): one scannable message every hour on the hour while alerts are on. ctx.stockInfo also feeds remote chat.
  start(ctx) {
    ctx.stockInfo = async () => {
      const info = { uptimeS: process.uptime(), rssMb: process.memoryUsage().rss / 1e6, proc: ctx.stockman ? ctx.stockman.health().process : null, state: null };
      if (ctx.stockman && info.proc?.state === 'running') { try { info.state = await ctx.stockman.request('dashboard'); } catch (err) { info.error = err.message; } }
      // trade events the cortex holds, for the report's "cortex is behind the ledger" check (cortex census: counts only, no text); null when unknown
      try { const c = ctx.cortex?.census?.(); info.cortexTrades = c ? Number(c.events?.trade?.n || 0) : null; } catch { info.cortexTrades = null; }
      return info;
    };
    ctx.hourly = require('./jarvis/hourly-report').createHourlyReporter({ log: ctx.log, send: text => ctx.alertNow(text), getInfo: ctx.stockInfo });
    ctx.hourly.start();
  },

  stop(ctx) {
    ctx.hourly?.stop();
    ctx.stockmanCortex?.stop();
    ctx.stockman?.stop().catch(() => {});
  },
});

module.exports = { stockmanPlugin };
