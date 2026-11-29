'use strict';
// The plugin host: validates manifests and runs them in the order they were listed, so boot order stays whatever main.js lists. It never
// throws on a plugin's failure (one part failing leaves jarvis without it, as before): it logs "<id> unavailable: <reason>" and goes on.
// It does not touch the remote allowlist: remotePolicy is read back for tests and status only.
const { validateManifest } = require('./manifest');

function createPluginHost({ ctx, log = () => {} } = {}) {
  const plugins = [];
  const safe = (id, what, fn, fallback) => { try { return fn(); } catch (err) { log(`${id} ${what}: ${err?.message || err}`); return fallback; } };

  return {
    use(manifest) {
      const problems = validateManifest(manifest);
      if (problems.length) throw new Error(`plugin ${manifest?.id ?? '?'}: ${problems.join('; ')}`);
      if (plugins.some(p => p.id === manifest.id)) throw new Error(`plugin ${manifest.id} is already listed`);
      for (const p of plugins) {
        for (const g of manifest.groups || []) if (p.groups?.includes(g)) throw new Error(`plugin ${manifest.id}: group ${g} already belongs to ${p.id}`);
        for (const t of manifest.tools || []) if (p.tools?.includes(t)) throw new Error(`plugin ${manifest.id}: tool ${t} already belongs to ${p.id}`);
      }
      plugins.push(manifest);
      return this;
    },
    list: () => plugins.map(p => p.id),
    get: id => plugins.find(p => p.id === id) || null,
    create() { for (const p of plugins) if (p.create) safe(p.id, 'unavailable', () => p.create(ctx)); },
    start() { for (const p of plugins) if (p.start) safe(p.id, 'start failed', () => p.start(ctx)); },
    catalogDeps() { return Object.assign({}, ...plugins.map(p => (p.catalog ? safe(p.id, 'catalog failed', () => p.catalog(ctx), {}) : {}))); },
    bridgeParams() { return Object.fromEntries(plugins.filter(p => p.routes).map(p => [p.routes.bridge, safe(p.id, 'route failed', () => p.routes.build(ctx), null)])); },
    bootStages() { return plugins.filter(p => p.bootStage).map(p => ({ stage: p.bootStage.stage, run: () => p.bootStage.run(ctx) })); },
    stops() { return plugins.filter(p => p.stop).map(p => () => p.stop(ctx)); },
    health() { return Object.fromEntries(plugins.filter(p => p.health).map(p => [p.id, safe(p.id, 'health failed', () => p.health(ctx), null)])); },
    remotePolicy() { return Object.fromEntries(plugins.filter(p => p.remotePolicy).map(p => [p.id, [...p.remotePolicy]])); },
  };
}

module.exports = { createPluginHost };
