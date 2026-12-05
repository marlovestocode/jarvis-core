'use strict';
// The services around the core that main.js builds from Windows hosts, sockets and Electron, built here over test doubles. Everything
// that is plain JavaScript in main.js is the same code here (fetcher, web, kiwix, lists, timers, confirm, play log, lyrics, the YouTube
// Music client, playlists); only what it talks to is replaced:
//   network            deniedFetch / a denied transport for every dependency that takes one (the web service: a request that fails at once and leaves no timer, kiwix); the fetcher gets ./fixture-fetch.js,
//                      which answers the weather services from the recorded fixtures and rejects everything else like deniedFetch
//   media host         ./hosts.fakeMediaHost(setup.media) behind the real createMediaService
//   PC host            test/helpers/fake-pc-host over a files sandbox (setup.files) in the run's data dir
//   YouTube Music link a link that is never connected (the extension is a Chrome socket)
//   timers             the real store and scheduler on <data>/timers.json, with no clock (nothing fires; the eval does not wait for alarms)
//   self, analytics, vision, getStatus  the stubs of test/helpers/tool-deps.js (no Electron, no screen)
//   localBridges       the stub of test/helpers/tool-deps.js: it serves the globe fixtures (flights, ships, world), so the globe tools answer offline
const path = require('node:path');
const { toolDeps } = require('../../../test/helpers/tool-deps');
const { createFakePcHost } = require('../../../test/helpers/fake-pc-host');
const { createPolicy } = require('../../../src/core/net/policy');
const { createFetcher } = require('../../../src/core/net/fetcher');
const { createPublicFetch } = require('../../../src/core/net/public-fetch');
const { createWebAudit } = require('../../../src/core/web/audit');
const { createWeb } = require('../../../src/core/web/service');
const { createKiwix } = require('../../../src/core/knowledge/kiwix');
const { createHomeWatch } = require('../../../src/core/knowledge/weather-watch');
const { createMediaService } = require('../../../src/core/media/service');
const { createYtMusic } = require('../../../src/core/media/ytmusic');
const { createYtPlaylists } = require('../../../src/core/media/ytplaylists');
const { createLyrics } = require('../../../src/core/lyrics/service');
const { createPlayLog } = require('../../../src/core/music/log');
const { createTimerStore } = require('../../../src/core/timers/store');
const { createScheduler } = require('../../../src/core/timers/scheduler');
const { createConfirm } = require('../../../src/core/pc/confirm');
const { createActionLog } = require('../../../src/core/pc/actions-log');
const { createTokens } = require('../../../src/core/routines/close-tool');
const { createListStore } = require('../../../src/core/lists/store');
const { deniedFetch, deniedSync, deniedRequest, fakeMediaHost, filesSandbox } = require('./hosts');
const { fixtureFetch } = require('./fixture-fetch');

// hooks.tasks is filled in once the task runner exists: a task step waiting on a yes/no hears the outcome (main.js: ctx.confirm)
function buildWorld({ dataDir, bus, getConfig, setup = {}, log = () => {}, hooks = {} }) {
  const base = toolDeps();   // its own stubs (self, analytics, vision, getStatus, applySettings); its temp dir stays empty and is removed by cleanup()
  const sandbox = filesSandbox(dataDir, setup.files);
  const pcHost = createFakePcHost({ binDir: sandbox.binDir });
  const actionLog = createActionLog({ file: path.join(dataDir, 'actions.log'), log });
  const confirm = createConfirm({ actionLog, onResolved: r => hooks.tasks?.onConfirmResolved(r), onReasked: r => hooks.tasks?.onConfirmReasked(r) });
  const pc = { host: pcHost, getAllowlist: async () => [], roots: sandbox.roots, confirm, actionLog };

  const fetcher = createFetcher({ policy: createPolicy(getConfig), fetch: fixtureFetch, bus, cacheDir: path.join(dataDir, 'cache') });
  const webAudit = createWebAudit({ file: path.join(dataDir, 'web-activity.jsonl'), bus, log });
  const web = createWeb({ publicFetch: createPublicFetch({ request: deniedRequest, lookup: deniedSync }), audit: webAudit, getConfig });
  const kiwix = createKiwix({ exe: path.join(dataDir, 'no-kiwix.exe'), zimDir: () => path.join(dataDir, 'no-zim'), spawn: deniedSync, fetch: deniedFetch, exists: () => false, log });
  const homeWatch = createHomeWatch({ fetcher, getConfig, bus });

  const mediaHost = fakeMediaHost(setup.media);
  // short polls and a short timeout: the fake host answers at once, and the service's own timeout timer must not outlive the run by long
  const media = createMediaService({ request: (cmd, args) => mediaHost.request(cmd, args), keys: undefined, timeoutMs: 150, verifyMs: 120, pollMs: 5, log });
  const ytmLink = { connected: false, request: async () => { throw new Error('the YouTube Music extension is not connected'); }, onChange: () => {} };
  const ytm = createYtMusic({ link: ytmLink, resume: async () => false });
  const ytPlaylists = createYtPlaylists({ link: ytmLink, ytm, getConfig, file: path.join(dataDir, 'cache', 'ytm-library.json'), journalFile: path.join(dataDir, 'ytm-undo.json'), log });
  const lyrics = createLyrics({ fetcher, ytm, media, getToken: () => null, log });
  const playLog = createPlayLog({ file: path.join(dataDir, 'music-plays.jsonl'), getConfig, log });

  const timerStore = createTimerStore({ file: path.join(dataDir, 'timers.json'), log });
  const scheduler = createScheduler({ store: timerStore, bus, setTimer: () => 1, clearTimer: () => {}, log });
  const lists = createListStore({ file: path.join(dataDir, 'lists.json'), log });
  const routineTokens = createTokens();
  const self = { getChecks: () => [], about: () => ({ version: '0.0.0', startedAt: 0, dataDir }), logFile: path.join(dataDir, 'jarvis.log'), dataDir };

  return {
    fetcher, web, kiwix, homeWatch, pc, pcHost, mediaHost, media, ytmLink, ytm, ytPlaylists, lyrics, playLog, scheduler, timerStore, lists, confirm, actionLog, routineTokens, self,
    analytics: base.analytics, vision: base.vision, getStatus: base.getStatus, applySettings: base.applySettings, browserLink: base.browserLink, localBridges: base.localBridges, fetch: deniedFetch,
    cleanup() { try { require('node:fs').rmSync(base.self.dataDir, { recursive: true, force: true }); } catch { /* temp dir already gone */ } },
  };
}

module.exports = { buildWorld };
