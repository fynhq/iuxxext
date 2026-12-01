'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

let stored = {};
let releaseMigration;
let firstRead = true;
const migrationGate = new Promise((resolve) => {
  releaseMigration = resolve;
});
const messageListeners = [];

globalThis.browser = {
  storage: {
    local: {
      async get(defaults) {
        if (firstRead) {
          firstRead = false;
          await migrationGate;
        }
        if (typeof defaults === 'string') {
          return { [defaults]: stored[defaults] };
        }
        const out = {};
        for (const [key, value] of Object.entries(defaults || {})) {
          out[key] = key in stored ? stored[key] : value;
        }
        return out;
      },
      async set(values) {
        Object.assign(stored, values);
      }
    },
    onChanged: { addListener() {} }
  },
  runtime: {
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    onMessage: {
      addListener(listener) {
        messageListeners.push(listener);
      }
    }
  }
};

require('../src/shared.js');
require('../src/background.js');

const { LEGACY_RULES_KEY, RULES_KEY } = globalThis.IUXX;

function send(message) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const respond = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    for (const listener of messageListeners) {
      listener(message, { tab: { id: 1 } }, respond);
    }
    setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`No response for ${message.type}`));
    }, 2000);
  });
}

test('rule writes wait for legacy migration to finish', async () => {
  stored = {
    [LEGACY_RULES_KEY]: {
      'legacy.example': ['.legacy-ad']
    }
  };

  let settled = false;
  const pending = send({
    type: 'ADD_RULE',
    hostname: 'new.example',
    scope: 'host',
    selector: '.new-ad',
    path: '',
    preview: 'New ad'
  }).then((value) => {
    settled = true;
    return value;
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);

  releaseMigration();
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(stored[RULES_KEY].rules.length, 2);
  assert.deepEqual(
    Array.from(stored[RULES_KEY].rules, (rule) => rule.selector).sort(),
    ['.legacy-ad', '.new-ad']
  );
});