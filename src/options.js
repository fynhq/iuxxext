(function () {
  'use strict';

  const {
    api,
    t,
    readStore,
    readSettings,
    normalizeDomain,
    normalizePath,
    normalizeBackup,
    selectorIsStorable,
    selectorTargetsRoot,
    createRuleRow,
    createUndoBar,
    SETTINGS_KEY
  } = IUXX;

  const els = {
    tabs: document.getElementById('tabs'),
    panels: {
      rules: document.getElementById('panel-rules'),
      exceptions: document.getElementById('panel-exceptions'),
      general: document.getElementById('panel-general')
    },
    form: document.getElementById('wl-form'),
    input: document.getElementById('wl-input'),
    addButton: document.getElementById('wl-add'),
    error: document.getElementById('wl-error'),
    whitelist: document.getElementById('wl-list'),
    whitelistEmpty: document.getElementById('wl-empty'),
    whitelistCount: document.getElementById('whitelist-count'),
    version: document.getElementById('app-version'),
    rulesRoot: document.getElementById('rules-root'),
    rulesEmpty: document.getElementById('rules-empty'),
    rulesCount: document.getElementById('rules-count'),
    limitWarning: document.getElementById('limit-warning'),
    rulesStatus: document.getElementById('rules-status'),
    search: document.getElementById('rule-search'),
    searchCount: document.getElementById('search-count'),
    keepOpen: document.getElementById('keep-open'),
    defaultScope: document.getElementById('default-scope'),
    behaviorStatus: document.getElementById('behavior-status'),
    ruleDialog: document.getElementById('rule-dialog'),
    ruleForm: document.getElementById('rule-form'),
    ruleFormTitle: document.getElementById('rule-form-title'),
    ruleHost: document.getElementById('rule-host'),
    ruleScope: document.getElementById('rule-scope'),
    ruleSelector: document.getElementById('rule-selector'),
    rulePath: document.getElementById('rule-path'),
    rulePreview: document.getElementById('rule-preview'),
    ruleSubmit: document.getElementById('rule-submit'),
    ruleCancel: document.getElementById('rule-cancel'),
    ruleAddBtn: document.getElementById('rule-add'),
    ruleClose: document.getElementById('rule-close'),
    ruleError: document.getElementById('rule-error'),
    exportBtn: document.getElementById('export-btn'),
    importBtn: document.getElementById('import-btn'),
    importMode: document.getElementById('import-mode'),
    importFile: document.getElementById('import-file'),
    backupStatus: document.getElementById('backup-status'),
    undoBar: document.getElementById('undo-bar'),
    undoText: document.getElementById('undo-text'),
    undoBtn: document.getElementById('undo-btn')
  };

  const TAB_NAMES = ['rules', 'exceptions', 'general'];
  let currentTab = 'rules';
  let store = { rules: [], whitelist: [] };
  let settings = { keepPickerOpen: false, defaultScope: 'current' };
  let editingId = null;
  let search = '';
  let searchTimer = 0;
  let renderTimer = 0;
  let pendingReload = false;
  let errorTimer = 0;
  let importBusy = false;
  const expandedHosts = new Set();
  const statusTimers = new WeakMap();
  const undo = createUndoBar({
    bar: els.undoBar,
    text: els.undoText,
    button: els.undoBtn
  });

  IUXX.applyI18n();
  els.undoBtn.textContent = t('undo');
  setVersion();

  init();

  function setVersion() {
    try {
      const manifest = api.runtime.getManifest();
      els.version.textContent = t('footerVersion', [String(manifest.version || '')]);
    } catch {
      els.version.textContent = '';
    }
  }

  async function init() {
    initTabs();
    bindEvents();
    api.storage.onChanged.addListener(onStorageChanged);

    const cached = IUXX.readUiCache();
    if (cached) {
      store = cached;
      render();
    } else {
      els.rulesEmpty.textContent = t('loading');
      els.rulesEmpty.classList.remove('hidden');
    }

    await Promise.all([load(), loadSettings()]);
    render();
    updateFormForScope();
  }

  function initTabs() {
    activateTab(tabFromHash());
  }

  function tabFromHash() {
    const name = String(location.hash || '').replace(/^#/, '').toLowerCase();
    return TAB_NAMES.includes(name) ? name : 'rules';
  }

  function tabButton(name) {
    return els.tabs ? els.tabs.querySelector(`[data-tab="${name}"]`) : null;
  }

  function activateTab(name, options) {
    const opts = options || {};
    const target = TAB_NAMES.includes(name) ? name : 'rules';
    currentTab = target;
    for (const tabName of TAB_NAMES) {
      const button = tabButton(tabName);
      const panel = els.panels[tabName];
      const selected = tabName === target;
      if (button) {
        button.setAttribute('aria-selected', selected ? 'true' : 'false');
        button.tabIndex = selected ? 0 : -1;
      }
      if (panel) panel.classList.toggle('hidden', !selected);
    }
    const hash = '#' + target;
    if (opts.updateHash !== false && location.hash !== hash) {
      try {
        history.replaceState(null, '', hash);
      } catch {
        location.hash = target;
      }
    }
    if (opts.focus) {
      const button = tabButton(target);
      if (button) button.focus();
    }
  }

  function onTabClick(event) {
    if (!event.target || typeof event.target.closest !== 'function') return;
    const button = event.target.closest('[data-tab]');
    if (!button || !els.tabs.contains(button)) return;
    activateTab(button.dataset.tab);
  }

  function onTabKeydown(event) {
    const key = event.key;
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
    const index = TAB_NAMES.indexOf(currentTab);
    let next = index;
    if (key === 'ArrowLeft') next = (index - 1 + TAB_NAMES.length) % TAB_NAMES.length;
    else if (key === 'ArrowRight') next = (index + 1) % TAB_NAMES.length;
    else if (key === 'Home') next = 0;
    else next = TAB_NAMES.length - 1;
    event.preventDefault();
    activateTab(TAB_NAMES[next], { focus: true });
  }

  function onHashChange() {
    activateTab(tabFromHash(), { updateHash: false });
  }

  function bindEvents() {
    els.tabs.addEventListener('click', onTabClick);
    els.tabs.addEventListener('keydown', onTabKeydown);
    window.addEventListener('hashchange', onHashChange);
    els.form.addEventListener('submit', onAddWhitelist);
    els.whitelist.addEventListener('click', onWhitelistClick);
    els.rulesRoot.addEventListener('click', onRuleClick);
    els.keepOpen.addEventListener('change', onKeepOpenChange);
    els.defaultScope.addEventListener('change', onDefaultScopeChange);
    els.ruleForm.addEventListener('submit', onRuleSubmit);
    els.ruleCancel.addEventListener('click', resetRuleForm);
    els.ruleAddBtn.addEventListener('click', openAddRuleFormHandler);
    els.ruleClose.addEventListener('click', resetRuleForm);
    els.ruleDialog.addEventListener('click', onRuleDialogClick);
    els.ruleDialog.addEventListener('cancel', resetRuleForm);
    els.ruleDialog.addEventListener('close', onRuleDialogClose);
    els.ruleScope.addEventListener('change', updateFormForScope);
    els.search.addEventListener('input', () => {
      search = els.search.value.trim().toLowerCase();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(renderRules, 120);
    });
    els.exportBtn.addEventListener('click', onExport);
    els.importBtn.addEventListener('click', () => els.importFile.click());
    els.importFile.addEventListener('change', onImportFile);
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local') return;
    if (SETTINGS_KEY in changes) {
      loadSettings().catch(() => {});
    }
    if (!(IUXX.RULES_KEY in changes) &&
        !(IUXX.LEGACY_RULES_KEY in changes) &&
        !(IUXX.WHITELIST_KEY in changes)) {
      return;
    }
    scheduleRender(true);
  }

  function scheduleRender(reload) {
    if (reload) pendingReload = true;
    if (renderTimer) return;
    renderTimer = setTimeout(async () => {
      renderTimer = 0;
      if (pendingReload) {
        pendingReload = false;
        await load();
      }
      render();
    }, 60);
  }

  async function load() {
    try {
      store = await readStore();
      IUXX.writeUiCache(store);
    } catch {
    }
  }

  async function loadSettings() {
    try {
      settings = await readSettings();
    } catch {
      settings = { ...IUXX.DEFAULT_SETTINGS };
    }
    els.keepOpen.checked = settings.keepPickerOpen;
    els.defaultScope.value = settings.defaultScope;
  }

  function ruleCount(count) {
    return t(count === 1 ? 'ruleCountOne' : 'ruleCountMany', [String(count)]);
  }

  function setStatus(el, text, isError) {
    const prev = statusTimers.get(el);
    if (prev) clearTimeout(prev);
    el.textContent = text || '';
    el.classList.toggle('error', !!isError);
    if (text) {
      statusTimers.set(el, setTimeout(() => {
        el.textContent = '';
        el.classList.remove('error');
      }, 5200));
    }
  }

  function showError(message) {
    clearTimeout(errorTimer);
    els.error.textContent = message;
    els.error.classList.remove('hidden');
    errorTimer = setTimeout(() => els.error.classList.add('hidden'), 4200);
  }

  function showRuleError(message) {
    els.ruleError.textContent = message || '';
    els.ruleError.classList.toggle('hidden', !message);
  }

  async function onAddWhitelist(event) {
    event.preventDefault();
    const domain = normalizeDomain(els.input.value);
    if (!domain) {
      showError(t('invalidDomain'));
      return;
    }
    els.error.classList.add('hidden');
    els.addButton.disabled = true;
    try {
      const result = await api.runtime.sendMessage({ type: 'SET_WHITELIST', domain, enabled: true });
      if (!result || !result.ok) throw new Error('failed');
      els.input.value = '';
      scheduleRender(true);
    } catch {
      showError(t('saveFailed'));
    } finally {
      els.addButton.disabled = false;
    }
  }

  async function onWhitelistClick(event) {
    const button = event.target && event.target.closest
      ? event.target.closest('button[data-domain]')
      : null;
    if (!button) return;
    const domain = button.dataset.domain;
    button.disabled = true;
    try {
      const result = await api.runtime.sendMessage({ type: 'SET_WHITELIST', domain, enabled: false });
      if (!result || !result.ok) throw new Error('failed');
      scheduleRender(true);
    } catch {
      button.disabled = false;
      showError(t('removeFailed'));
    }
  }

  function render() {
    renderWhitelist();
    renderRules();
  }

  function renderWhitelist() {
    const domains = store.whitelist.slice().sort();
    els.whitelistCount.textContent = String(domains.length);
    els.whitelistEmpty.classList.toggle('hidden', domains.length > 0);
    els.whitelist.textContent = '';
    for (const domain of domains) {
      const item = document.createElement('li');
      item.className = 'wl-item';

      const name = document.createElement('span');
      name.className = 'wl-domain';
      name.textContent = domain;
      name.title = domain;

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'wl-remove';
      button.textContent = t('remove');
      button.dataset.domain = domain;
      button.setAttribute('aria-label', t('removeFromWhitelistAria', [domain]));

      item.append(name, button);
      els.whitelist.appendChild(item);
    }
  }

  function matchesSearch(rule) {
    if (!search) return true;
    return [
      rule.host,
      rule.selector,
      rule.preview,
      rule.path,
      rule.scope
    ].some((value) => String(value || '').toLowerCase().includes(search));
  }

  function groupLabel(host) {
    return host === '*' ? t('allSites') : host;
  }

  function renderRules() {
    const total = store.rules.length;
    els.rulesCount.textContent = String(total);

    const filtered = store.rules.filter(matchesSearch);
    const groups = new Map();
    for (const rule of filtered) {
      if (!groups.has(rule.host)) groups.set(rule.host, []);
      groups.get(rule.host).push(rule);
    }

    const ordered = Array.from(groups.entries()).map(([host, rules]) => ({
      host,
      rules: rules.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    }));
    ordered.sort((a, b) => {
      if (a.host === '*') return 1;
      if (b.host === '*') return -1;
      return a.host.localeCompare(b.host);
    });

    if (search) {
      els.searchCount.textContent = t('searchCount', [String(filtered.length), String(total)]);
    } else {
      els.searchCount.textContent = '';
    }

    if (!total) {
      els.rulesEmpty.textContent = t('rulesEmpty');
      els.rulesEmpty.classList.remove('hidden');
    } else if (!filtered.length) {
      els.rulesEmpty.textContent = t('rulesNoMatch');
      els.rulesEmpty.classList.remove('hidden');
    } else {
      els.rulesEmpty.classList.add('hidden');
    }

    els.rulesRoot.textContent = '';
    for (const group of ordered) {
      if (!group.rules.length) continue;
      const details = document.createElement('details');
      details.className = 'domain-group';
      details.open = search ? true : expandedHosts.has(group.host);

      const head = document.createElement('summary');
      head.className = 'domain-head';
      const name = document.createElement('span');
      name.className = 'domain-name';
      name.textContent = groupLabel(group.host);
      name.title = groupLabel(group.host);
      const count = document.createElement('span');
      count.className = 'domain-count';
      count.textContent = ruleCount(group.rules.length);
      head.append(name, count);

      if (!search && group.rules.length >= Math.floor(IUXX.MAX_RULES_PER_ANCHOR * 0.8)) {
        const warn = document.createElement('span');
        warn.className = 'group-warn';
        warn.textContent = t('groupLimit', [
          String(group.rules.length),
          String(IUXX.MAX_RULES_PER_ANCHOR)
        ]);
        head.appendChild(warn);
      }

      const actions = document.createElement('div');
      actions.className = 'domain-actions';
      const anyEnabled = hostRules(group.host).some((rule) => rule.enabled !== false);
      const toggleAll = document.createElement('button');
      toggleAll.type = 'button';
      toggleAll.className = 'domain-act';
      toggleAll.dataset.groupAction = 'toggle';
      toggleAll.dataset.host = group.host;
      toggleAll.textContent = anyEnabled ? t('disableAll') : t('enableAll');
      toggleAll.title = t(anyEnabled ? 'disableAllTitle' : 'enableAllTitle', [groupLabel(group.host)]);
      toggleAll.setAttribute('aria-label', toggleAll.title);
      const deleteAll = document.createElement('button');
      deleteAll.type = 'button';
      deleteAll.className = 'domain-act danger';
      deleteAll.dataset.groupAction = 'delete';
      deleteAll.dataset.host = group.host;
      deleteAll.textContent = t('deleteAll');
      deleteAll.title = t('deleteAllTitle', [groupLabel(group.host)]);
      deleteAll.setAttribute('aria-label', deleteAll.title);
      actions.append(toggleAll, deleteAll);
      head.appendChild(actions);

      const body = document.createElement('div');
      body.className = 'domain-body';
      const list = document.createElement('ul');
      list.className = 'rule-list';
      const fillList = () => {
        if (list.childElementCount) return;
        for (const rule of group.rules) list.appendChild(buildRuleRow(rule));
      };
      body.appendChild(list);

      details.addEventListener('toggle', () => {
        if (details.open) {
          expandedHosts.add(group.host);
          fillList();
        } else {
          expandedHosts.delete(group.host);
        }
      });
      if (details.open) fillList();

      details.append(head, body);
      els.rulesRoot.appendChild(details);
    }

    renderLimitWarning();
  }

  function renderLimitWarning() {
    const total = store.rules.length;
    const limit = IUXX.MAX_RULES_TOTAL;
    let message = '';
    if (total >= Math.floor(limit * 0.8)) {
      message = t('ruleLimitTotalWarning', [String(total), String(limit)]);
    }
    els.limitWarning.textContent = message;
    els.limitWarning.classList.toggle('hidden', !message);
  }

  function buildRuleRow(rule) {
    return createRuleRow(rule, {
      rowClass: 'rule-row',
      onToggle: onRuleToggle,
      actions: [{
        className: 'rule-act',
        text: t('edit'),
        ariaLabel: t('editRuleAria'),
        dataset: { action: 'edit', ruleId: rule.id }
      }, {
        className: 'rule-act',
        text: t('copySelector'),
        dataset: { action: 'copy', ruleId: rule.id }
      }, {
        className: 'rule-act danger',
        text: t('delete'),
        ariaLabel: t('deleteRuleAria'),
        dataset: { action: 'delete', ruleId: rule.id }
      }]
    });
  }

  function findRule(id) {
    return store.rules.find((rule) => rule.id === id) || null;
  }

  function hostRules(host) {
    return store.rules.filter((rule) => (
      host === '*' ? rule.scope === 'global' : (rule.scope !== 'global' && rule.host === host)
    ));
  }

  function onRuleClick(event) {
    const button = event.target && event.target.closest
      ? event.target.closest('button')
      : null;
    if (!button) return;
    const groupAction = button.dataset.groupAction;
    if (groupAction) {
      event.preventDefault();
      event.stopPropagation();
      if (groupAction === 'toggle') onGroupToggle(button);
      else if (groupAction === 'delete') onGroupDelete(button);
      return;
    }
    const rule = findRule(button.dataset.ruleId);
    if (!rule || !button.dataset.action) return;
    if (button.dataset.action === 'edit') startEdit(rule);
    else if (button.dataset.action === 'copy') onCopySelector(rule, button);
    else if (button.dataset.action === 'delete') onDeleteRule(rule, button);
  }

  async function onGroupToggle(button) {
    const host = button.dataset.host || '';
    const rules = hostRules(host);
    if (!rules.length) return;
    const enable = !rules.some((rule) => rule.enabled !== false);
    button.disabled = true;
    try {
      const result = await api.runtime.sendMessage({
        type: 'SET_HOST_ENABLED',
        host,
        enabled: enable
      });
      if (!result || !result.ok) throw new Error('failed');
      setStatus(els.rulesStatus, t(enable ? 'groupEnabled' : 'groupDisabled', [
        String(result.updated || 0)
      ]));
      scheduleRender(true);
    } catch {
      button.disabled = false;
      setStatus(els.rulesStatus, t('toggleFailed'), true);
    }
  }

  async function onGroupDelete(button) {
    const host = button.dataset.host || '';
    const rules = hostRules(host);
    if (!rules.length) return;
    if (!window.confirm(t('groupDeleteConfirm', [groupLabel(host), String(rules.length)]))) return;
    button.disabled = true;
    try {
      const result = await api.runtime.sendMessage({ type: 'REMOVE_HOST_RULES', host });
      if (!result || !result.ok) throw new Error('failed');
      const removed = Array.isArray(result.removed) ? result.removed : rules;
      const removedIds = new Set(removed.map((rule) => rule.id));
      store.rules = store.rules.filter((rule) => !removedIds.has(rule.id));
      if (editingId !== null && removedIds.has(editingId)) resetRuleForm();
      expandedHosts.add(host);
      scheduleRender(false);
      undo.show(t('groupDeleted', [String(removed.length)]), async () => {
        let restored = null;
        try {
          restored = await api.runtime.sendMessage({ type: 'RESTORE_RULES', rules: removed });
        } catch {
          return false;
        }
        if (!restored || !restored.ok) return false;
        expandedHosts.add(host);
        scheduleRender(true);
        return true;
      });
    } catch {
      button.disabled = false;
      setStatus(els.rulesStatus, t('deleteFailed'), true);
    }
  }

  async function onRuleToggle(rule, checkbox) {
    checkbox.disabled = true;
    try {
      const result = await api.runtime.sendMessage({
        type: 'SET_RULE_ENABLED',
        id: rule.id,
        enabled: checkbox.checked
      });
      if (!result || !result.ok) throw new Error('failed');
      rule.enabled = checkbox.checked;
      scheduleRender(false);
    } catch {
      checkbox.checked = !checkbox.checked;
      checkbox.disabled = false;
      setStatus(els.rulesStatus, t('ruleToggleFailed'), true);
    }
  }

  async function onCopySelector(rule, button) {
    button.disabled = true;
    const ok = await copyText(rule.selector);
    button.disabled = false;
    setStatus(els.rulesStatus, ok ? t('copyDone') : t('copyFailed'), !ok);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }

  async function onDeleteRule(rule, button) {
    button.disabled = true;
    try {
      const result = await api.runtime.sendMessage({ type: 'REMOVE_RULE', id: rule.id });
      if (!result || !result.ok) throw new Error('failed');
      const removed = result.removed || rule;
      store.rules = store.rules.filter((item) => item.id !== rule.id);
      if (editingId === rule.id) resetRuleForm();
      scheduleRender(false);
      undo.show(t('ruleDeleted'), async () => {
        let restored = null;
        try {
          restored = await api.runtime.sendMessage({ type: 'RESTORE_RULE', rule: removed });
        } catch {
          return false;
        }
        if (!restored || !restored.ok) return false;
        expandedHosts.add(removed.host);
        scheduleRender(true);
        return true;
      });
    } catch {
      button.disabled = false;
      setStatus(els.rulesStatus, t('deleteFailed'), true);
    }
  }

  function updateFormForScope() {
    const global = els.ruleScope.value === 'global';
    els.ruleHost.disabled = global;
    if (global) els.ruleHost.value = '';
  }

  function startEdit(rule) {
    editingId = rule.id;
    els.ruleHost.value = rule.scope === 'global' ? '' : rule.host;
    els.ruleScope.value = rule.scope;
    els.ruleSelector.value = rule.selector;
    els.rulePath.value = rule.path || '';
    els.rulePreview.value = rule.preview || '';
    els.ruleFormTitle.textContent = t('editRuleHeading');
    els.ruleSubmit.textContent = t('saveRuleButton');
    updateFormForScope();
    showRuleError('');
    if (!els.ruleDialog.open) els.ruleDialog.showModal();
    els.ruleSelector.focus();
  }

  function openAddRuleFormHandler() {
    resetRuleForm();
    if (!els.ruleDialog.open) els.ruleDialog.showModal();
    els.ruleHost.focus();
  }

  function resetRuleForm() {
    editingId = null;
    els.ruleForm.reset();
    els.ruleScope.value = 'host';
    els.ruleHost.disabled = false;
    els.ruleFormTitle.textContent = t('addRuleHeading');
    els.ruleSubmit.textContent = t('addRuleButton');
    showRuleError('');
    updateFormForScope();
    if (els.ruleDialog.open) els.ruleDialog.close();
  }

  function onRuleDialogClick(event) {
    if (event.target === els.ruleDialog) resetRuleForm();
  }

  function onRuleDialogClose() {
    if (editingId !== null) resetRuleForm();
  }

  function validateSelector(selector) {
    if (!selector) return t('ruleSelectorRequired');
    if (!selectorIsStorable(selector)) return t('ruleSelectorInvalid');
    if (selectorTargetsRoot(selector)) return t('ruleSelectorUnsafe');
    try {
      document.querySelector(selector);
    } catch {
      return t('ruleSelectorInvalid');
    }
    try {
      const nodes = document.querySelectorAll(selector);
      for (const node of nodes) {
        if (node === document.body || node === document.documentElement) {
          return t('ruleSelectorUnsafe');
        }
      }
    } catch {
      return t('ruleSelectorInvalid');
    }
    return '';
  }

  async function onRuleSubmit(event) {
    event.preventDefault();
    const scope = els.ruleScope.value;
    const host = scope === 'global' ? '*' : normalizeDomain(els.ruleHost.value);
    if (scope !== 'global' && !host) {
      showRuleError(t('invalidDomain'));
      return;
    }
    const selector = els.ruleSelector.value.trim();
    const selectorError = validateSelector(selector);
    if (selectorError) {
      showRuleError(selectorError);
      return;
    }
    const path = normalizePath(els.rulePath.value);
    const preview = els.rulePreview.value.trim();

    els.ruleSubmit.disabled = true;
    showRuleError('');
    try {
      let result;
      if (editingId) {
        const existing = findRule(editingId);
        if (!existing) throw new Error('missing');
        result = await api.runtime.sendMessage({
          type: 'UPDATE_RULE',
          id: editingId,
          rule: {
            host,
            scope,
            selector,
            path,
            preview,
            enabled: existing.enabled !== false
          }
        });
      } else {
        result = await api.runtime.sendMessage({
          type: 'ADD_RULE',
          hostname: host,
          scope,
          selector,
          path,
          preview
        });
      }

      if (!result || !result.ok) {
        if (result && result.error === 'duplicate') showRuleError(t('ruleDuplicate'));
        else if (result && result.error === 'limit') showRuleError(t('ruleLimit'));
        else if (result && result.error === 'limitTotal') showRuleError(t('ruleLimitTotal'));
        else if (result && result.error === 'whitelisted') showRuleError(t('ruleHostWhitelisted'));
        else showRuleError(t('saveFailed'));
        return;
      }
      if (result.duplicate) {
        showRuleError(t('ruleDuplicate'));
        return;
      }
      resetRuleForm();
      expandedHosts.add(host);
      scheduleRender(true);
      setStatus(els.rulesStatus, t('ruleSaved'));
    } catch {
      showRuleError(t('saveFailed'));
    } finally {
      els.ruleSubmit.disabled = false;
    }
  }

  async function onKeepOpenChange() {
    const next = { ...settings, keepPickerOpen: els.keepOpen.checked };
    try {
      await api.storage.local.set({ [SETTINGS_KEY]: next });
      settings = next;
      setStatus(els.behaviorStatus, t('settingSaved'));
    } catch {
      els.keepOpen.checked = !els.keepOpen.checked;
      setStatus(els.behaviorStatus, t('saveFailed'), true);
    }
  }

  async function onDefaultScopeChange() {
    const next = { ...settings, defaultScope: els.defaultScope.value };
    try {
      await api.storage.local.set({ [SETTINGS_KEY]: next });
      settings = next;
      setStatus(els.behaviorStatus, t('settingSaved'));
    } catch {
      els.defaultScope.value = settings.defaultScope;
      setStatus(els.behaviorStatus, t('saveFailed'), true);
    }
  }

  async function onExport() {
    els.exportBtn.disabled = true;
    try {
      const [freshStore, freshSettings] = await Promise.all([readStore(), readSettings()]);
      const payload = {
        format: IUXX.BACKUP_FORMAT,
        version: IUXX.BACKUP_VERSION,
        exportedAt: new Date().toISOString(),
        rules: freshStore.rules,
        whitelist: freshStore.whitelist,
        settings: freshSettings
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const link = document.createElement('a');
      link.href = url;
      link.download = `iuxx-backup-${stamp}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(els.backupStatus, t('exportDone', [String(freshStore.rules.length)]));
    } catch {
      setStatus(els.backupStatus, t('exportFailed'), true);
    } finally {
      els.exportBtn.disabled = false;
    }
  }

  async function onImportFile() {
    if (importBusy) return;
    const file = els.importFile.files && els.importFile.files[0];
    els.importFile.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setStatus(els.backupStatus, t('importTooLarge'), true);
      return;
    }

    let parsed;
    let json;
    try {
      const text = await file.text();
      json = JSON.parse(text);
      parsed = normalizeBackup(json);
    } catch {
      setStatus(els.backupStatus, t('importInvalid'), true);
      return;
    }
    const mode = els.importMode.value === 'replace' ? 'replace' : 'merge';
    const hasSettings = Object.keys(parsed.settings).length > 0;
    const replaceEmpty = mode === 'replace' &&
      parsed.rules.length === 0 &&
      parsed.whitelist.length === 0 &&
      !Array.isArray(json) &&
      json &&
      json.format === IUXX.BACKUP_FORMAT;
    if (!parsed.rules.length && !parsed.whitelist.length && !hasSettings && !replaceEmpty) {
      setStatus(els.backupStatus, t('importNothing'), true);
      return;
    }
    if (mode === 'replace' && !window.confirm(t('importReplaceConfirm'))) return;

    importBusy = true;
    els.exportBtn.disabled = true;
    setStatus(els.backupStatus, t('importing'));
    try {
      const result = await api.runtime.sendMessage({
        type: 'IMPORT_BACKUP',
        data: parsed,
        mode
      });
      if (!result || !result.ok) throw new Error('failed');
      await loadSettings();
      resetRuleForm();
      scheduleRender(true);
      setStatus(els.backupStatus, t('importDone', [
        String(result.added),
        String(result.skipped)
      ]));
    } catch {
      setStatus(els.backupStatus, t('importFailed'), true);
    } finally {
      importBusy = false;
      els.exportBtn.disabled = false;
    }
  }
})();