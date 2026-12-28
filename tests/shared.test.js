'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

let stored = {};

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
    }
  },
  i18n: {
    getMessage(key) {
      return key;
    }
  }
};

require('../src/shared.js');

const {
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
  normalizeRulesPayload,
  normalizeLegacyRules,
  normalizeWhitelist,
  normalizeBackup,
  serializeBackup,
  decodeBackupText,
  planImportBackup,
  utf8ByteLength,
  selectorIsStorable,
  ruleMatchesHost,
  ruleMatchesPath,
  ruleMatchesPage,
  countAnchorRules,
  relatedAnchorStats,
  pluralMessageKey,
  pickerKeyAction,
  undoLatest,
  createUndoBar,
  matchingWhitelist,
  isWhitelisted,
  readStore,
  readSettings,
  readUiCache,
  writeUiCache,
  buildCss,
  looksHashedClass,
  looksDynamicId,
  stableClasses,
  RULES_KEY,
  WHITELIST_KEY,
  SETTINGS_KEY,
  MAX_BACKUP_BYTES,
  MAX_PATH_LENGTH
} = globalThis.IUXX;

test('hostOfUrl only accepts http and https', () => {
  assert.equal(hostOfUrl('https://Example.COM/path'), 'example.com');
  assert.equal(hostOfUrl('http://example.com.'), 'example.com');
  assert.equal(hostOfUrl('ftp://example.com'), '');
  assert.equal(hostOfUrl('not a url'), '');
});

test('normalizeDomain handles URLs, wildcards, and invalid input', () => {
  assert.equal(normalizeDomain('https://Sub.Example.com/page'), 'sub.example.com');
  assert.equal(normalizeDomain('*.example.com'), 'example.com');
  assert.equal(normalizeDomain(' Example.COM. '), 'example.com');
  assert.equal(normalizeDomain('ftp://example.com'), '');
  assert.equal(normalizeDomain(''), '');
  assert.equal(normalizeDomain('*'), '');
  assert.equal(normalizeDomain('https://*.example.com/path'), '');
});

test('normalizePath handles URLs, wildcards, and root paths', () => {
  assert.equal(normalizePath('https://example.com/watch?q=1'), '/watch');
  assert.equal(normalizePath('watch'), '/watch');
  assert.equal(normalizePath('/'), '');
  assert.equal(normalizePath('*'), '*');
  assert.equal(normalizePath('/watch/'), '/watch/');
});

test('baseDomainOf resolves the registrable domain', () => {
  assert.equal(baseDomainOf('www.example.com'), 'example.com');
  assert.equal(baseDomainOf('a.b.example.com'), 'example.com');
  assert.equal(baseDomainOf('example.com'), 'example.com');
  assert.equal(baseDomainOf('news.example.co.uk'), 'example.co.uk');
  assert.equal(baseDomainOf('shop.example.com.cn'), 'example.com.cn');
  assert.equal(baseDomainOf('user.github.io'), 'user.github.io');
  assert.equal(baseDomainOf('localhost'), 'localhost');
  assert.equal(baseDomainOf('127.0.0.1'), '127.0.0.1');
});

test('scope choices resolve to rule targets', () => {
  const host = 'www.example.com';
  assert.deepEqual(ruleTargetForScope('current', host), { host, scope: 'host' });
  assert.deepEqual(ruleTargetForScope('base', host), { host: 'example.com', scope: 'host' });
  assert.deepEqual(ruleTargetForScope('base-sub', host), { host: 'example.com', scope: 'domain' });
  assert.deepEqual(ruleTargetForScope('current-sub', host), { host, scope: 'domain' });
  assert.deepEqual(ruleTargetForScope('global', host), { host: '*', scope: 'global' });
  assert.deepEqual(ruleTargetForScope('bogus', host), { host, scope: 'host' });
  assert.equal(normalizePickScope('base'), 'base');
  assert.equal(normalizePickScope('bogus'), 'current');
});

test('rule host and path matching respects scopes', () => {
  assert.equal(ruleMatchesHost({ scope: 'host', host: 'example.com' }, 'example.com'), true);
  assert.equal(ruleMatchesHost({ scope: 'host', host: 'example.com' }, 'sub.example.com'), false);
  assert.equal(ruleMatchesHost({ scope: 'domain', host: 'example.com' }, 'sub.example.com'), true);
  assert.equal(ruleMatchesHost({ scope: 'global', host: '*' }, 'anything.test'), true);

  assert.equal(ruleMatchesPath({ path: '' }, '/any'), true);
  assert.equal(ruleMatchesPath({ path: '*' }, '/any'), true);
  assert.equal(ruleMatchesPath({ path: '/watch' }, '/watch'), true);
  assert.equal(ruleMatchesPath({ path: '/watch' }, '/watch/episode'), true);
  assert.equal(ruleMatchesPath({ path: '/watch' }, '/watching'), false);
  assert.equal(ruleMatchesPath({ path: '/watch*' }, '/watching'), true);
  assert.equal(ruleMatchesPage({ scope: 'domain', host: 'example.com', path: '/watch' }, 'sub.example.com', '/watch/1'), true);
});

test('whitelist matching uses the longest covering entry', () => {
  const whitelist = ['example.com', 'b.example.com'];
  assert.equal(matchingWhitelist('a.b.example.com', whitelist), 'b.example.com');
  assert.equal(isWhitelisted('a.b.example.com', whitelist), true);
  assert.equal(isWhitelisted('other.test', whitelist), false);
  assert.deepEqual(normalizeWhitelist(['B.Example.com', 'a.com', 'a.com']), ['a.com', 'b.example.com']);
});

test('normalizeRule applies defaults and rejects unsafe selector syntax', () => {
  const rule = normalizeRule({
    host: 'Example.com',
    selector: '.ad',
    preview: ' Ad '
  });
  assert.equal(rule.host, 'example.com');
  assert.equal(rule.scope, 'host');
  assert.equal(rule.selector, '.ad');
  assert.equal(rule.preview, 'Ad');
  assert.equal(rule.enabled, true);

  const globalRule = normalizeRule({ scope: 'global', selector: '.cookie' });
  assert.equal(globalRule.host, '*');

  assert.equal(normalizeRule({ scope: 'host', selector: '.ad {' }), null);
  assert.equal(normalizeRule({ scope: 'host', host: '', selector: '.ad' }), null);
});

test('rule payload normalization deduplicates rules', () => {
  const rules = normalizeRulesPayload({
    version: 2,
    rules: [
      { id: 'one', host: 'example.com', scope: 'host', selector: '.ad', path: '', enabled: true },
      { id: 'two', host: 'example.com', scope: 'host', selector: '.ad', path: '', enabled: true },
      { id: 'three', host: 'example.com', scope: 'host', selector: '.other', path: '', enabled: true }
    ]
  });
  assert.equal(rules.length, 2);
  assert.equal(new Set(rules.map((rule) => rule.id)).size, 2);
});

test('legacy rules and backup payloads are normalized', () => {
  const legacy = normalizeLegacyRules({
    'example.com': ['.ad', { selector: '.promo', preview: 'Promo' }]
  });
  assert.equal(legacy.length, 2);
  assert.equal(legacy.every((rule) => rule.host === 'example.com'), true);

  const backup = normalizeBackup({
    format: 'iuxx-backup',
    version: 2,
    rules: [{ host: 'example.com', scope: 'host', selector: '.ad' }],
    whitelist: ['example.com'],
    settings: { keepPickerOpen: true, defaultScope: 'current-sub' }
  });
  assert.equal(backup.rules.length, 1);
  assert.deepEqual(backup.whitelist, ['example.com']);
  assert.equal(backup.settings.keepPickerOpen, true);
  assert.equal(backup.settings.defaultScope, 'current-sub');
  assert.throws(() => normalizeBackup({ format: 'iuxx-backup', rules: 'nope' }));
  assert.throws(() => normalizeBackup({
    format: 'other-backup',
    version: 2,
    rules: []
  }));
  assert.throws(() => normalizeBackup({
    format: 'iuxx-backup',
    version: 999,
    rules: []
  }));
});

test('backup import keeps distinct rules that reuse an id', () => {
  const backup = normalizeBackup({
    format: 'iuxx-backup',
    version: 2,
    rules: [
      { id: 'same', host: 'example.com', selector: '.ad' },
      { id: 'same', host: 'example.com', selector: '.promo' }
    ]
  });
  assert.equal(backup.rules.length, 2);
  assert.equal(new Set(backup.rules.map((rule) => rule.id)).size, 2);
});

test('selector safety checks basic CSS syntax', () => {
  assert.equal(selectorIsStorable('.ad'), true);
  assert.equal(selectorIsStorable('   '), false);
  assert.equal(selectorIsStorable('.ad { display:none }'), false);
  assert.equal(selectorIsStorable('a\nb'), false);
});

test('buildCss deduplicates selectors and constrains the matched element', () => {
  const suffix = ':not(html):not(body):not(iuxx-picker-host):not(iuxx-toast-host)';
  const css = buildCss(['.ad', '.ad', '.promo {', '.cookie']);
  assert.equal(
    css,
    `:is(.ad)${suffix} { display: none !important; }\n:is(.cookie)${suffix} { display: none !important; }`
  );
  assert.equal(
    buildCss(['.ad::before']),
    '.ad::before { display: none !important; }'
  );
});

test('anchor limits count rules per host and global separately', () => {
  const rules = [
    { scope: 'host', host: 'example.com' },
    { scope: 'domain', host: 'example.com' },
    { scope: 'host', host: 'sub.example.com' },
    { scope: 'global', host: '*' }
  ];
  assert.equal(countAnchorRules(rules, 'example.com'), 2);
  assert.equal(countAnchorRules(rules, '*'), 1);
});

test('readStore and readSettings normalize storage values', async () => {
  stored = {
    [RULES_KEY]: { version: 2, rules: [{ host: 'example.com', scope: 'host', selector: '.ad' }] },
    [WHITELIST_KEY]: ['Example.com'],
    [SETTINGS_KEY]: { keepPickerOpen: true, defaultScope: 'base-sub' }
  };
  const store = await readStore();
  assert.equal(store.rules.length, 1);
  assert.equal(store.rules[0].host, 'example.com');
  assert.deepEqual(store.whitelist, ['example.com']);
  assert.deepEqual(await readSettings(), { keepPickerOpen: true, defaultScope: 'base-sub' });

  stored = { [SETTINGS_KEY]: { defaultScope: 'nope' } };
  assert.deepEqual(await readSettings(), { keepPickerOpen: false, defaultScope: 'current' });
});

test('UI cache round-trips the store and normalizes values', () => {
  writeUiCache({
    rules: [{ host: 'Example.com', scope: 'host', selector: '.ad', preview: ' Ad ' }],
    whitelist: ['Example.com']
  });
  const cached = readUiCache();
  assert.equal(cached.rules.length, 1);
  assert.equal(cached.rules[0].host, 'example.com');
  assert.equal(cached.rules[0].preview, 'Ad');
  assert.deepEqual(cached.whitelist, ['example.com']);

  writeUiCache({ rules: [], whitelist: [] });
  const cleared = readUiCache();
  assert.equal(cleared.rules.length, 0);
  assert.deepEqual(cleared.whitelist, []);
});

test('UI cache ignores corrupted or foreign payloads', () => {
  localStorage.setItem('iuxx.ui-cache.v2', '{not json');
  assert.equal(readUiCache(), null);
  localStorage.setItem('iuxx.ui-cache.v2', JSON.stringify({ key: 'other', rules: [] }));
  assert.equal(readUiCache(), null);
  localStorage.setItem('iuxx.ui-cache.v2', JSON.stringify({ key: 'iuxx.ui-cache.v2' }));
  assert.equal(readUiCache(), null);
});

test('selector heuristics ignore volatile ids and classes', () => {
  assert.equal(looksHashedClass('card-a1b2'), true);
  assert.equal(looksHashedClass('promo-banner'), false);
  assert.equal(looksDynamicId(':r1:'), true);
  assert.equal(looksDynamicId('ember-123'), true);
  assert.equal(looksDynamicId('id-abcdef'), true);
  assert.equal(looksDynamicId('main'), false);
  assert.equal(looksDynamicId('550e8400-e29b-41d4-a716-446655440000'), true);
});

test('stableClasses prefers non-ephemeral names', () => {
  const el = { classList: ['active', 'card', 'hero'] };
  assert.deepEqual(stableClasses(el), ['card', 'hero']);
  const onlyEphemeral = { classList: ['active', 'open'] };
  assert.deepEqual(stableClasses(onlyEphemeral), ['active', 'open']);
  const hashed = { classList: ['card-a1b2', 'layout'] };
  assert.deepEqual(stableClasses(hashed), ['layout']);
});

test('path normalization strips query and fragment and rejects overlong input', () => {
  assert.deepEqual(normalizePathResult('/watch?q=1#episode'), {
    ok: true,
    value: '/watch',
    error: '',
    stripped: true
  });
  assert.equal(normalizePath('/watch?q=1'), '/watch');
  assert.equal(normalizePathResult('/' + 'x'.repeat(MAX_PATH_LENGTH)).ok, false);
  assert.equal(normalizePathResult('/' + 'x'.repeat(MAX_PATH_LENGTH)).error, 'tooLong');
  assert.equal(normalizePathResult('/watch\n?q=1').ok, false);
  assert.equal(normalizeRule({
    host: 'example.com',
    selector: '.ad',
    path: '/' + 'x'.repeat(MAX_PATH_LENGTH)
  }), null);
});

test('base domains handle known public and private suffixes conservatively', () => {
  assert.equal(baseDomainOf('www.example.com.pl'), 'example.com.pl');
  assert.equal(baseDomainOf('www.example.com.ua'), 'example.com.ua');
  assert.equal(baseDomainOf('www.example.com'), 'example.com');
  assert.equal(baseDomainOf('news.example.co.uk'), 'example.co.uk');
  assert.equal(baseDomainOf('a.user.github.io'), 'user.github.io');
  assert.equal(baseDomainOf('a.tenant.vercel.app'), 'tenant.vercel.app');
  assert.equal(baseDomainOf('com.pl'), '');
  assert.equal(baseDomainInfo('www.example.co.uk').reliable, true);
  const unknown = baseDomainInfo('www.example.unknown-suffix');
  assert.equal(unknown.reliable, false);
  assert.equal(unknown.domain, 'www.example.unknown-suffix');
  assert.notEqual(unknown.domain, 'unknown-suffix');
  assert.deepEqual(ruleTargetForScope('base', 'www.example.com.pl'), {
    host: 'example.com.pl',
    scope: 'host'
  });
  assert.equal(ruleTargetForScope('base', 'www.example.unknown-suffix').host, 'www.example.unknown-suffix');
});

test('whole-page selector checks block broad roots without rejecting ordinary selectors', () => {
  for (const selector of [
    'body *', 'html *', 'body > *', 'html > body > *', '*', 'body', 'html.foo',
    'body[data-theme="dark"]', 'html > body.dark', ':is(body)', ':where(html.foo)',
    'html.foo *', 'body.dark > *', 'body *, .ad', '.ad, html *'
  ]) {
    assert.equal(selectorIsStorable(selector), false, selector);
  }
  for (const selector of [
    '.ad', 'body .ad', 'body > main .ad', 'body.foo .ad', 'main > *', '.content > *',
    ':is(.ad, .promo)', '.ad:not(.hidden, .ignored)', '[data-label=","]'
  ]) {
    assert.equal(selectorIsStorable(selector), true, selector);
  }
});

test('backup decoder uses UTF-8 bytes across both sides of 2 MiB and the budget', () => {
  assert.equal(utf8ByteLength('界'), 3);
  const base = JSON.stringify({
    format: 'iuxx-backup',
    version: 2,
    rules: [],
    whitelist: [],
    settings: {}
  });
  const padded = (bytes) => base + ' '.repeat(bytes - utf8ByteLength(base));
  assert.equal(decodeBackupText(padded(2 * 1024 * 1024 - 1)).bytes, 2 * 1024 * 1024 - 1);
  assert.equal(decodeBackupText(padded(2 * 1024 * 1024 + 1)).bytes, 2 * 1024 * 1024 + 1);
  assert.equal(decodeBackupText(padded(MAX_BACKUP_BYTES)).bytes, MAX_BACKUP_BYTES);
  assert.throws(
    () => decodeBackupText(padded(MAX_BACKUP_BYTES + 1)),
    (error) => error.code === 'backupTooLarge' && error.bytes === MAX_BACKUP_BYTES + 1
  );
});

test('2000 maximum-length selectors survive an export and replace-import round trip', () => {
  const selector = '.' + 'x'.repeat(1023);
  const rules = Array.from({ length: 2000 }, (_, index) => ({
    id: `rule-${index}`,
    host: `h${index}.example`,
    scope: 'host',
    selector,
    path: '',
    enabled: true,
    preview: '',
    createdAt: index + 1
  }));
  const text = serializeBackup(
    { rules, whitelist: ['example.com'] },
    { keepPickerOpen: true, defaultScope: 'current-sub' },
    '2026-01-01T00:00:00.000Z'
  );
  assert.ok(utf8ByteLength(text) > 2 * 1024 * 1024);
  assert.ok(utf8ByteLength(text) <= MAX_BACKUP_BYTES);
  const decoded = decodeBackupText(text);
  const plan = planImportBackup({ rules: [], whitelist: [] }, decoded.parsed, 'replace');
  assert.equal(plan.ok, true);
  assert.equal(plan.added, 2000);
  assert.equal(plan.skipped, 0);
  assert.equal(plan.total, 2000);
  assert.equal(plan.rules.every((rule) => rule.selector.length === 1024), true);
  assert.deepEqual(plan.whitelist, ['example.com']);
});

test('5000 rules with maximum-length fields survive an export and replace-import round trip', () => {
  const selector = '.' + 'x'.repeat(1023);
  const labels = Array.from({ length: 4 }, () => 'h'.repeat(50)).join('.');
  const rules = Array.from({ length: 5000 }, (_, index) => ({
    id: `large-${index}-` + 'i'.repeat(100),
    host: `h${index}.${labels}.example`,
    scope: 'host',
    selector,
    path: '/' + 'p'.repeat(199),
    enabled: true,
    preview: 'v'.repeat(120),
    createdAt: index + 1
  }));
  const text = serializeBackup(
    { rules, whitelist: [] },
    { keepPickerOpen: false, defaultScope: 'current' },
    '2026-01-01T00:00:00.000Z'
  );
  assert.ok(utf8ByteLength(text) <= MAX_BACKUP_BYTES);
  const decoded = decodeBackupText(text);
  const plan = planImportBackup({ rules: [], whitelist: [] }, decoded.parsed, 'replace');
  assert.equal(plan.ok, true);
  assert.equal(plan.added, 5000);
  assert.equal(plan.skipped, 0);
  assert.equal(plan.total, 5000);
});

test('export checks the UTF-8 budget before creating a file', () => {
  assert.throws(
    () => serializeBackup({
      rules: [],
      whitelist: ['x'.repeat(MAX_BACKUP_BYTES)]
    }, { keepPickerOpen: false, defaultScope: 'current' }),
    (error) => error.code === 'backupTooLarge' && error.bytes > MAX_BACKUP_BYTES
  );
});

test('backup planning reports invalid and duplicate rules instead of hiding skips', () => {
  const parsed = normalizeBackup({
    format: 'iuxx-backup',
    version: 2,
    rules: [
      { id: 'one', host: 'example.com', selector: '.ad' },
      { id: 'two', host: 'example.com', selector: '.ad' },
      { id: 'bad', host: 'example.com', selector: '.bad {' },
      { id: 'root', host: 'example.com', selector: 'body *' }
    ]
  });
  assert.equal(parsed.skipped, 3);
  const plan = planImportBackup({ rules: [], whitelist: [] }, parsed, 'replace');
  assert.equal(plan.ok, true);
  assert.equal(plan.added, 1);
  assert.equal(plan.skipped, 3);
  assert.equal(plan.total, 1);
});

test('an all-invalid replace backup is rejected rather than treated as empty', () => {
  const original = normalizeRule({ id: 'keep', host: 'example.com', selector: '.keep' });
  const parsed = normalizeBackup({
    format: 'iuxx-backup',
    version: 2,
    rules: [
      { host: 'new.example', selector: '.bad {' },
      { host: 'new.example', selector: 'body *' }
    ],
    whitelist: []
  });
  assert.equal(parsed.rules.length, 0);
  assert.equal(parsed.skipped, 2);
  const store = { rules: [original], whitelist: ['example.com'] };
  const plan = planImportBackup(store, parsed, 'replace');
  assert.equal(plan.ok, false);
  assert.equal(plan.error, 'invalid');
  assert.deepEqual(store.rules, [original]);
  assert.deepEqual(store.whitelist, ['example.com']);
});

test('popup anchor statistics include exact, base, domain, and global anchors', () => {
  const rules = [
    { id: 'exact', host: 'www.example.com', scope: 'host' },
    { id: 'base', host: 'example.com', scope: 'host' },
    { id: 'domain', host: 'example.com', scope: 'domain' },
    { id: 'global-1', host: '*', scope: 'global' },
    { id: 'global-2', host: '*', scope: 'global' },
    { id: 'other', host: 'other.test', scope: 'host' }
  ];
  const stats = relatedAnchorStats(rules, 'www.example.com');
  const counts = new Map(stats.anchors.map((anchor) => [anchor.host, anchor.count]));
  assert.equal(counts.get('www.example.com'), 1);
  assert.equal(counts.get('example.com'), 2);
  assert.equal(counts.get('*'), 2);
  assert.equal(counts.has('other.test'), false);
  assert.equal(stats.host, 'example.com');
  assert.equal(stats.count, 2);
});

test('picker keyboard mapping supports a mouse-free blocking and zap flow', () => {
  assert.equal(pickerKeyAction('Enter', 'block', true, false), 'select');
  assert.equal(pickerKeyAction('ArrowRight', 'block', true, false), 'next');
  assert.equal(pickerKeyAction('ArrowLeft', 'block', true, true), 'previous');
  assert.equal(pickerKeyAction('ArrowUp', 'block', true, true), 'grow');
  assert.equal(pickerKeyAction('ArrowDown', 'block', true, true), 'shrink');
  assert.equal(pickerKeyAction('Enter', 'block', true, true), 'confirm');
  assert.equal(pickerKeyAction('Delete', 'zap', true, false), 'zap');
  assert.equal(pickerKeyAction('Backspace', 'zap', true, false), 'zap');
  assert.equal(pickerKeyAction('Escape', 'zap', true, false), 'exit');
  assert.equal(pluralMessageKey('matchCount', 1), 'matchCountOne');
  assert.equal(pluralMessageKey('matchCount', 2), 'matchCount');
});

test('undo history restores B then A and retains an entry after a failed restore', () => {
  const restored = [];
  const entries = ['A', 'B'];
  const second = undoLatest(entries, (entry) => {
    restored.push(entry);
    return true;
  });
  assert.deepEqual(second, { ok: true, restored: true, remaining: 1 });
  const first = undoLatest(entries, (entry) => {
    restored.push(entry);
    return true;
  });
  assert.deepEqual(first, { ok: true, restored: true, remaining: 0 });
  assert.deepEqual(restored, ['B', 'A']);
  entries.push('C');
  const failed = undoLatest(entries, () => false);
  assert.deepEqual(failed, { ok: false, reason: 'failed', remaining: 1 });
  assert.deepEqual(entries, ['C']);
});

test('undo bar keeps asynchronous bulk feedback visible and cancels its hide timer', async () => {
  let clickHandler = null;
  const classes = new Set();
  const bar = {
    classList: {
      add(value) { classes.add(value); },
      remove(value) { classes.delete(value); }
    }
  };
  const text = { textContent: '' };
  const button = {
    disabled: false,
    textContent: '',
    addEventListener(type, listener) {
      if (type === 'click') clickHandler = listener;
    }
  };
  const undo = createUndoBar({ bar, text, button, duration: 10 });
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  undo.show('Deleted 2 rules.', () => pending);
  const clicking = clickHandler();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(classes.has('hidden'), false);
  release({ message: 'Undo partial: 1 restored, 1 skipped.' });
  await clicking;
  assert.equal(text.textContent, 'Undo partial: 1 restored, 1 skipped.');
  undo.hide();
});