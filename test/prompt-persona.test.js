// The persona block (docs/jarvis-prompt-rules.md, "Persona"): every prompt shape carries it, with every dialect.
// Synthetic user data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { systemPrompt } = require('../src/core/brain/prompt');
const { resolve, list } = require('../src/core/voice/dialect');

const user = { name: 'Sam', city: 'Springfield', units: 'F' };
const shapes = [
  ['text', { source: 'text', user }], ['voice', { source: 'voice', user }],
  ['brief text', { source: 'text', user, brief: true }], ['brief voice', { source: 'voice', user, brief: true }],
];

test('persona: every prompt shape says not to restate the place or context from the last turns', () => {
  for (const [name, o] of shapes) {
    const p = systemPrompt(o);
    assert.match(p, /Continuity:/, name);
    assert.match(p, /never restate the place, time or subject/i, name);
    assert.match(p, /place only if new or not home/i, name);
  }
});

test('persona: length matches the question and wit is earned, never on failure or stress', () => {
  for (const [name, o] of shapes) {
    const p = systemPrompt(o);
    assert.match(p, /Wit:/, name);
    assert.match(p, /never on a failure, stress, health, money or safety/i, name);
    assert.match(p, /their own J\.A\.R\.V\.I\.S\./, name);
  }
  const full = systemPrompt({ source: 'text', user });
  assert.match(full, /One line for quick questions; more for how, why/);
  assert.match(full, /one clause for what a result implies/);
});

test('persona: holds with every dialect, and a guest prompt gets no owner details from it', () => {
  for (const { id } of list()) assert.match(systemPrompt({ user, dialect: resolve({ dialect: id }) }), /Continuity:/, id);
  const g = systemPrompt({ user, guest: true });
  assert.match(g, /Continuity:/);
  assert.doesNotMatch(g, /Sam|Springfield/);
});
