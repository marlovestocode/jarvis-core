'use strict';
// The remote and guest allowlists stay HAND-KEPT (a vault constraint; deriving them from contracts was deferred by the user).
// This test only checks they are consistent with the real catalog and with each tool's contract. It never changes a list.
// Read-only copies come from the registry (REMOTE_TOOL_NAMES, PHONE_ONLY_NAMES, GUEST_TOOL_NAMES, GUEST_TOOL_ARGS); the real tools come from the same
// catalog the app builds (test/helpers/tool-deps.js stubs the host dependencies), so no main.js boot is needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { REMOTE_TOOL_NAMES, PHONE_ONLY_NAMES, GUEST_TOOL_NAMES, GUEST_TOOL_ARGS } = require('../src/core/tools/registry');
const { toolContract } = require('../src/core/skills/toolcards');
const { toolDeps } = require('./helpers/tool-deps');
const { createTaskTools } = require('../src/core/tools/tasks');
const { loadGroups, buildCatalog } = require('../src/core/skills');

const d = toolDeps(); d.tasks = createTaskTools({ runner: {} });
const real = new Map(buildCatalog(loadGroups(d)).groups.flatMap(g => g.tools).map(t => [t.name, t]));

// Allowed tools whose contract says write/external, each on purpose or by a missing declaration. The lists below pin today's state, so a
// NEW write-effect tool added to an allowlist fails this test and has to be named here with a reason.
const REMOTE_WRITE_ON_PURPOSE = {
  list_add: "writes the owner's own jarvis lists; chosen in D34 (the user's lists are allowed over chat)",
  list_remove: "writes the owner's own jarvis lists; chosen in D34",
  set_reminder: "the owner's own reminders from the phone; owner-approved 2026-12-05 (a reminder also reaches the phone when it fires)",
  cancel_timer: "cancels the owner's own timers, alarms and reminders from the phone; owner-approved 2026-12-05",
  list_add_usual: "puts the owner's own usual items on the owner's own list; owner-approved 2026-12-05",
  price_record: "records a price the owner says into the owner's own price book; owner-approved 2026-12-05",
  trip_plan: "plans the owner's own drive from the phone (the current plan in trips.json); owner-approved 2026-12-05",
  trip_cancel: "cancels the owner's own planned drive from the phone; owner-approved 2026-12-05",
  vehicle_set: "sets the owner's own car (EPA MPG and tank lookup) from the paired phone only, never Discord; owner-approved 2026-12-06",
  more_skills: 'loads a skill group for this turn only; changes no state outside the turn',
  task_run: "agent mode, paired phone only (PHONE_ONLY): saves the plan as a held task that runs only after the owner taps Approve; its steps run under this same list. Added 2026-12-08 in the agent-mode PR, for the owner's review",
  task_control: "agent mode, paired phone only: status, pause, cancel, replan; a held task is never started by it (runner resume refuses a tainted turn). Added 2026-12-08 for the owner's review",
};
// declared nothing, so toolContract fails closed to 'write' although the tool only reads (a contract gap, not an allowlist error)
const UNDECLARED_READS = ['web_open', 'memory_list', 'self_config', 'connectivity_status'];

test('the lists have no duplicates and are read-only copies', () => {
  assert.equal(new Set(REMOTE_TOOL_NAMES).size, REMOTE_TOOL_NAMES.length);
  assert.equal(new Set(GUEST_TOOL_NAMES).size, GUEST_TOOL_NAMES.length);
  assert.ok(Object.isFrozen(REMOTE_TOOL_NAMES) && Object.isFrozen(GUEST_TOOL_NAMES) && Object.isFrozen(GUEST_TOOL_ARGS));
  assert.throws(() => { 'use strict'; REMOTE_TOOL_NAMES.push('x'); });
});

test('every remote and guest name is a real registered tool', () => {
  for (const n of REMOTE_TOOL_NAMES) assert.ok(real.has(n), `remote list names ${n}, which is not a registered tool`);
  for (const n of GUEST_TOOL_NAMES) assert.ok(real.has(n), `guest list names ${n}, which is not a registered tool`);
});

test('the guest list is inside the remote list except for what a guest alone may do', () => {
  // a guest is the stricter tier: anything a guest may run, the owner's remote chat may run too
  for (const n of GUEST_TOOL_NAMES) assert.ok(REMOTE_TOOL_NAMES.includes(n), `${n} is guest-allowed but not remote-allowed`);
});

test('no confirm-risk or needsClean tool is on either list', () => {
  for (const [label, names] of [['remote', REMOTE_TOOL_NAMES], ['guest', GUEST_TOOL_NAMES]]) {
    for (const n of names) {
      const t = real.get(n);
      assert.notEqual(t.risk, 'confirm', `${n} is risk:confirm but on the ${label} list`);
      // the one exception: PHONE_ONLY tools, which run only on the paired phone's own turn that read nothing from outside (registry phoneClean)
      if (!(label === 'remote' && PHONE_ONLY_NAMES.includes(n))) assert.notEqual(t.needsClean, true, `${n} needs a clean turn but is on the ${label} list (a ${label} turn is tainted)`);
    }
  }
});

test('write or external tools on the remote list are exactly the named, reasoned ones', () => {
  const writers = REMOTE_TOOL_NAMES.filter(n => toolContract(real.get(n)).effect !== 'read');
  const known = new Set([...Object.keys(REMOTE_WRITE_ON_PURPOSE), ...UNDECLARED_READS]);
  for (const n of writers) assert.ok(known.has(n), `${n} is write/external and on the remote list with no reason recorded here: ask the user, then name it`);
  for (const n of Object.keys(REMOTE_WRITE_ON_PURPOSE)) assert.ok(writers.includes(n), `${n} is no longer a write tool: drop it from REMOTE_WRITE_ON_PURPOSE`);
  assert.equal(external(REMOTE_TOOL_NAMES).length, 0, 'no external-effect tool is on the remote list');
});

test('write or external tools on the guest list are only the undeclared reads and the group loader', () => {
  const writers = GUEST_TOOL_NAMES.filter(n => toolContract(real.get(n)).effect !== 'read');
  for (const n of writers) assert.ok(n === 'more_skills' || UNDECLARED_READS.includes(n), `${n} is write/external and on the guest list`);
  assert.equal(external(GUEST_TOOL_NAMES).length, 0);
});

test('a guest-list argument rule names a real parameter of that tool', () => {
  for (const [name, arg] of Object.entries(GUEST_TOOL_ARGS)) {
    if (arg === null) continue;
    assert.ok(real.get(name).params?.properties?.[arg], `${name} requires the guest to give "${arg}", which is not a parameter`);
  }
});

function external(names) { return names.filter(n => toolContract(real.get(n)).effect === 'external'); }

test('tools that only read declare it: web_open, memory_list, self_config, connectivity_status', () => {
  for (const n of UNDECLARED_READS) assert.equal(real.get(n).effect, 'read', `${n} should declare effect: 'read'`);
});
