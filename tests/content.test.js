'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'src');

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function flushMany(times) {
  for (let index = 0; index < (times || 10); index += 1) {
    await flush();
  }
}

function createHarness(initialRules) {
  const stored = {
    'iuxx.rules.v2': { version: 2, rules: initialRules },
    'iuxx.whitelist.v1': [],
    'iuxx.settings.v1': { keepPickerOpen: false }
  };
  const storageListeners = [];
  const messageListeners = [];
  const sent = [];
  const pending = [];
  let directWrites = 0;

  function makeElement() {
    return {
      textContent: '',
      style: {},
      isConnected: true,
      remove() {},
      appendChild() {}
    };
  }

  const documentElement = makeElement();
  const head = makeElement();
  const document = {
    hidden: false,
    documentElement,
    head,
    body: makeElement(),
    createElement: makeElement,
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    removeEventListener() {}
  };

  const browser = {
    storage: {
      local: {
        async get(defaults) {
          if (typeof defaults === 'string') {
            return { [defaults]: stored[defaults] };
          }
          const out = {};
          for (const [key, value] of Object.entries(defaults || {})) {
            out[key] = key in stored ? stored[key] : value;
          }
          return out;
        },
        async set() {
          directWrites += 1;
          throw new Error('content must not write rule storage directly');
        }
      },
      onChanged: {
        addListener(listener) {
          storageListeners.push(listener);
        }
      }
    },
    runtime: {
      onMessage: {
        addListener(listener) {
          messageListeners.push(listener);
        }
      },
      sendMessage(message) {
        sent.push(message);
        return new Promise((resolve, reject) => {
          pending.push({ message, resolve, reject });
        });
      }
    },
    i18n: {
      getMessage(key) {
        return key;
      }
    }
  };

  const window = {
    addEventListener() {},
    removeEventListener() {},
    matchMedia() {
      return { matches: false };
    }
  };
  const context = vm.createContext({
    browser,
    console,
    document,
    window,
    location: {
      hostname: 'example.com',
      pathname: '/article'
    },
    localStorage: {
      removeItem() {}
    },
    setTimeout,
    clearTimeout,
    URL,
    Promise,
    Map,
    Set,
    Date,
    Element: function Element() {},
    ShadowRoot: function ShadowRoot() {},
    CSS: {
      escape(value) {
        return value;
      }
    }
  });
  context.globalThis = context;

  vm.runInContext(fs.readFileSync(path.join(SRC, 'shared.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(SRC, 'selector.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(SRC, 'content.js'), 'utf8'), context);

  return {
    describe: () => ({ sent: sent.map((item) => item.css), directWrites }),
    pending,
    async changeRules(rules) {
      stored['iuxx.rules.v2'] = { version: 2, rules };
      for (const listener of storageListeners) {
        listener({
          'iuxx.rules.v2': {
            oldValue: null,
            newValue: stored['iuxx.rules.v2']
          }
        }, 'local');
      }
      await flushMany();
    },
    resolve(index, value) {
      pending[index].resolve(value);
    }
  };
}

test('a pending insert is followed by the latest empty CSS request', async () => {
  const harness = createHarness([{
    id: 'r1',
    host: 'example.com',
    scope: 'host',
    selector: '.ad',
    path: '',
    enabled: true,
    preview: '',
    createdAt: 1
  }]);

  for (let index = 0; index < 20 && harness.pending.length === 0; index += 1) {
    await flush();
  }
  assert.equal(harness.pending.length, 1);
  assert.match(harness.describe().sent[0], /\.ad/);

  await harness.changeRules([]);
  assert.equal(harness.pending.length, 1);

  harness.resolve(0, { ok: true });
  await flushMany(20);

  assert.equal(harness.pending.length, 2);
  assert.equal(harness.describe().sent[1], '');
  assert.equal(harness.describe().directWrites, 0);

  harness.resolve(1, { ok: true });
  await flushMany();
});