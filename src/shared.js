(function () {
  'use strict';
  if (globalThis.IUXX) return;

  const api = browser;
  const RULES_KEY = 'iuxx.rules.v2';
  const LEGACY_RULES_KEY = 'iuxx.rules.v1';
  const WHITELIST_KEY = 'iuxx.whitelist.v1';
  const SETTINGS_KEY = 'iuxx.settings.v1';
  const BACKUP_FORMAT = 'iuxx-backup';
  const BACKUP_VERSION = 2;
  const MAX_RULES_PER_ANCHOR = 1000;
  const MAX_RULES_TOTAL = 5000;
  const MAX_SELECTOR_LENGTH = 1024;
  const MAX_PATH_LENGTH = 200;
  const MAX_PREVIEW_LENGTH = 120;
  const MAX_BACKUP_BYTES = 16 * 1024 * 1024;
  const SCOPES = ['host', 'domain', 'global'];
  const PICK_SCOPES = ['current', 'current-sub', 'base', 'base-sub', 'global'];
  const DEFAULT_SETTINGS = Object.freeze({ keepPickerOpen: false, defaultScope: 'current' });

  // Best-effort registrable domain: needs the common two-label suffixes because
  // there is no public suffix list available to extensions.
  const MULTI_LABEL_SUFFIXES = new Set([
    'co.uk', 'org.uk', 'me.uk', 'ac.uk', 'gov.uk', 'net.uk', 'ltd.uk', 'plc.uk', 'sch.uk',
    'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
    'com.hk', 'net.hk', 'org.hk', 'gov.hk', 'edu.hk',
    'com.tw', 'net.tw', 'org.tw', 'gov.tw', 'edu.tw', 'idv.tw',
    'co.jp', 'ne.jp', 'or.jp', 'go.jp', 'ac.jp', 'ad.jp', 'ed.jp', 'gr.jp', 'lg.jp',
    'co.kr', 'ne.kr', 'or.kr', 're.kr', 'pe.kr', 'go.kr', 'mil.kr', 'ac.kr', 'hs.kr', 'ms.kr', 'es.kr', 'sc.kr', 'kg.kr',
    'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'id.au', 'asn.au',
    'co.nz', 'net.nz', 'org.nz', 'govt.nz', 'ac.nz', 'geek.nz', 'gen.nz', 'kiwi.nz', 'maori.nz', 'school.nz',
    'co.in', 'net.in', 'org.in', 'firm.in', 'gen.in', 'ind.in', 'ac.in', 'edu.in', 'gov.in', 'res.in',
    'co.za', 'net.za', 'org.za', 'gov.za', 'ac.za', 'edu.za', 'web.za',
    'com.br', 'net.br', 'org.br', 'gov.br', 'edu.br', 'art.br', 'blog.br', 'eco.br',
    'com.mx', 'org.mx', 'net.mx', 'gob.mx', 'edu.mx',
    'com.ar', 'net.ar', 'org.ar', 'gob.ar', 'edu.ar',
    'com.tr', 'net.tr', 'org.tr', 'gov.tr', 'edu.tr', 'av.tr', 'bel.tr', 'biz.tr', 'gen.tr', 'info.tr', 'k12.tr', 'name.tr', 'web.tr',
    'com.sg', 'net.sg', 'org.sg', 'edu.sg', 'gov.sg', 'per.sg',
    'com.pl', 'net.pl', 'org.pl', 'edu.pl', 'gov.pl', 'waw.pl',
    'com.ua', 'net.ua', 'org.ua', 'edu.ua', 'gov.ua', 'in.ua',
    'com.my', 'net.my', 'org.my', 'gov.my', 'edu.my', 'name.my',
    'co.id', 'net.id', 'org.id', 'web.id', 'go.id', 'ac.id', 'sch.id', 'mil.id', 'or.id', 'biz.id', 'my.id',
    'co.th', 'in.th', 'or.th', 'ac.th', 'go.th', 'net.th', 'mi.th',
    'com.vn', 'net.vn', 'org.vn', 'edu.vn', 'gov.vn', 'ac.vn', 'biz.vn', 'info.vn', 'name.vn', 'pro.vn', 'health.vn',
    'com.ph', 'net.ph', 'org.ph', 'gov.ph', 'edu.ph', 'mil.ph', 'ngo.ph', 'i.ph',
    'co.il', 'org.il', 'net.il', 'ac.il', 'gov.il', 'k12.il', 'muni.il', 'idf.il',
    'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app',
    'herokuapp.com', 'web.app', 'firebaseapp.com', 'appspot.com', 'blogspot.com',
    'myshopify.com', 'cloudfront.net', 'azurewebsites.net', 'onrender.com', 'fly.dev',
    'surge.sh', 'readthedocs.io'
  ]);

  const SINGLE_LABEL_SUFFIXES = new Set([
    'com', 'org', 'net', 'edu', 'gov', 'mil', 'int', 'info', 'biz', 'name', 'pro',
    'io', 'app', 'dev', 'ai', 'me', 'tv', 'xyz', 'online', 'site', 'tech', 'store',
    'cloud', 'digital', 'services', 'solutions', 'today', 'world', 'life', 'live',
    'news', 'blog', 'shop', 'art', 'mobi', 'asia', 'cat', 'coop', 'jobs', 'museum',
    'tel', 'travel', 'xxx'
  ]);

  function baseDomainInfo(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    if (!host || host.includes(':')) return { domain: host, reliable: false, publicSuffix: false };
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || !host.includes('.')) {
      return { domain: host, reliable: true, publicSuffix: false };
    }
    const parts = host.split('.');
    const suffix = parts.slice(-2).join('.');
    if (MULTI_LABEL_SUFFIXES.has(suffix)) {
      if (parts.length <= 2) return { domain: '', reliable: false, publicSuffix: true };
      return { domain: parts.slice(-3).join('.'), reliable: true, publicSuffix: false };
    }
    if (parts.length === 2) {
      return {
        domain: host,
        reliable: SINGLE_LABEL_SUFFIXES.has(parts[1]),
        publicSuffix: false
      };
    }
    if (SINGLE_LABEL_SUFFIXES.has(parts[parts.length - 1])) {
      return { domain: parts.slice(-2).join('.'), reliable: true, publicSuffix: false };
    }
    return { domain: host, reliable: false, publicSuffix: false };
  }

  function baseDomainOf(hostname) {
    return baseDomainInfo(hostname).domain;
  }

  function normalizePickScope(value) {
    return PICK_SCOPES.includes(value) ? value : 'current';
  }

  function ruleTargetForScope(choice, hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    const base = baseDomainOf(host);
    switch (normalizePickScope(choice)) {
      case 'base': return { host: base, scope: 'host' };
      case 'base-sub': return { host: base, scope: 'domain' };
      case 'current-sub': return { host, scope: 'domain' };
      case 'global': return { host: '*', scope: 'global' };
      default: return { host, scope: 'host' };
    }
  }

  function hostOfUrl(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      return parsed.hostname.toLowerCase().replace(/\.$/, '');
    } catch {
      return '';
    }
  }

  function normalizeDomain(input) {
    if (typeof input !== 'string') return '';
    let value = input.trim().toLowerCase();
    if (!value) return '';
    value = value.replace(/^\*\./, '');
    let parsed;
    try {
      parsed = new URL(value.includes('://') ? value : 'http://' + value);
    } catch {
      return '';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host.length > 253 || host === '*' || /[*\s]/.test(host)) return '';
    return host;
  }

  function normalizePathResult(input) {
    if (input === undefined || input === null) return { ok: true, value: '', error: '', stripped: false };
    if (typeof input !== 'string') return { ok: false, value: '', error: 'invalid', stripped: false };
    let value = input.trim();
    if (!value) return { ok: true, value: '', error: '', stripped: false };
    if (value === '*') return { ok: true, value: '*', error: '', stripped: false };
    if (/[\r\n\t\0]/.test(value)) return { ok: false, value: '', error: 'invalid', stripped: false };
    if (/^https?:\/\//i.test(value)) {
      try {
        value = new URL(value).pathname || '/';
      } catch {
        return { ok: false, value: '', error: 'invalid', stripped: false };
      }
    }
    const suffixIndex = value.search(/[?#]/);
    const stripped = suffixIndex !== -1;
    if (stripped) value = value.slice(0, suffixIndex);
    if (!value) return { ok: true, value: '', error: '', stripped };
    if (!value.startsWith('/')) value = '/' + value;
    if (value.length > MAX_PATH_LENGTH) {
      return { ok: false, value: '', error: 'tooLong', stripped };
    }
    if (value === '/') return { ok: true, value: '', error: '', stripped };
    return { ok: true, value, error: '', stripped };
  }

  function normalizePath(input) {
    const result = normalizePathResult(input);
    return result.ok ? result.value : '';
  }

  function ruleMatchesPath(rule, pathname) {
    const pattern = rule && typeof rule.path === 'string' ? rule.path : '';
    if (!pattern || pattern === '*') return true;
    let path = typeof pathname === 'string' && pathname ? pathname : '/';
    if (!path.startsWith('/')) path = '/' + path;
    if (pattern.endsWith('*')) return path.startsWith(pattern.slice(0, -1));
    if (path === pattern) return true;
    if (pattern.endsWith('/')) return path.startsWith(pattern);
    return path.startsWith(pattern + '/');
  }

  function ruleMatchesHost(rule, hostname) {
    if (!rule) return false;
    if (rule.scope === 'global') return true;
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    const anchor = String(rule.host || '').toLowerCase().replace(/\.$/, '');
    if (!host || !anchor) return false;
    if (rule.scope === 'domain') return host === anchor || host.endsWith('.' + anchor);
    return host === anchor;
  }

  function ruleMatchesPage(rule, hostname, pathname) {
    return ruleMatchesHost(rule, hostname) && ruleMatchesPath(rule, pathname);
  }

  function hashString(input) {
    let hash = 2166136261;
    for (let i = 0; i < input.length; i += 1) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function stableId(prefix, input) {
    const text = String(input || '');
    return `${prefix || 'id'}-${hashString(text)}-${text.length.toString(36)}`;
  }

  function makeId(prefix) {
    let value;
    try {
      value = globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    } catch {
      value = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
    return prefix ? `${prefix}-${value}` : value;
  }

  function normalizeScope(value) {
    return SCOPES.includes(value) ? value : 'host';
  }

  function splitTopLevelSelectorList(selector) {
    const parts = [];
    let start = 0;
    let roundDepth = 0;
    let squareDepth = 0;
    let quote = '';
    for (let index = 0; index < selector.length; index += 1) {
      const char = selector[index];
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (quote) {
        if (char === quote) quote = '';
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '(') {
        roundDepth += 1;
      } else if (char === ')') {
        roundDepth = Math.max(0, roundDepth - 1);
      } else if (char === '[') {
        squareDepth += 1;
      } else if (char === ']') {
        squareDepth = Math.max(0, squareDepth - 1);
      } else if (char === ',' && roundDepth === 0 && squareDepth === 0) {
        parts.push(selector.slice(start, index));
        start = index + 1;
      }
    }
    parts.push(selector.slice(start));
    return parts;
  }

  function selectorHasWholePageRisk(selector) {
    if (typeof selector !== 'string') return true;
    const value = selector.trim();
    if (!value) return true;
    const parts = splitTopLevelSelectorList(value);
    if (parts.length > 1) return parts.some((part) => selectorHasWholePageRisk(part));
    if (/(^|,)\s*(?:\*|html|body|:root)(?![\w-])\s*$/i.test(value)) return true;
    const root = '(?:html|body|:root)(?![\\w-])';
    const qualifiers = '(?:(?:[.#][\\w-]+)|(?:\\[[^\\]]*\\])|(?::[\\w-]+(?:\\([^)]*\\))?))*';
    const terminalRoot = new RegExp(`(?:^|[,>+~]|\\s)${root}${qualifiers}\\s*(?:::[\\w-]+)?\\s*$`, 'i');
    if (terminalRoot.test(value)) return true;
    if (/(?:^|[,>+~]|\s):(?:is|where)\([^)]*(?:html|body|:root)[^)]*\)\s*$/i.test(value)) return true;
    const broadRoot = new RegExp(`(^|,)\\s*(?:${root}${qualifiers}\\s*(?:>|\\s)\\s*)+\\*(?:\\s*(?::(?:is|where|not|nth-child|nth-last-child|first-child|last-child|only-child)\\([^)]*\\)|::[\\w-]+))*\\s*$`, 'i');
    return broadRoot.test(value);
  }

  function selectorIsStorable(selector) {
    if (typeof selector !== 'string') return false;
    const value = selector.trim();
    if (!value || value.length > MAX_SELECTOR_LENGTH) return false;
    if (/[{}]/.test(value)) return false;
    if (/[\r\n\0]/.test(value)) return false;
    return !selectorHasWholePageRisk(value);
  }

  let testDocument = null;
  let testTopLevel = [];
  let testLeaves = [];

  function prepareSelectorTestDocument() {
    if (testDocument) return;
    testDocument = document.implementation.createHTMLDocument('');
    const make = (tag, parent) => {
      const node = testDocument.createElement(tag);
      parent.appendChild(node);
      return node;
    };
    const header = make('header', testDocument.body);
    const main = make('main', testDocument.body);
    const aside = make('aside', testDocument.body);
    const footer = make('footer', testDocument.body);
    testTopLevel = [header, main, aside, footer];
    const heading = make('h1', header);
    const paragraph = make('p', main);
    const link = make('a', main);
    const button = make('button', aside);
    const label = make('span', footer);
    testLeaves = [heading, paragraph, link, button, label];
  }

  function selectorTargetsRoot(selector) {
    if (typeof document === 'undefined' || !document.implementation) {
      return selectorHasWholePageRisk(selector);
    }
    if (typeof selector !== 'string' || !selector || selectorHasWholePageRisk(selector)) return true;
    prepareSelectorTestDocument();
    try {
      const nodes = Array.from(testDocument.querySelectorAll(selector));
      const matched = new Set(nodes);
      for (const node of nodes) {
        if (node === testDocument.documentElement || node === testDocument.body) return true;
      }
      const topMatches = testTopLevel.filter((node) => matched.has(node)).length;
      if (topMatches === testTopLevel.length || (topMatches >= 3 && topMatches === testTopLevel.length - 1)) {
        return true;
      }
      return testLeaves.length > 0 && testLeaves.every((node) => matched.has(node));
    } catch {
      return true;
    }
  }

  function normalizeRule(raw, fallbackHost, fallbackId) {
    if (typeof raw === 'string') raw = { selector: raw };
    if (!raw || typeof raw !== 'object') return null;

    const scope = normalizeScope(raw.scope);
    let host = '*';
    if (scope !== 'global') {
      host = normalizeDomain(raw.host || raw.hostname || fallbackHost || '');
      if (!host) return null;
    }

    const selector = String(raw.selector || '').trim();
    if (!selectorIsStorable(selector)) return null;

    const pathResult = normalizePathResult(raw.path);
    if (!pathResult.ok) return null;
    const path = pathResult.value;
    const createdAt = Number.isFinite(raw.createdAt) && raw.createdAt > 0
      ? raw.createdAt
      : Date.now();
    let id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 120) : '';
    if (!id) {
      id = fallbackId || stableId(
        'rule',
        `${host}\u0000${scope}\u0000${path}\u0000${selector}\u0000${Number.isFinite(raw.createdAt) ? raw.createdAt : 0}`
      );
    }

    return {
      id,
      host,
      scope,
      selector,
      path,
      enabled: raw.enabled !== false,
      preview: String(raw.preview || '').trim().slice(0, MAX_PREVIEW_LENGTH),
      createdAt
    };
  }

  function ruleKey(rule) {
    return `${rule.host}\u0000${rule.scope}\u0000${rule.path}\u0000${rule.selector}`;
  }

  function dedupeRules(rules) {
    const ids = new Set();
    const keys = new Set();
    const out = [];
    for (const rule of rules) {
      if (!rule) continue;
      if (ids.has(rule.id) || keys.has(ruleKey(rule))) continue;
      ids.add(rule.id);
      keys.add(ruleKey(rule));
      out.push(rule);
    }
    return out;
  }

  function normalizeLegacyRules(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const out = [];
    const metaKeys = new Set(['rules', 'whitelist', 'settings', 'format', 'version', 'exportedAt']);
    for (const [host, list] of Object.entries(raw)) {
      if (metaKeys.has(host) || !Array.isArray(list)) continue;
      list.forEach((item, index) => {
        const selector = typeof item === 'string' ? item : item && item.selector;
        const fallbackId = stableId('legacy', `${host}\u0000${String(selector || '')}\u0000${index}`);
        const rule = normalizeRule(item, host, fallbackId);
        if (rule) out.push(rule);
      });
    }
    return dedupeRules(out);
  }

  function normalizeRulesPayload(raw) {
    const list = Array.isArray(raw)
      ? raw
      : (raw && typeof raw === 'object' && Array.isArray(raw.rules) ? raw.rules : null);
    if (!list) return null;
    const out = [];
    for (const item of list) {
      const rule = normalizeRule(item);
      if (rule) out.push(rule);
    }
    return dedupeRules(out);
  }

  function normalizeWhitelist(raw) {
    const values = Array.isArray(raw) ? raw : [];
    const out = new Set();
    for (const item of values) {
      const domain = normalizeDomain(item);
      if (domain) out.add(domain);
    }
    return Array.from(out).sort();
  }

  async function readStore() {
    const data = await api.storage.local.get({
      [RULES_KEY]: null,
      [LEGACY_RULES_KEY]: null,
      [WHITELIST_KEY]: []
    });
    let rules = normalizeRulesPayload(data[RULES_KEY]);
    if (rules === null) rules = normalizeLegacyRules(data[LEGACY_RULES_KEY]);
    return {
      rules,
      whitelist: normalizeWhitelist(data[WHITELIST_KEY])
    };
  }

  // Synchronous mirror of the rules store, readable before storage.local resolves.
  // The extension's localStorage is origin-scoped, so only extension pages see it.
  const UI_CACHE_KEY = 'iuxx.ui-cache.v2';

  function readUiCache() {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(UI_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.key !== UI_CACHE_KEY || !Array.isArray(parsed.rules)) return null;
      return {
        rules: normalizeRulesPayload(parsed.rules) || [],
        whitelist: normalizeWhitelist(parsed.whitelist)
      };
    } catch {
      return null;
    }
  }

  function writeUiCache(store) {
    if (!store) return;
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(UI_CACHE_KEY, JSON.stringify({
        key: UI_CACHE_KEY,
        savedAt: Date.now(),
        rules: Array.isArray(store.rules) ? store.rules : [],
        whitelist: Array.isArray(store.whitelist) ? store.whitelist : []
      }));
    } catch {
    }
  }

  async function readSettings() {
    const data = await api.storage.local.get({ [SETTINGS_KEY]: DEFAULT_SETTINGS });
    const raw = data[SETTINGS_KEY];
    return {
      keepPickerOpen: !!(raw && raw.keepPickerOpen === true),
      defaultScope: normalizePickScope(raw && raw.defaultScope)
    };
  }

  function normalizeBackup(raw) {
    let payload = raw;
    if (Array.isArray(payload)) payload = { rules: payload };
    if (!payload || typeof payload !== 'object') throw new Error('invalid backup');

    if ('format' in payload || 'version' in payload) {
      if (payload.format !== BACKUP_FORMAT ||
          !Number.isInteger(payload.version) ||
          payload.version < 1 ||
          payload.version > BACKUP_VERSION) {
        throw new Error('unsupported backup');
      }
    }

    let rules = [];
    let skipped = 0;
    if (Array.isArray(payload.rules)) {
      const ids = new Set();
      const keys = new Set();
      for (const item of payload.rules) {
        let rule = normalizeRule(item);
        if (!rule) {
          skipped += 1;
          continue;
        }
        if (ids.has(rule.id)) {
          rule = { ...rule, id: makeId('rule') };
        }
        const key = ruleKey(rule);
        if (keys.has(key)) {
          skipped += 1;
          continue;
        }
        ids.add(rule.id);
        keys.add(key);
        rules.push(rule);
      }
    } else if (payload.rules === undefined &&
        !('format' in payload) && !('version' in payload) &&
        !('whitelist' in payload) && !('settings' in payload)) {
      const legacyMetaKeys = new Set(['rules', 'whitelist', 'settings', 'format', 'version', 'exportedAt']);
      const candidates = Object.entries(payload).reduce((sum, [host, list]) => (
        sum + (!legacyMetaKeys.has(host) && Array.isArray(list) ? list.length : 0)
      ), 0);
      rules = normalizeLegacyRules(payload);
      skipped = Math.max(0, candidates - rules.length);
    } else {
      throw new Error('invalid backup');
    }

    const settings = {};
    if (payload.settings && typeof payload.settings === 'object') {
      if (typeof payload.settings.keepPickerOpen === 'boolean') {
        settings.keepPickerOpen = payload.settings.keepPickerOpen;
      }
      if (PICK_SCOPES.includes(payload.settings.defaultScope)) {
        settings.defaultScope = payload.settings.defaultScope;
      }
    }

    return {
      rules,
      skipped,
      whitelist: normalizeWhitelist(payload.whitelist),
      settings
    };
  }

  function utf8ByteLength(text) {
    return new TextEncoder().encode(String(text || '')).byteLength;
  }

  function backupSizeError(bytes) {
    const error = new Error('Backup exceeds the UTF-8 byte budget');
    error.code = 'backupTooLarge';
    error.bytes = bytes;
    error.limit = MAX_BACKUP_BYTES;
    return error;
  }

  function createBackupPayload(store, settings, exportedAt) {
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: exportedAt || new Date().toISOString(),
      rules: Array.isArray(store && store.rules) ? store.rules : [],
      whitelist: Array.isArray(store && store.whitelist) ? store.whitelist : [],
      settings: settings || { ...DEFAULT_SETTINGS }
    };
  }

  function serializeBackup(store, settings, exportedAt) {
    const text = JSON.stringify(createBackupPayload(store, settings, exportedAt), null, 2);
    const bytes = utf8ByteLength(text);
    if (bytes > MAX_BACKUP_BYTES) throw backupSizeError(bytes);
    return text;
  }

  function decodeBackupText(text) {
    const bytes = utf8ByteLength(text);
    if (bytes > MAX_BACKUP_BYTES) throw backupSizeError(bytes);
    try {
      const data = JSON.parse(text);
      return { data, parsed: normalizeBackup(data), bytes };
    } catch (error) {
      if (error && error.code === 'backupTooLarge') throw error;
      const invalid = new Error('Invalid backup');
      invalid.code = 'invalidBackup';
      throw invalid;
    }
  }

  function planImportBackup(store, parsed, mode) {
    const replace = mode === 'replace';
    if (replace && parsed.rules.length === 0 && Number(parsed.skipped) > 0) {
      return { ok: false, error: 'invalid', added: 0, skipped: parsed.skipped };
    }
    const currentRules = Array.isArray(store && store.rules) ? store.rules : [];
    const currentWhitelist = Array.isArray(store && store.whitelist) ? store.whitelist : [];
    const rules = replace ? [] : currentRules.slice();
    const existingIds = new Set(rules.map((rule) => rule.id));
    const existingKeys = new Set(rules.map(ruleKey));
    let added = 0;
    let skipped = Number.isInteger(parsed.skipped) ? parsed.skipped : 0;
    let limitError = '';

    for (const source of parsed.rules) {
      const rule = { ...source };
      const key = ruleKey(rule);
      if (existingKeys.has(key)) {
        skipped += 1;
        continue;
      }
      if (rules.length >= MAX_RULES_TOTAL ||
          countAnchorRules(rules, rule.host) >= MAX_RULES_PER_ANCHOR) {
        skipped += 1;
        if (replace && !limitError) {
          limitError = rules.length >= MAX_RULES_TOTAL ? 'limitTotal' : 'limit';
        }
        continue;
      }
      if (!rule.id || existingIds.has(rule.id)) rule.id = makeId();
      rules.push(rule);
      existingIds.add(rule.id);
      existingKeys.add(key);
      added += 1;
    }

    if (limitError) return { ok: false, error: limitError, added: 0, skipped };

    const mergedWhitelist = new Set(replace ? [] : currentWhitelist);
    for (const domain of parsed.whitelist) mergedWhitelist.add(domain);
    return {
      ok: true,
      rules,
      whitelist: normalizeWhitelist(Array.from(mergedWhitelist)),
      added,
      skipped,
      total: rules.length
    };
  }

  function matchingWhitelist(hostname, whitelist) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    if (!host) return '';
    let best = '';
    for (const entry of Array.isArray(whitelist) ? whitelist : []) {
      const domain = String(entry || '').toLowerCase().replace(/\.$/, '');
      if (!domain) continue;
      if (host === domain || host.endsWith('.' + domain)) {
        if (domain.length > best.length) best = domain;
      }
    }
    return best;
  }

  function isWhitelisted(hostname, whitelist) {
    return !!matchingWhitelist(hostname, whitelist);
  }

  function rulesForHost(rules, hostname) {
    return (Array.isArray(rules) ? rules : []).filter((rule) => ruleMatchesHost(rule, hostname));
  }

  function activeRulesForPage(rules, hostname, pathname, whitelisted) {
    if (whitelisted) return [];
    return (Array.isArray(rules) ? rules : []).filter((rule) => (
      rule.enabled !== false && ruleMatchesPage(rule, hostname, pathname)
    ));
  }

  function selectorsForPage(rules, hostname, pathname, whitelisted) {
    const seen = new Set();
    const out = [];
    for (const rule of activeRulesForPage(rules, hostname, pathname, whitelisted)) {
      const selector = typeof rule.selector === 'string' ? rule.selector.trim() : '';
      if (!selector || seen.has(selector)) continue;
      seen.add(selector);
      out.push(selector);
    }
    return out;
  }

  const PSEUDO_ELEMENT = /::|:(?:before|after|first-line|first-letter)(?![\w-])/i;

  function safeCssSelector(selector) {
    if (PSEUDO_ELEMENT.test(selector)) return selector;
    return `:is(${selector}):not(html):not(body):not(iuxx-picker-host):not(iuxx-toast-host)`;
  }

  function buildCss(selectors) {
    const seen = new Set();
    const lines = [];
    for (const selector of Array.isArray(selectors) ? selectors : []) {
      const value = typeof selector === 'string' ? selector.trim() : '';
      if (!value || seen.has(value) || !selectorIsStorable(value)) continue;
      seen.add(value);
      lines.push(`${safeCssSelector(value)} { display: none !important; }`);
    }
    return lines.join('\n');
  }

  function countAnchorRules(rules, host) {
    if (host === '*') {
      return (Array.isArray(rules) ? rules : []).filter((rule) => rule.scope === 'global').length;
    }
    return (Array.isArray(rules) ? rules : []).filter((rule) => (
      rule.scope !== 'global' && rule.host === host
    )).length;
  }

  function relatedAnchorStats(rules, hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    const base = baseDomainOf(host);
    const anchors = new Map();
    for (const rule of Array.isArray(rules) ? rules : []) {
      if (!rule) continue;
      const global = rule.scope === 'global';
      const related = global || rule.host === host || rule.host === base ||
        (rule.scope === 'domain' && ruleMatchesHost(rule, host));
      if (!related) continue;
      const anchor = global ? '*' : rule.host;
      const priority = !global && rule.host === host ? 2 : (global ? 0 : 1);
      const current = anchors.get(anchor) || { host: anchor, count: 0, priority };
      current.count += 1;
      anchors.set(anchor, current);
    }
    const ordered = Array.from(anchors.values()).sort((a, b) => (
      b.count - a.count || b.priority - a.priority || a.host.localeCompare(b.host)
    ));
    const best = ordered[0] || { host, count: 0, priority: 2 };
    return {
      host: best.host,
      count: best.count,
      anchors: ordered.map(({ host: anchor, count }) => ({ host: anchor, count }))
    };
  }

  function pluralMessageKey(base, count) {
    return count === 1 ? base + 'One' : base;
  }

  function pickerKeyAction(key, mode, hasTarget, hasSelection) {
    if (key === 'Escape') return 'exit';
    if (mode === 'zap') {
      return (key === 'Delete' || key === 'Backspace') && hasTarget ? 'zap' : null;
    }
    if (key === 'ArrowLeft') return hasTarget ? 'previous' : null;
    if (key === 'ArrowRight') return hasTarget ? 'next' : null;
    if (key === 'ArrowUp') return hasSelection ? 'grow' : null;
    if (key === 'ArrowDown') return hasSelection ? 'shrink' : null;
    if (key === 'Enter' || key === ' ') {
      if (hasSelection && key === 'Enter') return 'confirm';
      if (!hasSelection && hasTarget) return 'select';
    }
    return null;
  }

  function undoLatest(entries, restore) {
    if (!Array.isArray(entries) || !entries.length || typeof restore !== 'function') {
      return { ok: false, reason: 'empty', remaining: 0 };
    }
    const entry = entries[entries.length - 1];
    const result = restore(entry);
    if (result === false) return { ok: false, reason: 'failed', remaining: entries.length };
    entries.pop();
    return { ok: true, restored: result !== 'missing', remaining: entries.length };
  }

  const EPHEMERAL_CLASSES = new Set([
    'active', 'selected', 'open', 'opened', 'show', 'shown', 'visible', 'hidden',
    'focus', 'focused', 'hover', 'hovered', 'expanded', 'collapsed', 'disabled',
    'enabled', 'current', 'playing', 'loaded', 'loading', 'dragging'
  ]);

  function looksHashedClass(name) {
    if (name.length > 40) return true;
    const parts = name.split(/[-_]+/).filter(Boolean);
    const tail = parts[parts.length - 1] || '';
    if (tail.length >= 4 && /^[a-z0-9]+$/i.test(tail) && /\d/.test(tail) && /[a-z]/i.test(tail)) return true;
    return false;
  }

  function looksDynamicId(id) {
    if (id.length > 64) return true;
    if (/^\d/.test(id)) return true;
    if (/:r[0-9a-z]+:/i.test(id)) return true;
    if (/^(?:ember|react|radix|mui|headlessui|downshift|ng|vue|svelte)-?\d{2,}$/i.test(id)) return true;
    if (/[0-9a-f]{8}-[0-9a-f]{4}-[1-5]?[0-9a-f]{3}-[89ab]?[0-9a-f]{3}-[0-9a-f]{12}/i.test(id)) return true;
    if (/(?:^|[-_])(?:id|uid|uuid|guid)[-_]?[0-9a-f]{6,}$/i.test(id)) return true;
    return false;
  }

  function stableClasses(el) {
    const names = Array.from(el.classList)
      .filter((name) => !!name && !/^\d/.test(name) && !looksHashedClass(name));
    const preferred = names.filter((name) => !EPHEMERAL_CLASSES.has(name.toLowerCase()));
    return (preferred.length ? preferred : names).slice(0, 3);
  }

  function describeElement(el) {
    if (!(el instanceof Element)) return '';
    let text = el.localName;
    if (el.id) text += '#' + el.id;
    const classes = Array.from(el.classList).slice(0, 2);
    if (classes.length) text += '.' + classes.join('.');
    return text.slice(0, 80);
  }

  function t(key, substitutions) {
    if (!api.i18n || typeof api.i18n.getMessage !== 'function') return key;
    try {
      const message = api.i18n.getMessage(key, substitutions);
      return message || key;
    } catch {
      return key;
    }
  }

  function ruleScopeLabel(rule) {
    if (rule && rule.scope === 'global') return t('scopeGlobal');
    if (rule && rule.scope === 'domain') return t('scopeDomain');
    return t('scopeHost');
  }

  function buildRuleText(rule) {
    if (!rule) return null;
    const text = document.createElement('div');
    text.className = 'rule-text';

    const preview = document.createElement('div');
    preview.className = 'rule-preview';
    preview.textContent = rule.preview || t('blockedElement');
    preview.title = rule.preview || '';

    const selector = document.createElement('div');
    selector.className = 'rule-selector';
    selector.textContent = rule.selector;
    selector.title = rule.selector;

    const meta = document.createElement('div');
    meta.className = 'rule-meta';
    const scope = document.createElement('span');
    scope.className = 'rule-badge';
    scope.textContent = ruleScopeLabel(rule);
    meta.appendChild(scope);

    if (rule.path) {
      const path = document.createElement('span');
      path.className = 'rule-badge path';
      path.textContent = rule.path;
      path.title = t('pathBadgeTitle');
      meta.appendChild(path);
    }
    if (rule.enabled === false) {
      const disabled = document.createElement('span');
      disabled.className = 'rule-badge disabled';
      disabled.textContent = t('ruleDisabled');
      meta.appendChild(disabled);
    }

    text.append(preview, selector, meta);
    return text;
  }

  function createRuleRow(rule, options) {
    const opts = options || {};
    const row = document.createElement('li');
    row.className = (opts.rowClass || 'rule-row') + (rule.enabled === false ? ' off' : '');

    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'rule-toggle';
    toggleLabel.title = t('ruleEnabledTitle');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = rule.enabled !== false;
    toggle.setAttribute('aria-label', t('ruleEnabledTitle'));
    toggle.addEventListener('change', () => opts.onToggle(rule, toggle));
    toggleLabel.appendChild(toggle);

    const actions = document.createElement('div');
    actions.className = 'rule-actions';
    for (const action of opts.actions || []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = action.className || 'rule-act';
      button.textContent = action.text || '';
      if (action.ariaLabel) button.setAttribute('aria-label', action.ariaLabel);
      for (const [name, value] of Object.entries(action.dataset || {})) {
        button.dataset[name] = value;
      }
      if (typeof action.onClick === 'function') {
        button.addEventListener('click', () => action.onClick(button));
      }
      actions.appendChild(button);
    }

    row.append(toggleLabel, buildRuleText(rule), actions);
    return row;
  }

  function createUndoBar(options) {
    const { bar, text, button } = options;
    const duration = options.duration || 8000;
    let timer = 0;
    let action = null;

    function hide() {
      clearTimeout(timer);
      timer = 0;
      action = null;
      if (bar) bar.classList.add('hidden');
    }

    function arm(ms) {
      clearTimeout(timer);
      timer = setTimeout(hide, ms);
    }

    function show(message, undoAction) {
      if (!bar || !text || !button) return;
      clearTimeout(timer);
      action = typeof undoAction === 'function' ? undoAction : null;
      text.textContent = message || '';
      button.textContent = t('undo');
      button.disabled = !action;
      bar.classList.remove('hidden');
      arm(duration);
    }

    function showStaleResult(message) {
      text.textContent = `${text.textContent} ${message}`.trim();
      if (bar) bar.classList.remove('hidden');
      if (!action) button.disabled = true;
      arm(6000);
    }

    if (button) {
      button.addEventListener('click', async () => {
        if (!action || button.disabled) return;
        const current = action;
        clearTimeout(timer);
        timer = 0;
        button.disabled = true;
        try {
          const result = await current();
          if (result === false) throw new Error('failed');
          const message = result && typeof result === 'object' && result.message
            ? result.message
            : (typeof result === 'string' && result ? result : t('undone'));
          if (action === current) {
            action = null;
            text.textContent = message;
            arm(3600);
          } else {
            showStaleResult(message);
          }
        } catch {
          if (action === current) {
            text.textContent = t('undoFailed');
            button.disabled = false;
          } else {
            showStaleResult(t('undoFailed'));
          }
        }
      });
    }

    return { show, hide };
  }

  function applyI18n(root) {
    const scope = root || (typeof document !== 'undefined' ? document : null);
    if (!scope) return;
    const doc = scope.ownerDocument || scope;
    if (doc.documentElement && api.i18n && typeof api.i18n.getUILanguage === 'function') {
      doc.documentElement.lang = api.i18n.getUILanguage();
    }
    for (const el of scope.querySelectorAll('[data-i18n]')) {
      el.textContent = t(el.getAttribute('data-i18n'));
    }
    for (const el of scope.querySelectorAll('[data-i18n-title]')) {
      el.title = t(el.getAttribute('data-i18n-title'));
    }
    for (const el of scope.querySelectorAll('[data-i18n-aria-label]')) {
      el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria-label')));
    }
    for (const el of scope.querySelectorAll('[data-i18n-placeholder]')) {
      el.placeholder = t(el.getAttribute('data-i18n-placeholder'));
    }
  }

  globalThis.IUXX = {
    api,
    RULES_KEY,
    LEGACY_RULES_KEY,
    WHITELIST_KEY,
    SETTINGS_KEY,
    BACKUP_FORMAT,
    BACKUP_VERSION,
    MAX_RULES_PER_ANCHOR,
    MAX_RULES_TOTAL,
    MAX_SELECTOR_LENGTH,
    MAX_PATH_LENGTH,
    MAX_PREVIEW_LENGTH,
    MAX_BACKUP_BYTES,
    SCOPES,
    PICK_SCOPES,
    DEFAULT_SETTINGS,
    hostOfUrl,
    normalizeDomain,
    normalizePath,
    normalizePathResult,
    normalizeScope,
    normalizePickScope,
    baseDomainOf,
    baseDomainInfo,
    ruleTargetForScope,
    normalizeRule,
    ruleKey,
    normalizeLegacyRules,
    normalizeRulesPayload,
    normalizeWhitelist,
    normalizeBackup,
    utf8ByteLength,
    createBackupPayload,
    serializeBackup,
    decodeBackupText,
    planImportBackup,
    selectorIsStorable,
    selectorHasWholePageRisk,
    selectorTargetsRoot,
    stableId,
    makeId,
    looksHashedClass,
    looksDynamicId,
    stableClasses,
    ruleMatchesHost,
    ruleMatchesPath,
    ruleMatchesPage,
    rulesForHost,
    activeRulesForPage,
    selectorsForPage,
    safeCssSelector,
    buildCss,
    countAnchorRules,
    relatedAnchorStats,
    pluralMessageKey,
    pickerKeyAction,
    undoLatest,
    matchingWhitelist,
    isWhitelisted,
    readStore,
    readSettings,
    readUiCache,
    writeUiCache,
    describeElement,
    ruleScopeLabel,
    buildRuleText,
    createRuleRow,
    createUndoBar,
    t,
    applyI18n
  };
})();