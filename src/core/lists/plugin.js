'use strict';
// The named lists (grocery, todo, ...) as a plugin: the store, the skill group's dependency and its tool names. No finance content and no
// engine process, so it is the simplest example of the manifest. remotePolicy mirrors what the hand-kept REMOTE_TOOLS already allows (D34).
// Grocery prices (src/core/prices) ride on the lists: the price book, "add my usual" and list pricing. The new price tools are not on
// REMOTE_TOOLS (that list changes only with the owner's OK), so they stay off the Discord chat.
const path = require('node:path');

const TOOLS = ['list_show', 'list_add', 'list_remove', 'list_clear', 'list_add_usual', 'list_price', 'price_check', 'price_record'];

const listsPlugin = Object.freeze({
  id: 'lists',
  tools: TOOLS,
  groups: ['lists'],
  remotePolicy: ['list_show', 'list_add', 'list_remove'],   // list_clear is NOT allowed over chat (it asks first, a confirm tool)
  create(ctx) {
    ctx.lists = require('./store').createListStore({ file: path.join(ctx.dataDir, 'lists.json'), log: ctx.log });
    ctx.prices = require('../prices').createPrices({ dataDir: ctx.dataDir, lists: ctx.lists, fetcher: ctx.fetcher || null, getConfig: ctx.getConfig, log: ctx.log });
  },
  catalog: ctx => ({ lists: ctx.lists, prices: ctx.prices }),
});

module.exports = { listsPlugin };
