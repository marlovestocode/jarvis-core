'use strict';
// The link file (spec section 3): core writes `%APPDATA%\jarvis-core\mcp-link.json` = { v: 1, port, token } while MCP is on, and the MCP process
// reads it at every call. The port comes from here, never from scanning a port range, so a program that bound another port never gets the token.
// This file locates, checks, writes and removes it. The token is made by core at each start (src/mcp/route.js) and is never logged.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LINK_FILE = 'mcp-link.json';

/** The data folder core uses: JARVIS_DATA_DIR overrides it (as for every core file), else %APPDATA%\jarvis-core. */
function dataDir(env = process.env) {
  return env.JARVIS_DATA_DIR || path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'jarvis-core');
}

function linkPath(env = process.env) { return path.join(dataDir(env), LINK_FILE); }

/** @param {string} text the file's content @returns {{ port: number, token: string } | null} null for anything that is not a v1 link */
function parseLink(text) {
  let j;
  try { j = JSON.parse(String(text)); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.v !== 1) return null;
  if (!Number.isInteger(j.port) || j.port < 1 || j.port > 65535) return null;
  if (typeof j.token !== 'string' || !/^[0-9a-f]{64}$/.test(j.token)) return null;
  return { port: j.port, token: j.token };
}

/** Writes { v: 1, port, token } to a temp file, then renames it over the link file, so a reader never sees half of it. Throws on failure. */
function writeLink(dir, { port, token }) {
  const file = path.join(dir, LINK_FILE), tmp = path.join(dir, LINK_FILE + '.tmp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, port, token }), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Best effort: a missing file is fine. */
function removeLink(dir) {
  for (const f of [LINK_FILE, LINK_FILE + '.tmp']) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch { /* quitting */ } }
}

module.exports = { LINK_FILE, dataDir, linkPath, parseLink, writeLink, removeLink };
