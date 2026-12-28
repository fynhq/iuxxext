'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'src');

function createHarness(responses, options) {
  const config = options || {};
  const queue = responses.slice();
  const sent = [];
  const notifications = [];
  let injections = 0;
  let menuListener = null;
  const browser = {
    storage: {
      local: {
        async get(defaults) {
          return { ...defaults };
        },
        async set() {}
      },
      onChanged: { addListener() {} }
    },
    runtime: {
      onInstalled: { addListener() {} },
      onMessage: { addListener() {} },
      getManifest() {
        return { version: '0' };
      }
    },
    tabs: {
      async sendMessage(tabId, message) {
        sent.push({ tabId, message });
        if (!queue.length) throw new Error('no content listener');
        const response = queue.shift();
        if (response instanceof Error) throw response;
        return response;
      }
    },
    scripting: {
      async executeScript() {
        injections += 1;
        if (config.injectionFails) throw new Error('injection failed');
      },
      async insertCSS() {},
      async removeCSS() {}
    },
    menus: {
      async update() {},
      async create() {},
      onClicked: {
        addListener(listener) {
          menuListener = listener;
        }
      }
    },
    notifications: {
      async create(details) {
        notifications.push(details);
      }
    },
    i18n: {
      getMessage(key) {
        return key;
      }
    }
  };
  const context = vm.createContext({
    browser,
    console,
    URL,
    TextEncoder,
    Promise,
    Map,
    Set,
    Date,
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem() { return null; },
      setItem() {},
      removeItem() {}
    }
  });
  context.globalThis = context;
  vm.runInContext(fs.readFileSync(path.join(SRC, 'shared.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(SRC, 'background.js'), 'utf8'), context);
  const openPicker = vm.runInContext('openPicker', context);
  return {
    openPicker,
    sent,
    notifications,
    injections: () => injections,
    clickMenu: (id) => menuListener({ menuItemId: id }, { id: 7 })
  };
}

test('background injects after a delivery failure and returns the real picker start result', async () => {
  const harness = createHarness([new Error('missing'), { ok: true }]);
  const result = await harness.openPicker(7, 'block', 'menu');
  assert.equal(result.ok, true);
  assert.equal(harness.injections(), 1);
  assert.equal(harness.sent.length, 2);
  assert.equal(harness.sent.every((entry) => entry.message.type === 'START_PICKER'), true);
});

test('background reports a rejected picker start without injecting again', async () => {
  const harness = createHarness([{ ok: false, error: 'start' }]);
  const result = await harness.openPicker(7, 'block', 'menu');
  assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: 'start' });
  assert.equal(harness.injections(), 0);
  assert.equal(harness.sent.length, 1);
});

test('background does not inject again after a visible whitelist rejection', async () => {
  const harness = createHarness([{ ok: false, error: 'whitelisted' }]);
  const result = await harness.openPicker(7, 'block', 'menu');
  assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: 'whitelisted' });
  assert.equal(harness.injections(), 0);
  assert.equal(harness.sent.length, 1);
});

test('background reports injection failure', async () => {
  const harness = createHarness([new Error('missing')], { injectionFails: true });
  const result = await harness.openPicker(7, 'zap', 'command');
  assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: 'inject' });
});

test('context-menu startup failure creates a visible notification fallback', async () => {
  const harness = createHarness([{ ok: false }, { ok: false }]);
  await harness.clickMenu('iuxx-block-element');
  assert.equal(harness.notifications.length, 1);
  assert.equal(harness.notifications[0].message, 'pickerStartFailed');
  assert.equal(harness.sent.some((entry) => entry.message.type === 'SHOW_NOTICE'), true);
});
