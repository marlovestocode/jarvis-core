// The only bridge between renderer and main. Channels are ai:*.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarvis', {
  send: text => ipcRenderer.invoke('ai:send', String(text)),
  stop: () => ipcRenderer.invoke('ai:stop'),
  newChat: () => ipcRenderer.invoke('ai:new'),
  openChat: id => ipcRenderer.invoke('ai:open', String(id)),
  current: () => ipcRenderer.invoke('ai:current'),
  clear: () => ipcRenderer.invoke('ai:clear'),
  retry: () => ipcRenderer.invoke('ai:retry'),
  list: () => ipcRenderer.invoke('ai:list'),
  hide: () => ipcRenderer.invoke('ai:hide'),
  escape: () => ipcRenderer.invoke('ai:escape'),
  copy: text => ipcRenderer.invoke('ai:copy', String(text)),
  openSettings: () => ipcRenderer.invoke('ai:settings'),
  voice: () => ipcRenderer.invoke('ai:voice'),
  status: () => ipcRenderer.invoke('ai:status'),
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    health: () => ipcRenderer.invoke('settings:health'),
    phone: {
      status: () => ipcRenderer.invoke('phone:status'),
      enable: on => ipcRenderer.invoke('phone:enable', on === true),
      code: (o = {}) => ipcRenderer.invoke('phone:code', o && o.role === 'resident' ? { role: 'resident', name: String(o.name || 'Mom').slice(0, 24) } : {}),
      unpair: id => ipcRenderer.invoke('phone:unpair', String(id)),
      unblock: key => ipcRenderer.invoke('phone:unblock', String(key)),
      panic: () => ipcRenderer.invoke('phone:panic'),
      resume: () => ipcRenderer.invoke('phone:resume'),
      notifyUnlock: on => ipcRenderer.invoke('phone:notifyUnlock', on === true),
      push: on => ipcRenderer.invoke('phone:push', on === true),
      testPush: () => ipcRenderer.invoke('phone:testPush'),
    },
    set: patch => ipcRenderer.invoke('settings:set', patch),
    capture: on => ipcRenderer.invoke('settings:capture', !!on),
    places: query => ipcRenderer.invoke('settings:places', String(query)),
    close: () => ipcRenderer.invoke('settings:close'),
    speakerStatus: () => ipcRenderer.invoke('speaker:status'),
    speakerPhrases: () => ipcRenderer.invoke('speaker:phrases'),
    speakerRecord: () => ipcRenderer.invoke('speaker:record'),
    speakerFinish: opts => ipcRenderer.invoke('speaker:finish', opts),
    speakerCancel: () => ipcRenderer.invoke('speaker:cancel'),
    speakerEnroll: opts => ipcRenderer.invoke('speaker:enroll', opts),
    speakerRemove: id => ipcRenderer.invoke('speaker:remove', id),
    speakerClear: () => ipcRenderer.invoke('speaker:clear'),
    routines: {
      list: () => ipcRenderer.invoke('routines:list'),
      save: routine => ipcRenderer.invoke('routines:save', routine),
      remove: name => ipcRenderer.invoke('routines:remove', String(name)),
    },
    memory: {
      list: q => ipcRenderer.invoke('memory:list', q),
      edit: p => ipcRenderer.invoke('memory:edit', p),
      remove: id => ipcRenderer.invoke('memory:delete', { id }),
      approve: (ids, text) => ipcRenderer.invoke('memory:approve', text === undefined ? { ids } : { ids, text }),
      reject: ids => ipcRenderer.invoke('memory:reject', { ids }),
      wipe: confirm => ipcRenderer.invoke('memory:wipe', { confirm }),
      neighbors: id => ipcRenderer.invoke('memory:neighbors', { id }),
      embedder: () => ipcRenderer.invoke('memory:embedder'),
      installEmbedder: () => ipcRenderer.invoke('memory:installEmbedder'),
      exportFile: () => ipcRenderer.invoke('memory:export'),
      importFile: () => ipcRenderer.invoke('memory:import'),
      summaries: () => ipcRenderer.invoke('summaries:list'),
      deleteSummary: p => ipcRenderer.invoke('summaries:delete', p),
    },
  },
  onEvent: fn => {
    const h = (_e, ev) => fn(ev);
    ipcRenderer.on('ai:event', h);
    return () => ipcRenderer.off('ai:event', h);
  },
  onShown: fn => {
    const h = () => fn();
    ipcRenderer.on('ai:shown', h);
    return () => ipcRenderer.off('ai:shown', h);
  },
});
