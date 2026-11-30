'use strict';
// jarvis watchdog: starts jarvis again if its main process is gone. It runs OUTSIDE jarvis (a Windows scheduled task, every 5 minutes, see
// install-watchdog.ps1), because nothing inside a dead jarvis can restart it. It only ever starts the user's own existing task "JARVIS AI Core"
// (the same task that starts jarvis at sign-in), so jarvis comes up in the user's session with the user's environment, including the Alpaca
// paper keys (CL-0076). It never kills, never edits config, never touches StockMan or the broker.
//   Pause it before quitting jarvis on purpose:  create the file  %APPDATA%\jarvis-core\watchdog.pause  (delete it to resume).
//   Limit: at most MAX_PER_HOUR restarts an hour, so a jarvis that dies at once is not restarted in a loop (it logs and gives up until the hour is over).
//   It detects a dead process, not a hung one.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const TASK = 'JARVIS AI Core';
const MAX_PER_HOUR = 3, HOUR = 3600000;

// pure: what to do now. history = timestamps (ms) of earlier restarts by this script.
function decide({ running, paused = false, history = [], now = Date.now(), maxPerHour = MAX_PER_HOUR } = {}) {
  if (running) return { action: 'none', reason: 'running' };
  if (paused) return { action: 'none', reason: 'paused' };
  const recent = history.filter(t => now - t < HOUR);
  if (recent.length >= maxPerHour) return { action: 'none', reason: `gave up: ${recent.length} restarts in the last hour`, history: recent };
  return { action: 'start', reason: 'not running', history: [...recent, now] };
}

// pure: is one of these command lines jarvis's own main process? (the helper processes carry --type=...)
function isMainProcess(commandLine, appDir) {
  const c = String(commandLine || '').toLowerCase();
  return c.includes(String(appDir).toLowerCase()) && c.includes('--hidden') && !c.includes('--type=');
}

function listElectronCommandLines() {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Select-Object -ExpandProperty CommandLine"], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  return out.split(/\r?\n/).filter(Boolean);
}

function main({ appDir = path.join(os.homedir(), 'Projects', 'Apps', 'jarvis-core'), dataDir = path.join(process.env.APPDATA || '', 'jarvis-core'),
  now = Date.now(), list = listElectronCommandLines, startTask = () => execFileSync('schtasks.exe', ['/run', '/tn', TASK], { encoding: 'utf8', timeout: 30000, windowsHide: true }) } = {}) {
  const stateFile = path.join(dataDir, 'watchdog-state.json'), logFile = path.join(dataDir, 'watchdog.log'), pauseFile = path.join(dataDir, 'watchdog.pause');
  const log = msg => { try { fs.appendFileSync(logFile, `${new Date(now).toISOString()} ${msg}\n`); } catch { /* best effort */ } };
  let history = [];
  try { history = JSON.parse(fs.readFileSync(stateFile, 'utf8')).history || []; } catch { /* first run */ }
  let running;
  try { running = list().some(c => isMainProcess(c, appDir)); } catch (err) { log(`could not list processes: ${String(err.message).slice(0, 160)}`); return { action: 'none', reason: 'list failed' }; }
  const d = decide({ running, paused: fs.existsSync(pauseFile), history, now });
  if (d.action === 'start') {
    try { startTask(); log(`jarvis was not running; started the task "${TASK}"`); } catch (err) { log(`could not start the task: ${String(err.message).slice(0, 160)}`); return { ...d, action: 'failed' }; }
    try { fs.writeFileSync(stateFile, JSON.stringify({ history: d.history })); } catch { /* best effort */ }
  } else if (d.reason !== 'running' && d.reason !== 'paused') log(d.reason);
  return d;
}

if (require.main === module) { const r = main(); process.exitCode = r.action === 'failed' ? 1 : 0; }

module.exports = { decide, isMainProcess, main, TASK, MAX_PER_HOUR };
