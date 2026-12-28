(function () {
  'use strict';

  const {
    api,
    t,
    readStore,
    rulesForHost,
    isWhitelisted,
    matchingWhitelist,
    relatedAnchorStats,
    createRuleRow,
    createUndoBar
  } = IUXX;

  const els = {
    unsupported: document.getElementById('unsupported'),
    unsupportedText: document.getElementById('unsupported-text'),
    content: document.getElementById('content'),
    hostname: document.getElementById('hostname'),
    state: document.getElementById('site-state'),
    toggle: document.getElementById('site-toggle'),
    pick: document.getElementById('pick'),
    zap: document.getElementById('zap'),
    hint: document.getElementById('hint'),
    list: document.getElementById('rule-list'),
    empty: document.getElementById('empty'),
    count: document.getElementById('rule-count'),
    limitWarning: document.getElementById('limit-warning'),
    accessNotice: document.getElementById('access-notice'),
    accessTitle: document.getElementById('access-title'),
    accessText: document.getElementById('access-text'),
    accessAction: document.getElementById('access-action'),
    options: document.getElementById('open-options'),
    optionsLink: document.getElementById('options-link'),
    undoBar: document.getElementById('undo-bar'),
    undoText: document.getElementById('undo-text'),
    undoBtn: document.getElementById('undo-btn')
  };

  let tab = null;
  let hostname = '';
  let ready = false;
  let state = {
    rules: [],
    whitelisted: false,
    whitelistEntry: '',
    allRules: [],
    whitelist: [],
    anchorRules: 0,
    anchorHost: '',
    totalRules: 0
  };
  let hintTimer = 0;
  let accessToken = 0;
  let loadStateToken = 0;
  let renderTimer = 0;
  let pendingReload = false;
  const undo = createUndoBar({
    bar: els.undoBar,
    text: els.undoText,
    button: els.undoBtn
  });
  const access = {
    checked: false,
    scriptReady: false,
    mode: ''
  };

  IUXX.applyI18n();
  els.zap.title = t('zapButtonTitle');
  els.zap.setAttribute('aria-label', t('zapButtonTitle'));
  els.undoBtn.textContent = t('undo');

  init();

  async function init() {
    bindEvents();
    api.storage.onChanged.addListener(onStorageChanged);

    let tabs = [];
    try {
      tabs = await api.tabs.query({ active: true, currentWindow: true });
    } catch {
    }
    tab = tabs && tabs[0];
    const url = (tab && tab.url) || '';

    if (!tab || typeof tab.id !== 'number' || isRestrictedUrl(url)) {
      showUnsupported();
      return;
    }
    hostname = IUXX.hostOfUrl(url);
    if (!hostname) {
      showUnsupported();
      return;
    }

    ready = true;
    els.hostname.textContent = hostname;

    const cached = IUXX.readUiCache();
    if (cached) {
      applyStore(cached);
      els.content.classList.remove('hidden');
      render();
    } else {
      els.count.textContent = '';
      els.empty.textContent = t('loading');
      els.empty.classList.remove('hidden');
      els.content.classList.remove('hidden');
    }

    await loadState();
    els.content.classList.remove('hidden');
    render();
    await refreshAccess();
  }

  function bindEvents() {
    els.toggle.addEventListener('change', onToggle);
    els.pick.addEventListener('click', () => onStartPicker('block'));
    els.zap.addEventListener('click', () => onStartPicker('zap'));
    els.accessAction.addEventListener('click', onAccessAction);
    els.options.addEventListener('click', openOptions);
    els.optionsLink.addEventListener('click', openOptions);
  }

  function openOptions() {
    try {
      Promise.resolve(api.runtime.openOptionsPage()).finally(() => window.close());
    } catch {
      window.close();
    }
  }

  function isRestrictedUrl(url) {
    try {
      return new URL(url).hostname === 'addons.mozilla.org';
    } catch {
      return true;
    }
  }

  function showUnsupported() {
    els.content.classList.add('hidden');
    els.unsupportedText.textContent = t('unsupportedText');
    els.unsupported.classList.remove('hidden');
    document.body.classList.add('compact');
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local' || !ready) return;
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
        await loadState();
      }
      render();
    }, 60);
  }

  function applyStore(store) {
    const related = rulesForHost(store.rules, hostname);
    const anchorStats = relatedAnchorStats(store.rules, hostname);
    state = {
      rules: related,
      whitelisted: isWhitelisted(hostname, store.whitelist),
      whitelistEntry: matchingWhitelist(hostname, store.whitelist),
      allRules: store.rules.slice(),
      whitelist: store.whitelist.slice(),
      anchorRules: anchorStats.count,
      anchorHost: anchorStats.host,
      totalRules: store.rules.length
    };
  }

  async function loadState() {
    const token = ++loadStateToken;
    try {
      const next = await readStore();
      if (token !== loadStateToken) return;
      applyStore(next);
      IUXX.writeUiCache(next);
    } catch {
    }
  }

  function render() {
    if (!ready) return;
    const rules = state.rules
      .slice()
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    els.toggle.checked = !state.whitelisted;
    els.count.textContent = String(rules.length);
    els.empty.textContent = t('rulesEmptySite');
    els.empty.classList.toggle('hidden', rules.length > 0);
    els.pick.disabled = state.whitelisted || !access.scriptReady;
    els.zap.disabled = !access.scriptReady;

    if (state.whitelisted) {
      els.state.textContent = state.whitelistEntry
        ? t('siteStateWhitelistedEntry', [state.whitelistEntry])
        : t('siteStateWhitelisted');
      els.state.classList.add('off');
    } else {
      if (!rules.length) els.state.textContent = t('siteStateEnabledNone');
      else if (rules.length === 1) els.state.textContent = t('siteStateEnabledOne');
      else els.state.textContent = t('siteStateEnabledMany', [String(rules.length)]);
      els.state.classList.remove('off');
    }

    if (!hintTimer) {
      els.hint.classList.remove('error');
      els.hint.textContent = state.whitelisted ? t('pickerHintWhitelisted') : '';
      els.hint.classList.toggle('hidden', !els.hint.textContent);
    }

    renderLimitWarning();
    els.list.textContent = '';
    for (const rule of rules) {
      els.list.appendChild(buildRuleRow(rule));
    }
    renderAccessNotice();
  }

  function renderLimitWarning() {
    const perAnchorLimit = IUXX.MAX_RULES_PER_ANCHOR;
    const totalLimit = IUXX.MAX_RULES_TOTAL;
    let message = '';
    if (state.anchorRules >= Math.floor(perAnchorLimit * 0.8)) {
      const key = state.anchorHost === '*'
        ? 'ruleLimitWarningGlobal'
        : (state.anchorHost !== hostname ? 'ruleLimitWarningAnchor' : 'ruleLimitWarning');
      const substitutions = key === 'ruleLimitWarningAnchor'
        ? [state.anchorHost, String(state.anchorRules), String(perAnchorLimit)]
        : [String(state.anchorRules), String(perAnchorLimit)];
      message = t(key, substitutions);
    } else if (state.totalRules >= Math.floor(totalLimit * 0.8)) {
      message = t('ruleLimitTotalWarning', [String(state.totalRules), String(totalLimit)]);
    }
    els.limitWarning.textContent = message;
    els.limitWarning.classList.toggle('hidden', !message);
  }

  function buildRuleRow(rule) {
    return createRuleRow(rule, {
      rowClass: 'rule',
      onToggle: onRuleToggle,
      actions: [{
        className: 'rule-del',
        text: t('delete'),
        ariaLabel: t('deleteRuleAria'),
        onClick: (button) => onDeleteRule(rule, button)
      }]
    });
  }

  async function onRuleToggle(rule, checkbox) {
    if (!rule.id) return;
    checkbox.disabled = true;
    try {
      const result = await api.runtime.sendMessage({
        type: 'SET_RULE_ENABLED',
        id: rule.id,
        enabled: checkbox.checked
      });
      if (!result || !result.ok) throw new Error('failed');
      loadStateToken += 1;
      rule.enabled = checkbox.checked;
      scheduleRender(false);
    } catch {
      checkbox.checked = !checkbox.checked;
      checkbox.disabled = false;
      flash(t('ruleToggleFailed'));
    }
  }

  async function onDeleteRule(rule, button) {
    if (!rule.id) return;
    button.disabled = true;
    try {
      const result = await api.runtime.sendMessage({ type: 'REMOVE_RULE', id: rule.id });
      if (!result || !result.ok) throw new Error('failed');
      const removed = result.removed || rule;
      loadStateToken += 1;
      state.rules = state.rules.filter((item) => item.id !== rule.id);
      state.allRules = state.allRules.filter((item) => item.id !== rule.id);
      const anchorStats = relatedAnchorStats(state.allRules, hostname);
      state.anchorRules = anchorStats.count;
      state.anchorHost = anchorStats.host;
      state.totalRules = Math.max(0, state.totalRules - 1);
      scheduleRender(false);
      undo.show(t('ruleDeleted'), async () => {
        let restored = null;
        try {
          restored = await api.runtime.sendMessage({ type: 'RESTORE_RULE', rule: removed });
        } catch {
          return false;
        }
        if (!restored || !restored.ok) return false;
        scheduleRender(true);
        return restored.skipped ? { message: t('ruleUndoSkipped') } : true;
      });
    } catch {
      button.disabled = false;
      flash(t('deleteFailed'));
    }
  }

  async function onToggle() {
    if (!ready) return;
    const enableSite = els.toggle.checked;
    loadStateToken += 1;
    els.toggle.disabled = true;
    try {
      const result = await api.runtime.sendMessage({
        type: 'SET_WHITELIST',
        domain: hostname,
        enabled: !enableSite,
        removeAll: enableSite
      });
      if (!result || !result.ok) throw new Error('failed');
      const whitelist = Array.isArray(result.whitelist) ? result.whitelist : null;
      state.whitelisted = whitelist
        ? isWhitelisted(hostname, whitelist)
        : !enableSite;
      state.whitelistEntry = whitelist
        ? matchingWhitelist(hostname, whitelist)
        : (!enableSite ? hostname : '');
    } catch {
      els.toggle.checked = !els.toggle.checked;
      flash(t('toggleFailed'));
    } finally {
      els.toggle.disabled = false;
      scheduleRender(false);
    }
  }

  async function onStartPicker(mode) {
    if (!ready || !tab) return;
    const button = mode === 'zap' ? els.zap : els.pick;
    const label = button.textContent;
    button.disabled = true;
    button.textContent = t('pickButtonStarting');
    try {
      const ok = await ensureContentScript();
      if (!ok) throw new Error('content script unavailable');
      const response = await api.tabs.sendMessage(tab.id, {
        type: 'START_PICKER',
        mode,
        source: 'popup'
      });
      if (!response || response.ok !== true) {
        const error = new Error('picker rejected');
        error.code = response && response.error;
        throw error;
      }
      window.close();
    } catch (error) {
      button.disabled = false;
      button.textContent = label;
      await refreshAccess();
      if (error && error.code === 'whitelisted') {
        flash(t('notifyWhitelistedSite'));
      } else if (access.mode === 'inject') {
        flash(t('contentScriptMissing'));
      } else {
        flash(t('pickerStartFailed'));
      }
    }
  }

  async function pingContentScript() {
    if (!tab) return false;
    try {
      const pong = await api.tabs.sendMessage(tab.id, { type: 'PING' });
      return !!(pong && pong.ok);
    } catch {
      return false;
    }
  }

  async function injectContentScript() {
    if (!tab) return false;
    try {
      await api.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] },
        files: ['shared.js', 'selector.js', 'content.js']
      });
      return true;
    } catch {
      return false;
    }
  }

  async function ensureContentScript() {
    if (await pingContentScript()) return true;
    if (!(await injectContentScript())) return false;
    return pingContentScript();
  }

  async function refreshAccess() {
    if (!ready || !tab) return;
    const token = ++accessToken;
    let scriptReady = await pingContentScript();
    if (!scriptReady) {
      await injectContentScript();
      scriptReady = await pingContentScript();
    }
    if (token !== accessToken) return;
    access.checked = true;
    access.scriptReady = scriptReady;
    access.mode = !scriptReady ? 'inject' : '';
    render();
  }

  function renderAccessNotice() {
    if (!access.checked || access.mode !== 'inject') {
      els.accessNotice.classList.add('hidden');
      return;
    }
    els.accessNotice.classList.remove('hidden');
    els.accessTitle.textContent = t('accessInjectTitle');
    els.accessText.textContent = t('accessInjectText');
    els.accessAction.textContent = t('refreshPage');
    els.accessAction.disabled = false;
  }

  async function onAccessAction() {
    if (!access.checked || !tab || access.mode !== 'inject') return;
    try {
      await api.tabs.reload(tab.id);
      window.close();
    } catch {
      flash(t('reloadFailed'));
    }
  }

  function flash(text) {
    clearTimeout(hintTimer);
    els.hint.textContent = text;
    els.hint.classList.remove('hidden');
    els.hint.classList.add('error');
    hintTimer = setTimeout(() => {
      hintTimer = 0;
      render();
    }, 3600);
  }
})();