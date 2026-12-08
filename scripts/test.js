#!/usr/bin/env node
// Runs the test suite with %TEMP% pointed at one folder per run, then deletes that folder.
// The tests make hundreds of fs.mkdtempSync(os.tmpdir()) folders (jarvis-ctl-, jact-, jsf-, ...) and never remove them;
// a full run used to leave them all in the user's real %TEMP% (29 GB, ~766,000 items before the 2026-12-02 cleanup).
// It also sweeps, from the real %TEMP%, run folders and test-prefixed leftovers older than a day (from crashed runs, or from
// `node --test <file>` runs that did not go through this script). Anything younger is left alone: another run may own it.
//   npm test                        the whole suite
//   npm test -- test/foo.test.js    some files; other arguments go to `node --test` as they are
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const RUN_PREFIX = 'jarvis-test-';
const STALE_MS = 24 * 60 * 60 * 1000;

// the mkdtemp prefixes the tests use, read from the test files so a new test needs no list update
function testPrefixes() {
  const out = new Set();
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) {
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/mkdtempSync\(\s*path\.join\(\s*os\.tmpdir\(\),\s*['"`]([A-Za-z][\w.-]{2,}-)['"`]/g)) out.add(m[1]);
      }
    }
  };
  walk(path.join(ROOT, 'test'));
  // generic ones (gen-, tasks-, shadow-) could match another program's folder, so the sweep leaves them to the per-run folder
  return [...out].filter(p => /^(j|sm-|stockman-|trips-|eval-)/.test(p));
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// mkdtemp adds exactly six characters; only names of that exact shape are touched
function sweep(tmp, now = Date.now()) {
  const shapes = [RUN_PREFIX, ...testPrefixes()].map(p => new RegExp(`^${escape(p)}[A-Za-z0-9]{6}$`));
  let removed = 0;
  let names;
  try { names = fs.readdirSync(tmp); } catch { return 0; }
  for (const name of names) {
    if (!shapes.some(re => re.test(name))) continue;
    const p = path.join(tmp, name);
    try {
      const st = fs.lstatSync(p);
      if (!st.isDirectory() || now - st.mtimeMs < STALE_MS) continue;
      fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      removed++;
    } catch { /* locked or gone: the next run tries again */ }
  }
  return removed;
}

function main(args = process.argv.slice(2)) {
  const realTmp = os.tmpdir();
  const swept = sweep(realTmp);
  if (swept) console.log(`[test] removed ${swept} stale test folder(s) from ${realTmp}`);
  const runTmp = fs.mkdtempSync(path.join(realTmp, RUN_PREFIX));
  const hasFiles = args.some(a => /\.[cm]?js$/.test(a) || a.includes('*'));
  const nodeArgs = ['--test', ...args, ...(hasFiles ? [] : ['test/**/*.test.js'])];
  const env = { ...process.env, TEMP: runTmp, TMP: runTmp, TMPDIR: runTmp };
  const kid = spawn(process.execPath, nodeArgs, { cwd: ROOT, env, stdio: 'inherit' });
  // Ctrl+C reaches the child too; stay alive until it exits so the folder still gets removed
  const ignore = () => {};
  process.on('SIGINT', ignore);
  process.on('SIGTERM', ignore);
  kid.on('exit', (code, signal) => {
    try { fs.rmSync(runTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (err) { console.error(`[test] could not remove ${runTmp}: ${err.message} (the next run sweeps it after a day)`); }
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

if (require.main === module) main();
module.exports = { sweep, testPrefixes };
