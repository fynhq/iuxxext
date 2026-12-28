const {
  api,
  RULES_KEY,
  WHITELIST_KEY,
  SETTINGS_KEY,
  readStore,
  isWhitelisted,
  normalizeDomain,
  normalizeRule,
  ruleKey,
  normalizeBackup,
  planImportBackup,
  normalizeScope,
  normalizeWhitelist,
  readSettings,
  countAnchorRules,
  MAX_RULES_PER_ANCHOR,
  MAX_RULES_TOTAL,
  t
} = IUXX;

const menus = api.menus;
const MENU_BLOCK_ID = 'iuxx-block-element';
const MENU_ZAP_ID = 'iuxx-zap-element';

let writeChain = Promise.resolve();
let menuSetup = null;
let migration = null;

const cssState = new Map();
const cssChains = new Map();
const CSS_STATE_PREFIX = 'iuxx.css.v1.';

function cssSessionKey(tabId) {
  return CSS_STATE_PREFIX + tabId;
}

async function rememberCssState(tabId, state) {
  if (!state || !state.css) {
    cssState.delete(tabId);
    try {
      if (api.storage.session && typeof api.storage.session.remove === 'function') {
        await api.storage.session.remove(cssSessionKey(tabId));
      }
    } catch {
    }
    return;
  }
  cssState.set(tabId, state);
  try {
    if (api.storage.session && typeof api.storage.session.set === 'function') {
      await api.storage.session.set({ [cssSessionKey(tabId)]: state });
    }
  } catch {
  }
}

async function loadCssState(tabId) {
  const cached = cssState.get(tabId);
  if (cached) return cached;
  try {
    if (api.storage.session && typeof api.storage.session.get === 'function') {
      const key = cssSessionKey(tabId);
      const data = await api.storage.session.get(key);
      const state = data && data[key];
      if (state && typeof state.token === 'string' && typeof state.css === 'string') {
        cssState.set(tabId, state);
        return state;
      }
    }
  } catch {
  }
  return { token: '', css: '' };
}

function enqueue(task) {
  const run = writeChain.then(task);
  writeChain = run.catch(() => {});
  return run;
}

function sameRule(a, b) {
  return !!a && !!b && ruleKey(a) === ruleKey(b);
}

async function writeRules(rules) {
  await api.storage.local.set({ [RULES_KEY]: { version: 2, rules } });
  await refreshUiCache();
}

async function writeWhitelist(whitelist) {
  await api.storage.local.set({ [WHITELIST_KEY]: whitelist });
  await refreshUiCache();
}

async function refreshUiCache() {
  try {
    IUXX.writeUiCache(await readStore());
  } catch {
  }
}

async function migrateLegacy() {
  const data = await api.storage.local.get({
    [RULES_KEY]: null,
    [IUXX.LEGACY_RULES_KEY]: null
  });
  if (data[RULES_KEY]) return;
  const legacy = data[IUXX.LEGACY_RULES_KEY];
  if (!legacy) return;
  const rules = IUXX.normalizeLegacyRules(legacy);
  if (!rules.length) return;
  await writeRules(rules);
}

function runMigration() {
  if (!migration) {
    migration = migrateLegacy().catch((error) => {
      console.warn('[IUxx] Legacy migration failed.', error);
    });
  }
  return migration;
}

function enqueueWrite(task) {
  return enqueue(async () => {
    await runMigration();
    return task();
  });
}

function ensureMenus() {
  if (!menus) return Promise.resolve();
  if (menuSetup) return menuSetup;
  menuSetup = (async () => {
    const entries = [
      [MENU_BLOCK_ID, t('menuBlockElement')],
      [MENU_ZAP_ID, t('menuZapElement')]
    ];
    for (const [id, title] of entries) {
      let exists = true;
      try {
        await menus.update(id, { title });
      } catch {
        exists = false;
      }
      if (!exists) {
        try {
          await menus.create({ id, title, contexts: ['all'] });
        } catch {
        }
      }
    }
  })().catch(() => {});
  return menuSetup;
}

api.runtime.onInstalled.addListener(() => {
  runMigration();
  ensureMenus();
});

runMigration();
ensureMenus();
enqueueWrite(() => refreshUiCache());

if (menus && menus.onClicked) {
  menus.onClicked.addListener(async (info, tab) => {
    if (!tab || typeof tab.id !== 'number') return;
    const source = typeof info.frameId === 'number' && info.frameId > 0 ? 'menu-frame' : 'menu';
    let result = null;
    if (info.menuItemId === MENU_BLOCK_ID) result = await openPicker(tab.id, 'block', source);
    else if (info.menuItemId === MENU_ZAP_ID) result = await openPicker(tab.id, 'zap', source);
    if (result && !result.ok && result.error !== 'whitelisted') {
      await reportPickerFailure(tab.id);
    }
  });
}

if (api.commands && api.commands.onCommand) {
  api.commands.onCommand.addListener(async (command) => {
    if (command !== 'start-picker') return;
    let tab = null;
    try {
      [tab] = await api.tabs.query({ active: true, currentWindow: true });
      if (tab && typeof tab.id === 'number') {
        const result = await openPicker(tab.id, 'block', 'command');
        if (!result.ok && result.error !== 'whitelisted') await reportPickerFailure(tab.id);
      }
    } catch {
      if (tab && typeof tab.id === 'number') await reportPickerFailure(tab.id);
    }
  });
}

async function reportPickerFailure(tabId) {
  const text = t('pickerStartFailed');
  try {
    const response = await api.tabs.sendMessage(tabId, { type: 'SHOW_NOTICE', text });
    if (response && response.ok) return;
  } catch {
  }
  try {
    if (api.notifications && typeof api.notifications.create === 'function') {
      await api.notifications.create({
        type: 'basic',
        iconUrl: 'icons/icon.svg',
        title: t('extensionName'),
        message: text
      });
    }
  } catch {
  }
}

async function openPicker(tabId, mode, source) {
  const message = { type: 'START_PICKER', mode, source };
  try {
    const response = await api.tabs.sendMessage(tabId, message);
    if (response && response.ok) return { ok: true };
    return { ok: false, error: (response && response.error) || 'start' };
  } catch {
  }
  try {
    await api.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: ['shared.js', 'selector.js', 'content.js']
    });
  } catch {
    return { ok: false, error: 'inject' };
  }
  try {
    const response = await api.tabs.sendMessage(tabId, message);
    if (response && response.ok) return { ok: true };
    return { ok: false, error: (response && response.error) || 'start' };
  } catch {
    return { ok: false, error: 'start' };
  }
}

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  if (message.type === 'APPLY_CSS') {
    const tabId = sender && sender.tab && sender.tab.id;
    if (typeof tabId !== 'number') {
      sendResponse({ ok: false });
      return false;
    }
    const css = typeof message.css === 'string' ? message.css : '';
    const token = String(message.token || '');
    applyCssToTab(tabId, token, css).then(
      (ok) => sendResponse({ ok }),
      () => sendResponse({ ok: false })
    );
    return true;
  }

  if (message.type === 'ADD_RULE') {
    enqueueWrite(() => addRule(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  if (message.type === 'UPDATE_RULE') {
    enqueueWrite(() => updateRule(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  if (message.type === 'REMOVE_RULE') {
    enqueueWrite(() => removeRule(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  if (message.type === 'RESTORE_RULE') {
    enqueueWrite(() => restoreRule(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  if (message.type === 'SET_RULE_ENABLED') {
    enqueueWrite(() => setRuleEnabled(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  if (message.type === 'SET_HOST_ENABLED') {
    enqueueWrite(() => setHostEnabled(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  if (message.type === 'REMOVE_HOST_RULES') {
    enqueueWrite(() => removeHostRules(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  if (message.type === 'RESTORE_RULES') {
    enqueueWrite(() => restoreRules(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  if (message.type === 'SET_SETTING') {
    enqueueWrite(() => setSetting(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  if (message.type === 'SET_WHITELIST') {
    enqueueWrite(() => setWhitelist(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  if (message.type === 'IMPORT_BACKUP') {
    enqueueWrite(() => importBackup(message)).then(sendResponse, () => sendResponse({ ok: false, error: 'storage' }));
    return true;
  }

  return false;
});

async function addRule(message) {
  const scope = normalizeScope(message.scope);
  const rule = normalizeRule({
    id: IUXX.makeId(),
    host: scope === 'global' ? '*' : message.hostname,
    scope,
    selector: message.selector,
    path: message.path,
    preview: message.preview,
    enabled: true,
    createdAt: Date.now()
  });
  if (!rule) return { ok: false, error: 'invalid' };

  const store = await readStore();
  if (rule.scope !== 'global' && isWhitelisted(rule.host, store.whitelist)) {
    return { ok: false, error: 'whitelisted' };
  }
  const existing = store.rules.find((item) => sameRule(item, rule));
  if (existing) return { ok: true, rule: existing, duplicate: true };
  if (countAnchorRules(store.rules, rule.host) >= MAX_RULES_PER_ANCHOR) {
    return { ok: false, error: 'limit' };
  }
  if (store.rules.length >= MAX_RULES_TOTAL) {
    return { ok: false, error: 'limitTotal' };
  }

  store.rules.push(rule);
  await writeRules(store.rules);
  return { ok: true, rule };
}

async function updateRule(message) {
  const id = String(message.id || '');
  if (!id || !message.rule || typeof message.rule !== 'object') {
    return { ok: false, error: 'invalid' };
  }
  const store = await readStore();
  const index = store.rules.findIndex((item) => item.id === id);
  if (index === -1) return { ok: false, error: 'missing' };
  const existing = store.rules[index];
  const rule = normalizeRule({
    ...message.rule,
    id,
    createdAt: existing.createdAt
  });
  if (!rule) return { ok: false, error: 'invalid' };
  if (rule.scope !== 'global' && isWhitelisted(rule.host, store.whitelist)) {
    return { ok: false, error: 'whitelisted' };
  }
  if (store.rules.some((item) => item.id !== id && sameRule(item, rule))) {
    return { ok: false, error: 'duplicate' };
  }

  const others = store.rules.filter((item) => item.id !== id);
  if (countAnchorRules(others, rule.host) >= MAX_RULES_PER_ANCHOR) {
    return { ok: false, error: 'limit' };
  }

  store.rules[index] = rule;
  await writeRules(store.rules);
  return { ok: true, rule };
}

async function removeRule(message) {
  const id = String(message.id || '');
  if (!id) return { ok: false, error: 'invalid' };
  const store = await readStore();
  const index = store.rules.findIndex((rule) => rule.id === id);
  if (index === -1) return { ok: true, removed: null };
  const [removed] = store.rules.splice(index, 1);
  await writeRules(store.rules);
  return { ok: true, removed };
}

async function restoreRule(message) {
  if (!message.rule || typeof message.rule !== 'object') {
    return { ok: false, error: 'invalid' };
  }
  const rule = normalizeRule(message.rule, null, String(message.rule.id || ''));
  if (!rule) return { ok: false, error: 'invalid' };
  const store = await readStore();
  if (store.rules.some((item) => item.id === rule.id)) return { ok: true, skipped: true };
  if (store.rules.some((item) => sameRule(item, rule))) return { ok: true, skipped: true };
  if (countAnchorRules(store.rules, rule.host) >= MAX_RULES_PER_ANCHOR) {
    return { ok: false, error: 'limit' };
  }
  if (store.rules.length >= MAX_RULES_TOTAL) {
    return { ok: false, error: 'limitTotal' };
  }
  store.rules.push(rule);
  await writeRules(store.rules);
  return { ok: true, rule };
}

async function setRuleEnabled(message) {
  const id = String(message.id || '');
  if (!id) return { ok: false, error: 'invalid' };
  const store = await readStore();
  const rule = store.rules.find((item) => item.id === id);
  if (!rule) return { ok: false, error: 'missing' };
  rule.enabled = message.enabled !== false;
  await writeRules(store.rules);
  return { ok: true, rule };
}

function hostTarget(host) {
  return host === '*' ? '*' : normalizeDomain(host);
}

function ruleBelongsToHost(rule, host) {
  if (host === '*') return rule.scope === 'global';
  return rule.scope !== 'global' && rule.host === host;
}

function requestedRuleIds(message) {
  if (!Array.isArray(message.ruleIds)) return null;
  return new Set(message.ruleIds.map((id) => String(id || '')));
}

async function setHostEnabled(message) {
  const host = hostTarget(message.host);
  if (!host) return { ok: false, error: 'invalid' };
  const enabled = message.enabled !== false;
  const store = await readStore();
  const ruleIds = requestedRuleIds(message);
  let updated = 0;
  for (const rule of store.rules) {
    if (!ruleBelongsToHost(rule, host) || (ruleIds && !ruleIds.has(rule.id))) continue;
    if ((rule.enabled !== false) === enabled) continue;
    rule.enabled = enabled;
    updated += 1;
  }
  if (updated) await writeRules(store.rules);
  return { ok: true, updated, enabled };
}

async function removeHostRules(message) {
  const host = hostTarget(message.host);
  if (!host) return { ok: false, error: 'invalid' };
  const store = await readStore();
  const ruleIds = requestedRuleIds(message);
  const selected = (rule) => ruleBelongsToHost(rule, host) && (!ruleIds || ruleIds.has(rule.id));
  const removed = store.rules.filter(selected);
  if (!removed.length) return { ok: true, removed: [] };
  store.rules = store.rules.filter((rule) => !selected(rule));
  await writeRules(store.rules);
  return { ok: true, removed };
}

async function restoreRules(message) {
  const list = Array.isArray(message.rules) ? message.rules : [];
  if (!list.length) return { ok: true, added: 0, skipped: 0 };
  const store = await readStore();
  const ids = new Set(store.rules.map((rule) => rule.id));
  const keys = new Set(store.rules.map(ruleKey));
  let added = 0;
  let skipped = 0;
  for (const item of list) {
    const rule = normalizeRule(item, null, String((item && item.id) || ''));
    if (!rule || ids.has(rule.id) || keys.has(ruleKey(rule))) {
      skipped += 1;
      continue;
    }
    if (store.rules.length >= MAX_RULES_TOTAL ||
        countAnchorRules(store.rules, rule.host) >= MAX_RULES_PER_ANCHOR) {
      skipped += 1;
      continue;
    }
    store.rules.push(rule);
    ids.add(rule.id);
    keys.add(ruleKey(rule));
    added += 1;
  }
  if (added) await writeRules(store.rules);
  return { ok: true, added, skipped };
}

async function setSetting(message) {
  const key = String(message.key || '');
  let value = message.value;
  if (key === 'keepPickerOpen') {
    if (typeof value !== 'boolean') return { ok: false, error: 'invalid' };
  } else if (key === 'defaultScope') {
    if (!IUXX.PICK_SCOPES.includes(value)) return { ok: false, error: 'invalid' };
  } else {
    return { ok: false, error: 'invalid' };
  }
  const current = await readSettings();
  const previous = current[key];
  const settings = { ...current, [key]: value };
  await api.storage.local.set({ [SETTINGS_KEY]: settings });
  return { ok: true, key, value, previous, settings };
}

async function setWhitelist(message) {
  const domain = normalizeDomain(message.domain);
  if (!domain) return { ok: false, error: 'invalid' };

  const store = await readStore();
  const domains = new Set(store.whitelist);
  if (message.enabled) {
    domains.add(domain);
  } else if (message.removeAll) {
    for (const entry of Array.from(domains)) {
      if (domain === entry || domain.endsWith('.' + entry)) domains.delete(entry);
    }
  } else {
    domains.delete(domain);
  }

  const whitelist = normalizeWhitelist(Array.from(domains));
  await writeWhitelist(whitelist);
  return { ok: true, domain, enabled: !!message.enabled, whitelist };
}

async function importBackup(message) {
  let bytes = 0;
  try {
    bytes = IUXX.utf8ByteLength(JSON.stringify(message.data));
  } catch {
    return { ok: false, error: 'invalid' };
  }
  if (bytes > IUXX.MAX_BACKUP_BYTES) {
    return { ok: false, error: 'tooLarge', bytes, limit: IUXX.MAX_BACKUP_BYTES };
  }
  let parsed;
  try {
    parsed = normalizeBackup(message.data);
  } catch {
    return { ok: false, error: 'invalid' };
  }

  const mode = message.mode === 'replace' ? 'replace' : 'merge';
  const store = await readStore();
  const plan = planImportBackup(store, parsed, mode);
  if (!plan.ok) return plan;

  const payload = {
    [RULES_KEY]: { version: 2, rules: plan.rules },
    [WHITELIST_KEY]: plan.whitelist
  };
  const importedSettings = {};
  if (typeof parsed.settings.keepPickerOpen === 'boolean') {
    importedSettings.keepPickerOpen = parsed.settings.keepPickerOpen;
  }
  if (typeof parsed.settings.defaultScope === 'string') {
    importedSettings.defaultScope = parsed.settings.defaultScope;
  }
  if (Object.keys(importedSettings).length) {
    const currentSettings = await readSettings();
    payload[SETTINGS_KEY] = { ...currentSettings, ...importedSettings };
  }
  await api.storage.local.set(payload);
  await refreshUiCache();

  return {
    ok: true,
    added: plan.added,
    skipped: plan.skipped,
    total: plan.total,
    whitelist: plan.whitelist.length
  };
}

function applyCssToTab(tabId, token, css) {
  if (typeof tabId !== 'number') return Promise.resolve(false);
  const previous = cssChains.get(tabId) || Promise.resolve();
  const run = previous.then(async () => {
    let state = await loadCssState(tabId);
    if (state.token === token && state.css === css) return true;

    if (state.token !== token) {
      // User sheets belong to the document that inserted them. A new content
      // token means the old document is gone, so its sheet no longer applies.
      await rememberCssState(tabId, { token, css: '' });
      state = { token, css: '' };
    }

    if (state.css) {
      try {
        await api.scripting.removeCSS({
          target: { tabId, frameIds: [0] },
          css: state.css,
          origin: 'USER'
        });
      } catch {
        return false;
      }
      await rememberCssState(tabId, { token, css: '' });
    }

    if (!css) return true;

    try {
      await api.scripting.insertCSS({
        target: { tabId, frameIds: [0] },
        css,
        origin: 'USER'
      });
      await rememberCssState(tabId, { token, css });
      return true;
    } catch {
      await rememberCssState(tabId, { token, css: '' });
      return false;
    }
  }).catch(() => false);

  cssChains.set(tabId, run);
  return run;
}

if (api.tabs && api.tabs.onRemoved) {
  api.tabs.onRemoved.addListener((tabId) => {
    cssState.delete(tabId);
    cssChains.delete(tabId);
    try {
      if (api.storage.session && typeof api.storage.session.remove === 'function') {
        api.storage.session.remove(cssSessionKey(tabId)).catch(() => {});
      }
    } catch {
    }
  });
}