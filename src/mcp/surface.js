'use strict';
// The one table of what an outside MCP client may reach: eight globe tool names and nothing else (spec sections 1 and 2).
// The MCP process and core's route both check a name here BEFORE anything runs, so a name outside the table is refused even if core has a tool
// of that name. Nothing is exposed because it sits in a skill group: a later tool (drawing, summary, tours) joins by adding a row and a test.
//   tier       read: on with mcp.enabled. action: also needs mcp.globeActions (it changes what the user sees on the wallpaper).
//   untrusted  the answer quotes outside text (callsigns, ship names, places, headlines); core's SOURCE DATA wrapper is kept in the result.

/** @typedef {{ name: string, title: string, tier: 'read' | 'action', untrusted: boolean }} SurfaceRow */

/** @type {readonly SurfaceRow[]} */
const SURFACE = Object.freeze([
  { name: 'globe_count', title: 'Count things on the globe', tier: 'read', untrusted: true },
  { name: 'globe_list', title: 'List things on the globe', tier: 'read', untrusted: true },
  { name: 'globe_followup', title: 'Refine the last globe list', tier: 'read', untrusted: true },
  { name: 'globe_whats_this', title: 'What is selected on the globe', tier: 'read', untrusted: true },
  { name: 'globe_launches', title: 'Rocket launches', tier: 'read', untrusted: true },
  { name: 'globe_focus', title: 'Move the globe to a place', tier: 'action', untrusted: false },
  { name: 'globe_track', title: 'Follow a plane, ship or satellite', tier: 'action', untrusted: false },
  { name: 'globe_filter_flights', title: 'Show only some planes', tier: 'action', untrusted: false },
].map(row => Object.freeze(row)));

const TOOL_NAMES = Object.freeze(SURFACE.map(row => row.name));

// Map.get on a string: '__proto__', 'constructor' and 'toString' are unknown, and so is anything that is not a string
const BY_NAME = new Map(SURFACE.map(row => [row.name, row]));

/** @param {unknown} name @returns {SurfaceRow | null} */
function surfaceTool(name) {
  return typeof name === 'string' ? BY_NAME.get(name) || null : null;
}

module.exports = { SURFACE, TOOL_NAMES, surfaceTool };
