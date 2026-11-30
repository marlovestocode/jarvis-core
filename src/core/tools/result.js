'use strict';
// The ToolResult envelope (blueprint T7): one `status` on every tool result, so a caller no longer reads it out of the text.
// Additive: toResult keeps ok, text and every flag; it only adds `status`. Rules, first match wins:
//   unknown: true            -> 'unknown'        timed out and may already have run
//   text starts NEEDS_OK     -> 'needs_confirm'  a confirm tool proposed instead of acting
//   ok is false, or /^error/ -> 'error'
//   guard.softFail(text)     -> 'soft_fail'      the tool ran and said it did nothing ("Could not find...")
//   otherwise                -> 'ok'
const { softFail, NEEDS_OK } = require('../brain/guard');

/** @typedef {import('../types/tools').ToolResult} ToolResult */
/** @typedef {import('../types/tools').ToolStatus} ToolStatus */

const STATUSES = Object.freeze(['ok', 'soft_fail', 'error', 'needs_confirm', 'unknown']);

/** @param {{ ok?: boolean, text?: any, unknown?: boolean }} r @returns {ToolStatus} */
function classify(r) {
  const text = String(r?.text ?? '');
  if (r?.unknown === true) return 'unknown';
  if (text.startsWith(NEEDS_OK)) return 'needs_confirm';
  if (r?.ok === false || /^\s*error/i.test(text)) return 'error';
  if (softFail(text)) return 'soft_fail';
  return 'ok';
}

// a legacy string or { ok, text, ... } -> ToolResult with a status. A result that already has a valid status keeps it. Never mutates.
/** @param {string | Partial<ToolResult> | null | undefined} legacy @returns {ToolResult} */
function toResult(legacy) {
  if (legacy && typeof legacy === 'object') {
    if (STATUSES.includes(/** @type {any} */ (legacy).status)) return /** @type {ToolResult} */ (legacy);
    return /** @type {ToolResult} */ ({ ...legacy, status: classify(legacy) });   // ok, text and flags are never touched
  }
  const text = String(legacy ?? '');
  const status = classify({ text });
  return { ok: status !== 'error', text, status };
}

module.exports = { STATUSES, classify, toResult };
