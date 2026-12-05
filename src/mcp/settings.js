'use strict';
// The three MCP switches (spec section 7), in their OWN file, `mcp.json` in core's data folder, so config.js and its schema are not touched:
//   { "enabled": false, "globeActions": false, "nearMe": false }
// All three are false unless the file says exactly `true`. A missing, empty, unreadable or non-object file means all false. The file is read at
// EVERY call (a few hundred bytes), so a change applies to the next call without a restart. It is not shown by self_config or the Settings page.
const nodeFs = require('node:fs');
const path = require('node:path');

const SETTINGS_FILE = 'mcp.json';
const KEYS = Object.freeze(['enabled', 'globeActions', 'nearMe']);

/** @param {{ dir: string, fs?: typeof nodeFs }} o */
function createSettings({ dir, fs = nodeFs }) {
  const file = path.join(dir, SETTINGS_FILE);
  function read() {
    const out = { enabled: false, globeActions: false, nearMe: false };
    let j;
    try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return out; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return out;
    for (const k of KEYS) out[k] = Object.hasOwn(j, k) && j[k] === true;
    return out;
  }
  return { read, file };
}

module.exports = { createSettings, SETTINGS_FILE };
