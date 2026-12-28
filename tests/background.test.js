'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const messageListeners = [];
let stored = {};
let sessionStored = {};

const lsData = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem(key) {
      return lsData.has(key) ? lsData.get(key) : null;
    },
    setItem(key, value) {
      lsData.set(key, String(value));
    },
    removeItem(key) {
      lsData.delete(key);
    }
  }
});
const cssCalls = {
  inserted: [],
  removed: [],
  failInsert: false,
  failRemove: false
};

globalThis.browser = {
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
      async set(values) {
        Object.assign(stored, values);
      }
    },
    session: {
      async get(key) {
        return { [key]: sessionStored[key] };
      },
      async set(values) {
        Object.assign(sessionStored, structuredClone(values));
      },
      async remove(key) {
        delete sessionStored[key];
      }
    },
    onChanged: { addListener() {} }
  },
  scripting: {
    async insertCSS(options) {
      if (cssCalls.failInsert) throw new Error('insert failed');
      cssCalls.inserted.push(options);
    },
    async removeCSS(options) {
      if (cssCalls.failRemove) throw new Error('remove failed');
      cssCalls.removed.push(options);
    }
  },
  runtime: {
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    onMessage: {
      addListener(fn) {
        messageListeners.push(fn);
      }
    }
  }
};

require('../src/shared.js');
require('../src/background.js');

const {
  RULES_KEY,
  WHITELIST_KEY,
  SETTINGS_KEY,
  readUiCache,
  isWhitelisted
} = globalThis.IUXX;

const baseRule = {
  id: 'r1',
  host: 'a.com',
  scope: 'host',
  selector: '#ad',
  path: '',
  enabled: true,
  preview: '',
  createdAt: 1
};

function seed(whitelist, rules) {
  stored = {
    [RULES_KEY]: { version: 2, rules: (rules || []).map((rule) => ({ ...rule })) },
    [WHITELIST_KEY]: whitelist.slice()
  };
}

function send(message, tabId) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const respond = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    for (const listener of messageListeners) {
      listener(message, { tab: { id: tabId || 1 } }, respond);
    }
    setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`No response for ${message.type}`));
      }
    }, 2000);
  });
}

test('enabling blocking removes parent exceptions covering the host', async () => {
  seed(['example.com'], [baseRule]);
  const result = await send({
    type: 'SET_WHITELIST',
    domain: 'sub.example.com',
    enabled: false,
    removeAll: true
  });
  assert.equal(result.ok, true);
  assert.deepEqual(stored[WHITELIST_KEY], []);
  assert.equal(isWhitelisted('sub.example.com', stored[WHITELIST_KEY]), false);
});

test('disabling blocking keeps a parent exception when only the exact host is removed', async () => {
  seed(['example.com'], [baseRule]);
  const result = await send({
    type: 'SET_WHITELIST',
    domain: 'sub.example.com',
    enabled: false,
    removeAll: false
  });
  assert.equal(result.ok, true);
  assert.deepEqual(stored[WHITELIST_KEY], ['example.com']);
  assert.equal(isWhitelisted('sub.example.com', stored[WHITELIST_KEY]), true);
});

test('updating a rule onto a whitelisted host is rejected', async () => {
  seed(['example.com'], [baseRule]);
  const result = await send({
    type: 'UPDATE_RULE',
    id: 'r1',
    rule: {
      host: 'example.com',
      scope: 'host',
      selector: '#ad',
      path: '',
      preview: ''
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'whitelisted');
  assert.equal(stored[RULES_KEY].rules[0].host, 'a.com');
});

test('updating a rule to a non-whitelisted host succeeds', async () => {
  seed([], [baseRule]);
  const result = await send({
    type: 'UPDATE_RULE',
    id: 'r1',
    rule: {
      host: 'b.com',
      scope: 'domain',
      selector: '.promo',
      path: '/watch',
      preview: 'Promo'
    }
  });
  assert.equal(result.ok, true);
  assert.equal(stored[RULES_KEY].rules[0].host, 'b.com');
  assert.equal(stored[RULES_KEY].rules[0].scope, 'domain');
  assert.equal(stored[RULES_KEY].rules[0].selector, '.promo');
});

test('host toggling only touches rules anchored to that host', async () => {
  seed([], [
    { ...baseRule, id: 'r1', host: 'a.com', scope: 'host' },
    { ...baseRule, id: 'r2', host: 'a.com', scope: 'domain', selector: '#promo' },
    { ...baseRule, id: 'r3', host: 'b.com', scope: 'host' },
    { ...baseRule, id: 'r4', host: '*', scope: 'global' }
  ]);
  const result = await send({ type: 'SET_HOST_ENABLED', host: 'a.com', enabled: false });
  assert.equal(result.ok, true);
  assert.equal(result.updated, 2);
  const rules = stored[RULES_KEY].rules;
  assert.equal(rules.find((rule) => rule.id === 'r1').enabled, false);
  assert.equal(rules.find((rule) => rule.id === 'r2').enabled, false);
  assert.equal(rules.find((rule) => rule.id === 'r3').enabled, true);
  assert.equal(rules.find((rule) => rule.id === 'r4').enabled, true);
});

test('global toggling only touches rules without a host anchor', async () => {
  seed([], [
    { ...baseRule, id: 'r1', host: 'a.com', scope: 'host' },
    { ...baseRule, id: 'r4', host: '*', scope: 'global' }
  ]);
  const result = await send({ type: 'SET_HOST_ENABLED', host: '*', enabled: false });
  assert.equal(result.ok, true);
  assert.equal(result.updated, 1);
  const rules = stored[RULES_KEY].rules;
  assert.equal(rules.find((rule) => rule.id === 'r1').enabled, true);
  assert.equal(rules.find((rule) => rule.id === 'r4').enabled, false);
});

test('host removal can be undone by restoring the removed rules', async () => {
  seed([], [
    { ...baseRule, id: 'r1', host: 'a.com', scope: 'host' },
    { ...baseRule, id: 'r2', host: 'a.com', scope: 'domain', selector: '#promo' },
    { ...baseRule, id: 'r3', host: 'b.com', scope: 'host' }
  ]);
  const removed = await send({ type: 'REMOVE_HOST_RULES', host: 'a.com' });
  assert.equal(removed.ok, true);
  assert.deepEqual(removed.removed.map((rule) => rule.id).sort(), ['r1', 'r2']);
  assert.deepEqual(stored[RULES_KEY].rules.map((rule) => rule.id), ['r3']);

  const restored = await send({ type: 'RESTORE_RULES', rules: removed.removed });
  assert.equal(restored.ok, true);
  assert.equal(restored.added, 2);
  assert.deepEqual(stored[RULES_KEY].rules.map((rule) => rule.id).sort(), ['r1', 'r2', 'r3']);
});

test('restoring rules skips ones that already exist', async () => {
  seed([], [{ ...baseRule, id: 'r1', host: 'a.com', scope: 'host' }]);
  const restored = await send({
    type: 'RESTORE_RULES',
    rules: [{ ...baseRule, id: 'r1', host: 'a.com', scope: 'host' }]
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.added, 0);
  assert.equal(restored.skipped, 1);
  assert.equal(stored[RULES_KEY].rules.length, 1);
});

test('rule and exception writes mirror into the UI cache', async () => {
  seed([], []);
  const added = await send({
    type: 'ADD_RULE',
    hostname: 'a.com',
    selector: '.ad',
    scope: 'host'
  });
  assert.equal(added.ok, true);
  let cached = readUiCache();
  assert.equal(cached.rules.some((rule) => rule.selector === '.ad'), true);

  const toggled = await send({ type: 'SET_RULE_ENABLED', id: added.rule.id, enabled: false });
  assert.equal(toggled.ok, true);
  cached = readUiCache();
  assert.equal(cached.rules.find((rule) => rule.id === added.rule.id).enabled, false);

  await send({ type: 'SET_WHITELIST', domain: 'b.com', enabled: true });
  cached = readUiCache();
  assert.deepEqual(cached.whitelist, ['b.com']);
  assert.equal(cached.rules.length, 1);
});

test('a valid empty replace backup clears rules and exceptions', async () => {
  seed(['example.com'], [baseRule]);
  const result = await send({
    type: 'IMPORT_BACKUP',
    mode: 'replace',
    data: {
      format: 'iuxx-backup',
      version: 2,
      rules: [],
      whitelist: [],
      settings: {}
    }
  }, 2);
  assert.equal(result.ok, true);
  assert.equal(result.total, 0);
  assert.deepEqual(Array.from(stored[RULES_KEY].rules), []);
  assert.deepEqual(Array.from(stored[WHITELIST_KEY]), []);
});

test('CSS insert and clear use the same per-tab chain', async () => {
  cssCalls.inserted.length = 0;
  cssCalls.removed.length = 0;
  cssCalls.failInsert = false;
  cssCalls.failRemove = false;

  const first = await send({
    type: 'APPLY_CSS',
    token: 'doc-a',
    css: '.ad { display: none !important; }'
  }, 101);
  const cleared = await send({
    type: 'APPLY_CSS',
    token: 'doc-a',
    css: ''
  }, 101);

  assert.equal(first.ok, true);
  assert.equal(cleared.ok, true);
  assert.equal(cssCalls.inserted.length, 1);
  assert.equal(cssCalls.removed.length, 1);
  assert.equal(cssCalls.removed[0].css, '.ad { display: none !important; }');
});

test('a failed CSS removal keeps the old state for a later retry', async () => {
  cssCalls.inserted.length = 0;
  cssCalls.removed.length = 0;
  cssCalls.failInsert = false;
  cssCalls.failRemove = false;

  const oldCss = '#old { display: none !important; }';
  const newCss = '#new { display: none !important; }';
  assert.equal((await send({
    type: 'APPLY_CSS',
    token: 'doc-b',
    css: oldCss
  }, 102)).ok, true);

  cssCalls.failRemove = true;
  const failed = await send({
    type: 'APPLY_CSS',
    token: 'doc-b',
    css: newCss
  }, 102);
  assert.equal(failed.ok, false);
  assert.equal(cssCalls.inserted.length, 1);

  cssCalls.failRemove = false;
  const retried = await send({
    type: 'APPLY_CSS',
    token: 'doc-b',
    css: newCss
  }, 102);
  assert.equal(retried.ok, true);
  assert.equal(cssCalls.removed.length, 1);
  assert.equal(cssCalls.removed[0].css, oldCss);
  assert.equal(cssCalls.inserted.length, 2);
});

test('CSS insertion failure is reported and can be retried', async () => {
  cssCalls.inserted.length = 0;
  cssCalls.removed.length = 0;
  cssCalls.failRemove = false;
  cssCalls.failInsert = true;

  const message = {
    type: 'APPLY_CSS',
    token: 'doc-c',
    css: '#retry { display: none !important; }'
  };
  const failed = await send(message, 103);
  assert.equal(failed.ok, false);

  cssCalls.failInsert = false;
  const retried = await send(message, 103);
  assert.equal(retried.ok, true);
  assert.equal(cssCalls.inserted.length, 1);
});

test('a new document token does not try to remove the old document stylesheet', async () => {
  cssCalls.inserted.length = 0;
  cssCalls.removed.length = 0;
  cssCalls.failInsert = false;
  cssCalls.failRemove = false;

  await send({
    type: 'APPLY_CSS',
    token: 'doc-d1',
    css: '#one { display: none !important; }'
  }, 104);
  await send({
    type: 'APPLY_CSS',
    token: 'doc-d2',
    css: '#two { display: none !important; }'
  }, 104);

  assert.equal(cssCalls.removed.length, 0);
  assert.equal(cssCalls.inserted.length, 2);
});

test('concurrent field-level setting writes preserve both latest values', async () => {
  seed([], []);
  const [keepResult, scopeResult] = await Promise.all([
    send({ type: 'SET_SETTING', key: 'keepPickerOpen', value: true }),
    send({ type: 'SET_SETTING', key: 'defaultScope', value: 'base-sub' })
  ]);
  assert.equal(keepResult.ok, true);
  assert.equal(scopeResult.ok, true);
  assert.deepEqual(stored[SETTINGS_KEY], {
    keepPickerOpen: true,
    defaultScope: 'base-sub'
  });

  const invalid = await send({ type: 'SET_SETTING', key: 'defaultScope', value: 'invalid' });
  assert.equal(invalid.ok, false);
  assert.deepEqual(stored[SETTINGS_KEY], {
    keepPickerOpen: true,
    defaultScope: 'base-sub'
  });
});

test('filtered host toggling and removal only touch requested rule ids', async () => {
  seed([], [
    { ...baseRule, id: 'r1', selector: '.one', enabled: true },
    { ...baseRule, id: 'r2', selector: '.two', enabled: true },
    { ...baseRule, id: 'r3', selector: '.three', enabled: true }
  ]);
  const toggled = await send({
    type: 'SET_HOST_ENABLED',
    host: 'a.com',
    ruleIds: ['r2'],
    enabled: false
  });
  assert.equal(toggled.updated, 1);
  assert.equal(stored[RULES_KEY].rules.find((rule) => rule.id === 'r1').enabled, true);
  assert.equal(stored[RULES_KEY].rules.find((rule) => rule.id === 'r2').enabled, false);
  assert.equal(stored[RULES_KEY].rules.find((rule) => rule.id === 'r3').enabled, true);

  const removed = await send({ type: 'REMOVE_HOST_RULES', host: 'a.com', ruleIds: ['r2'] });
  assert.deepEqual(removed.removed.map((rule) => rule.id), ['r2']);
  assert.deepEqual(stored[RULES_KEY].rules.map((rule) => rule.id), ['r1', 'r3']);
});

test('replace import preflights anchor limits and preserves the original store on rejection', async () => {
  seed(['keep.example'], [baseRule]);
  const beforeRules = structuredClone(stored[RULES_KEY]);
  const imported = Array.from({ length: 1001 }, (_, index) => ({
    id: `import-${index}`,
    host: 'crowded.example',
    scope: 'host',
    selector: `.ad-${index}`,
    path: '',
    enabled: true,
    preview: '',
    createdAt: index + 1
  }));
  const result = await send({
    type: 'IMPORT_BACKUP',
    mode: 'replace',
    data: {
      format: 'iuxx-backup',
      version: 2,
      rules: imported,
      whitelist: [],
      settings: {}
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'limit');
  assert.deepEqual(stored[RULES_KEY], beforeRules);
  assert.deepEqual(stored[WHITELIST_KEY], ['keep.example']);
});

test('background rejects all-invalid replacement and over-budget direct imports without writes', async () => {
  seed(['keep.example'], [baseRule]);
  const before = structuredClone(stored);
  const invalid = await send({
    type: 'IMPORT_BACKUP',
    mode: 'replace',
    data: {
      format: 'iuxx-backup',
      version: 2,
      rules: [{ host: 'new.example', selector: 'body *' }],
      whitelist: []
    }
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error, 'invalid');
  assert.deepEqual(stored, before);

  const tooLarge = await send({
    type: 'IMPORT_BACKUP',
    mode: 'replace',
    data: {
      format: 'iuxx-backup',
      version: 2,
      rules: [{ host: 'new.example', selector: 'x'.repeat(IUXX.MAX_BACKUP_BYTES + 1) }],
      whitelist: []
    }
  });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.error, 'tooLarge');
  assert.deepEqual(stored, before);
});

test('replace import preflights duplicate skips before committing the complete plan', async () => {
  seed(['old.example'], [baseRule]);
  const result = await send({
    type: 'IMPORT_BACKUP',
    mode: 'replace',
    data: {
      format: 'iuxx-backup',
      version: 2,
      rules: [
        { id: 'new-1', host: 'new.example', selector: '.ad', createdAt: 1 },
        { id: 'new-2', host: 'new.example', selector: '.ad', createdAt: 1 },
        { id: 'bad', host: 'new.example', selector: '.bad {' }
      ],
      whitelist: ['new.example'],
      settings: { keepPickerOpen: true }
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.added, 1);
  assert.equal(result.skipped, 2);
  assert.equal(result.total, 1);
  assert.equal(stored[RULES_KEY].rules[0].host, 'new.example');
  assert.deepEqual(stored[WHITELIST_KEY], ['new.example']);
  assert.equal(stored[SETTINGS_KEY].keepPickerOpen, true);
});