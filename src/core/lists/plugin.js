'use strict';
// The named lists (grocery, todo, ...) as a plugin: the store, the skill group's dependency and its tool names. No finance content and no
// engine process, so it is the simplest example of the manifest. remotePolicy mirrors what the hand-kept REMOTE_TOOLS already allows (D34).
const path = require('node:path');

const TOOLS = ['list_show', 'list_add', 'list_remove', 'list_clear'];

const listsPlugin = Object.freeze({
  id: 'lists',
  tools: TOOLS,
  groups: ['lists'],
  remotePolicy: ['list_show', 'list_add', 'list_remove'],   // list_clear is NOT allowed over chat (it asks first, a confirm tool)
  create(ctx) { ctx.lists = require('./store').createListStore({ file: path.join(ctx.dataDir, 'lists.json'), log: ctx.log }); },
  catalog: ctx => ({ lists: ctx.lists }),
});

module.exports = { listsPlugin };
