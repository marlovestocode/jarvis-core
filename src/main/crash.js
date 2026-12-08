// Last-resort process handlers. An uncaught exception leaves the process in an unknown state, so it is logged
// (with the stack), cleanup is attempted once, and the process exits non-zero: a crash is never hidden.
// A second exception while shutting down is only logged, never re-enters shutdown.
// With `relaunch`, a crash also restarts the app (tray only). Recent crash times ride along in the relaunch
// args (--crash-times=), so a crash loop stops after 3 relaunches in 10 minutes without any stored state;
// a fresh start (logon, manual) has no --crash-times, so the count starts over.
const CRASH_ARG = '--crash-times=';
const WINDOW_MS = 10 * 60 * 1000;
const MAX_RELAUNCHES = 3;

function relaunchArgs(argv, now) {
  const prior = argv.filter(a => a.startsWith(CRASH_ARG))
    .flatMap(a => a.slice(CRASH_ARG.length).split(','))
    .map(Number)
    .filter(t => Number.isFinite(t) && now - t < WINDOW_MS);
  if (prior.length >= MAX_RELAUNCHES) return { args: null, count: prior.length };
  const args = argv.slice(1).filter(a => !a.startsWith(CRASH_ARG));
  if (!args.includes('--hidden')) args.push('--hidden');
  args.push(CRASH_ARG + [...prior, now].join(','));
  return { args, count: prior.length + 1 };
}

function installCrashHandlers({ log: rawLog, flush, exit, relaunch, proc = process, argv = proc.argv, now = Date.now }) {
  let crashing = false;
  const log = (...a) => { try { rawLog(...a); } catch { /* a broken log (EPIPE) must not stop the exit */ } };
  proc.on('unhandledRejection', err => log('unhandled rejection:', err?.stack || String(err)));
  proc.on('uncaughtException', err => {
    log('uncaught exception:', err?.stack || String(err));
    if (crashing) return;
    crashing = true;
    if (relaunch) {
      try {
        const { args, count } = relaunchArgs(argv || [], now());
        if (args) { relaunch(args); log(`relaunching after crash (${count} of ${MAX_RELAUNCHES} in 10 min)`); }
        else log(`crash loop: ${count} crashes in 10 min, not relaunching`);
      } catch (e) { log('relaunch failed:', e?.message || String(e)); }
    }
    try { flush(); } catch (e) { log('flush failed:', e?.message || String(e)); }
    exit(1);
  });
}

module.exports = { installCrashHandlers };
