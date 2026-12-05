// "Start with Windows": one startup path only. If the "JARVIS AI Core" scheduled task
// exists (Task Scheduler starts it at sign-in, independent of any terminal or IDE), the
// task is the path: enable/disable it, make it start tray-only, and remove our Run entry.
// Without the task we use the Windows login item (HKCU Run).
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { loginItem } = require('../core/boot');

const TASK = 'JARVIS AI Core';
// async: up to four schtasks/reg calls (30-40 ms each here) must not freeze the main process, where the mic frames and the UI run
const execFileP = promisify(execFile);
const run = async (cmd, args) => (await execFileP(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 8000 })).stdout;

function createStartup({ exec = run, setLoginItem, execPath, appPath, packaged }) {
  async function taskExists() {
    try { await exec('schtasks', ['/Query', '/TN', TASK]); return true; } catch { return false; }
  }
  async function taskArgs() {
    try {
      const xml = await exec('schtasks', ['/Query', '/TN', TASK, '/XML']);
      const m = /<Arguments>([\s\S]*?)<\/Arguments>/.exec(xml);
      return m ? m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&') : '';
    } catch { return ''; }
  }

  async function apply(enabled) {
    if (await taskExists()) {
      try {
        await exec('schtasks', ['/Change', '/TN', TASK, enabled ? '/ENABLE' : '/DISABLE']);
        if (enabled && !/--hidden/.test(await taskArgs())) {
          const app = packaged ? '' : ` "${appPath}"`;
          await exec('schtasks', ['/Change', '/TN', TASK, '/TR', `"${execPath}"${app} --hidden`]);
        }
        setLoginItem({ ...loginItem({ enabled: false, execPath, appPath, packaged }) }); // no second Run entry
        // Electron leaves its value behind in some cases; delete it explicitly (missing value is fine)
        let note;
        try { await exec('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'jarvis.core', '/f']); } catch (err) {
          const msg = String(err.stderr || err.message || err).trim();
          if (!/unable to find/i.test(msg)) note = `Run entry not removed: ${msg}`;
        }
        return { via: 'task', enabled, note };
      } catch (err) {
        setLoginItem(loginItem({ enabled, execPath, appPath, packaged }));
        return { via: 'login item', enabled, note: `task not changed: ${String(err.message || err).trim()}` };
      }
    }
    setLoginItem(loginItem({ enabled, execPath, appPath, packaged }));
    return { via: 'login item', enabled };
  }

  return { apply, taskExists };
}

module.exports = { createStartup, TASK };
