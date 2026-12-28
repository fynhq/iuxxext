(function () {
  'use strict';
  if (globalThis.__IUXX_CONTENT_LOADED__) return;
  globalThis.__IUXX_CONTENT_LOADED__ = true;

  const {
    api,
    RULES_KEY,
    LEGACY_RULES_KEY,
    WHITELIST_KEY,
    SETTINGS_KEY,
    normalizeDomain,
    normalizePath,
    normalizePathResult,
    readStore,
    readSettings,
    isWhitelisted,
    ruleMatchesHost,
    selectorsForPage,
    safeCssSelector,
    buildCss,
    selectorIsStorable,
    selectorTargetsRoot,
    makeId,
    describeElement,
    baseDomainInfo,
    normalizePickScope,
    pluralMessageKey,
    pickerKeyAction,
    undoLatest,
    ruleTargetForScope,
    PICK_SCOPES,
    t
  } = IUXX;

  const hostname = normalizeDomain(location.hostname);
  if (!hostname) return;

  const HOST_TAG = 'iuxx-picker-host';
  const TOAST_TAG = 'iuxx-toast-host';
  const LEGACY_CACHE_PREFIX = 'iuxx.cache.v1:';
  const loadToken = makeId('page');

  let activeSelectors = [];
  let whitelisted = false;
  let settings = { keepPickerOpen: false, defaultScope: 'current' };
  let picker = null;
  let notice = null;
  let syncToken = 0;
  let settingsSyncToken = 0;
  let pathWatchTimer = 0;
  let lastPathname = location.pathname;
  let currentStore = { rules: [], whitelist: [] };
  let confirmedCss = '';
  let cssSyncPromise = null;
  let cssSyncRerun = false;
  let cssRetryTimer = 0;
  let cssRetryFailures = 0;
  let pathWatchEnabled = false;
  let pathVisibilityBound = false;
  let localStyleEl = null;
  let localSheet = null;
  let pendingLocalCss = '';
  let styleHostObserver = null;
  let resolveReady = null;
  let scrollUnlock = null;
  const zapped = [];
  const contextPoint = { x: -1, y: -1, at: 0 };
  const stateReady = new Promise((resolve) => {
    resolveReady = resolve;
  });

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;
    if (message.type === 'START_PICKER') {
      startPicker(message.mode === 'zap' ? 'zap' : 'block', message.source || '').then(
        (result) => sendResponse(result || { ok: false, error: 'start' }),
        () => sendResponse({ ok: false, error: 'start' })
      );
      return true;
    }
    if (message.type === 'SHOW_NOTICE') {
      notify(String(message.text || ''));
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === 'RESYNC') {
      syncFromStorage().then((ok) => sendResponse({ ok }), () => sendResponse({ ok: false }));
      return true;
    }
    if (message.type === 'PING') {
      sendResponse({ ok: true, hostname, whitelisted });
      return false;
    }
    return false;
  });

  api.storage.onChanged.addListener(onStorageChanged);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    cssRetryFailures = 0;
    syncPageCss().catch(() => {});
  });
  window.addEventListener('pageshow', () => {
    cssRetryFailures = 0;
    syncPageCss().catch(() => {});
  });
  window.addEventListener('contextmenu', onContextPoint, true);
  try {
    localStorage.removeItem(LEGACY_CACHE_PREFIX + hostname);
  } catch {
  }
  init();

  function onContextPoint(event) {
    if (!event || !event.isTrusted) return;
    contextPoint.x = event.clientX;
    contextPoint.y = event.clientY;
    contextPoint.at = Date.now();
  }

  async function init() {
    const token = ++syncToken;
    const settingsReady = refreshSettings();

    try {
      const store = await readStore();
      if (token === syncToken) {
        currentStore = store;
        applyState(store);
        // Hide before first paint and without waiting for the background page.
        const css = buildCss(activeSelectors);
        applyLocalCss(css);
        // Don't wake the background page for pages without matching rules.
        if (css) {
          syncPageCss().catch(() => {});
        }
      }
    } catch {
    }

    try {
      await settingsReady;
    } catch {
    }
    resolveReady();
  }

  function refreshSettings() {
    const token = ++settingsSyncToken;
    return readSettings().then((next) => {
      if (token === settingsSyncToken) settings = next;
    }).catch(() => {});
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local') return;
    if (SETTINGS_KEY in changes) {
      refreshSettings();
    }
    if (!(RULES_KEY in changes) && !(LEGACY_RULES_KEY in changes) && !(WHITELIST_KEY in changes)) {
      return;
    }
    syncFromStorage();
  }

  function applyState(store) {
    whitelisted = isWhitelisted(hostname, store.whitelist);
    const selectors = whitelisted
      ? []
      : selectorsForPage(store.rules, hostname, location.pathname, false);
    activeSelectors = selectors.filter(isApplicableSelector);

    const pathScoped = !whitelisted && store.rules.some((rule) => (
      rule.enabled !== false &&
      !!rule.path &&
      rule.path !== '*' &&
      ruleMatchesHost(rule, hostname)
    ));
    watchPathChanges(pathScoped);
  }

  function watchPathChanges(enabled) {
    pathWatchEnabled = !!enabled;
    if (pathWatchEnabled) {
      lastPathname = location.pathname;
      window.addEventListener('popstate', checkPathChange);
      window.addEventListener('hashchange', checkPathChange);
      if (!pathVisibilityBound) {
        document.addEventListener('visibilitychange', onPathVisibilityChange);
        pathVisibilityBound = true;
      }
      startPathTimer();
      return;
    }
    stopPathTimer();
    window.removeEventListener('popstate', checkPathChange);
    window.removeEventListener('hashchange', checkPathChange);
    if (pathVisibilityBound) {
      document.removeEventListener('visibilitychange', onPathVisibilityChange);
      pathVisibilityBound = false;
    }
  }

  function startPathTimer() {
    if (pathWatchTimer || document.hidden) return;
    pathWatchTimer = setInterval(checkPathChange, 800);
  }

  function stopPathTimer() {
    if (!pathWatchTimer) return;
    clearInterval(pathWatchTimer);
    pathWatchTimer = 0;
  }

  function onPathVisibilityChange() {
    if (document.hidden) {
      stopPathTimer();
      return;
    }
    checkPathChange();
    if (pathWatchEnabled) startPathTimer();
  }

  function checkPathChange() {
    if (document.hidden) return;
    const next = location.pathname;
    if (next === lastPathname) return;
    lastPathname = next;
    if (picker && picker.mode === 'block' && typeof picker.pathDidChange === 'function') {
      picker.pathDidChange();
    }
    applyState(currentStore);
    cssRetryFailures = 0;
    syncPageCss().catch(() => {});
  }

  async function syncFromStorage() {
    const token = ++syncToken;
    try {
      const store = await readStore();
      if (token !== syncToken) return true;
      currentStore = store;
      applyState(store);
      cssRetryFailures = 0;
      await syncPageCss();
      if (whitelisted && picker && picker.mode === 'block') {
        picker.destroy();
        picker = null;
        notify(t('notifyWhitelistEnabled'));
      }
      return true;
    } catch {
      return token !== syncToken;
    }
  }

  function syncPageCss() {
    if (cssSyncPromise) {
      cssSyncRerun = true;
      return cssSyncPromise;
    }
    clearTimeout(cssRetryTimer);
    cssRetryTimer = 0;
    cssSyncPromise = reconcileCss().finally(() => {
      cssSyncPromise = null;
    });
    return cssSyncPromise;
  }

  async function reconcileCss() {
    try {
      do {
        cssSyncRerun = false;
        const css = buildCss(activeSelectors);
        applyLocalCss(css);
        if (css === confirmedCss) {
          continue;
        }
        const applied = await syncUserCss(css);
        if (!applied) {
          scheduleCssRetry();
          return;
        }
        confirmedCss = css;
        cssRetryFailures = 0;
      } while (cssSyncRerun || buildCss(activeSelectors) !== confirmedCss);
    } catch {
      scheduleCssRetry();
    }
  }

  function scheduleCssRetry() {
    if (cssRetryTimer || cssRetryFailures >= 4 || document.hidden) return;
    const delay = Math.min(8000, 500 * (2 ** cssRetryFailures));
    cssRetryFailures += 1;
    cssRetryTimer = setTimeout(() => {
      cssRetryTimer = 0;
      syncPageCss().catch(() => {});
    }, delay);
  }

  async function syncUserCss(css) {
    try {
      const response = await api.runtime.sendMessage({
        type: 'APPLY_CSS',
        css,
        token: loadToken
      });
      return !!(response && response.ok === true);
    } catch {
      return false;
    }
  }

  function applyLocalCss(css) {
    if (!css) {
      clearLocalCss();
      return;
    }
    if (applySheetCss(css)) {
      removeLocalStyle();
      return;
    }
    writeLocalStyle(css);
  }

  // A constructed stylesheet is not subject to the page's style-src CSP,
  // so it can hide elements even on strict pages before the user sheet lands.
  function applySheetCss(css) {
    if (typeof CSSStyleSheet !== 'function' ||
        typeof CSSStyleSheet.prototype.replaceSync !== 'function' ||
        !('adoptedStyleSheets' in document)) {
      return false;
    }
    try {
      if (!localSheet) localSheet = new CSSStyleSheet();
      localSheet.replaceSync(css);
      const current = Array.prototype.slice.call(document.adoptedStyleSheets);
      if (current.indexOf(localSheet) === -1) {
        document.adoptedStyleSheets = current.concat(localSheet);
      }
      return true;
    } catch {
      removeLocalSheet();
      return false;
    }
  }

  function removeLocalSheet() {
    if (!localSheet) return;
    const sheet = localSheet;
    localSheet = null;
    try {
      const current = Array.prototype.slice.call(document.adoptedStyleSheets || []);
      const index = current.indexOf(sheet);
      if (index !== -1) {
        current.splice(index, 1);
        document.adoptedStyleSheets = current;
      }
    } catch {
    }
  }

  function writeLocalStyle(css) {
    pendingLocalCss = css;
    const root = document.head || document.documentElement;
    if (!root) {
      watchStyleHost();
      return;
    }
    if (!localStyleEl || !localStyleEl.isConnected) {
      localStyleEl = document.createElement('style');
      root.appendChild(localStyleEl);
    }
    localStyleEl.textContent = css;
    pendingLocalCss = '';
  }

  function removeLocalStyle() {
    pendingLocalCss = '';
    if (styleHostObserver) {
      styleHostObserver.disconnect();
      styleHostObserver = null;
    }
    if (localStyleEl) {
      localStyleEl.remove();
      localStyleEl = null;
    }
  }

  function watchStyleHost() {
    if (styleHostObserver) return;
    styleHostObserver = new MutationObserver(() => {
      const css = pendingLocalCss;
      if (!css) {
        removeLocalStyle();
        return;
      }
      if (!document.head && !document.documentElement) return;
      removeLocalStyle();
      writeLocalStyle(css);
    });
    styleHostObserver.observe(document, { childList: true, subtree: true });
  }

  function clearLocalCss() {
    removeLocalStyle();
    removeLocalSheet();
  }

  function isApplicableSelector(selector) {
    if (typeof selector !== 'string' || !selectorIsStorable(selector)) return false;
    if (selectorTargetsRoot(selector)) return false;
    try {
      const nodes = document.querySelectorAll(selector);
      for (const node of nodes) {
        if (node === document.body || node === document.documentElement) return false;
        if (node.localName === HOST_TAG || node.localName === TOAST_TAG) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async function sendMessageWithRetry(message, attempts, timeoutMs) {
    const tries = attempts || 2;
    const timeout = timeoutMs || 2500;
    let lastError = null;
    for (let i = 0; i < tries; i += 1) {
      let timer = 0;
      try {
        return await Promise.race([
          api.runtime.sendMessage(message),
          new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Background response timed out')), timeout);
          })
        ]);
      } catch (error) {
        lastError = error;
        if (i + 1 < tries) {
          await new Promise((resolve) => setTimeout(resolve, 120));
        }
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError || new Error('Background message failed');
  }

  async function startPicker(mode, source) {
    await stateReady;
    if (mode === 'block' && whitelisted) {
      notify(t('notifyWhitelistedSite'));
      return { ok: false, error: 'whitelisted' };
    }
    if (picker) return { ok: true, alreadyOpen: true };
    if (!document.documentElement) return { ok: false, error: 'unavailable' };
    clearNotice();
    try {
      picker = createPicker({ mode });
    } catch (error) {
      console.warn('[IUxx] Picker initialization failed.', error);
      picker = null;
      notify(t('pickerStartFailed'));
      return { ok: false, error: 'start' };
    }
    if (source === 'menu' && Date.now() - contextPoint.at < 15000 && contextPoint.x >= 0) {
      picker.preselectAt(contextPoint.x, contextPoint.y);
    }
    return { ok: true };
  }

  function stopPicker() {
    if (!picker) return;
    picker.destroy();
    picker = null;
  }

  const THEME_CSS = `
    :host {
      all: initial;
      --iu-surface: rgba(17, 24, 39, .97);
      --iu-surface-2: rgba(255, 255, 255, .08);
      --iu-text: #f8fafc;
      --iu-muted: #9ca3af;
      --iu-border: rgba(255, 255, 255, .12);
      --iu-btn-border: rgba(255, 255, 255, .26);
      --iu-hover: rgba(255, 255, 255, .1);
      --iu-danger: #fca5a5;
      --iu-shadow: 0 12px 36px rgba(0, 0, 0, .3);
      --iu-kbd-bg: rgba(255, 255, 255, .1);
      --iu-kbd-border: rgba(255, 255, 255, .3);
      --iu-primary: #c83e45;
      --iu-primary-hover: #a92f36;
    }
    @media (prefers-color-scheme: light) {
      :host {
        --iu-surface: #ffffff;
        --iu-surface-2: #f3f5f8;
        --iu-text: #172033;
        --iu-muted: #667085;
        --iu-border: #e3e6ec;
        --iu-btn-border: #d3d8e0;
        --iu-hover: #f2f4f7;
        --iu-danger: #b42318;
        --iu-shadow: 0 12px 36px rgba(15, 23, 42, .16);
        --iu-kbd-bg: #f3f5f8;
        --iu-kbd-border: #d3d8e0;
        --iu-primary: #c4323a;
        --iu-primary-hover: #a9252c;
      }
    }
  `;

  const NOTICE_CSS = THEME_CSS + `
    .toast {
      display: flex; align-items: center; gap: 12px;
      max-width: min(92vw, 720px); padding: 10px 14px; border-radius: 9px;
      background: var(--iu-surface); color: var(--iu-text);
      border: 1px solid var(--iu-border);
      font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
      box-shadow: var(--iu-shadow); pointer-events: none;
    }
    .toast span { min-width: 0; overflow-wrap: anywhere; }
    .toast button {
      pointer-events: auto; cursor: pointer; flex: none;
      padding: 3px 10px; border-radius: 5px; border: 1px solid var(--iu-btn-border);
      background: transparent; color: var(--iu-text); font: inherit;
    }
    .toast button:hover:not(:disabled) { background: var(--iu-hover); }
    .toast button:disabled { opacity: .5; cursor: default; }
    * { -webkit-tap-highlight-color: transparent; }
    @media (pointer: coarse) {
      .toast { padding: 11px 14px; }
      .toast button { min-height: 44px; padding: 6px 12px; }
    }
  `;

  function notify(text, options) {
    options = options || {};
    clearNotice();
    if (!document.documentElement) return;
    let bottom = 24;
    try {
      if (picker && typeof picker.toastOffset === 'function') bottom = picker.toastOffset();
    } catch {
    }
    const root = document.createElement(TOAST_TAG);
    root.style.cssText =
      `all: initial !important; position: fixed !important; left: 50% !important; bottom: ${bottom}px !important;` +
      'transform: translateX(-50%) !important; z-index: 2147483647 !important; display: block !important;' +
      'width: max-content !important; max-width: 92vw !important; pointer-events: none !important;';
    const shadow = root.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = NOTICE_CSS;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    const textEl = document.createElement('span');
    textEl.textContent = text;
    toast.appendChild(textEl);

    const current = { root, textEl, button: null, timer: 0 };
    if (typeof options.onAction === 'function' && options.actionLabel) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = options.actionLabel;
      button.addEventListener('click', async () => {
        if (button.disabled) return;
        clearTimeout(current.timer);
        current.timer = 0;
        button.disabled = true;
        try {
          const result = await options.onAction();
          if (result === false) throw new Error('failed');
          const message = result && typeof result === 'object' && result.message
            ? result.message
            : (options.doneText || t('undone'));
          if (notice !== current) {
            publishNoticeResult(current, message);
            return;
          }
          textEl.textContent = message;
          if (result && typeof result === 'object' && result.more) {
            button.disabled = false;
            armNotice(options.duration || 9000);
          } else {
            button.remove();
            current.button = null;
            armNotice(3600);
          }
        } catch {
          const message = options.failText || t('undoFailed');
          if (notice !== current) {
            publishNoticeResult(current, message);
            return;
          }
          textEl.textContent = message;
          button.disabled = false;
        }
      });
      current.button = button;
      toast.appendChild(button);
    }

    shadow.append(style, toast);
    document.documentElement.appendChild(root);
    notice = current;
    armNotice(options.duration || (current.button ? 9000 : 3200));
  }

  function publishNoticeResult(source, text) {
    if (notice && notice !== source) {
      const previous = notice.textEl.textContent || '';
      notice.textEl.textContent = `${previous} ${text}`.trim();
      armNotice(6000);
      return;
    }
    notify(text, { duration: 6000 });
  }

  function armNotice(ms) {
    if (!notice) return;
    clearTimeout(notice.timer);
    notice.timer = setTimeout(clearNotice, ms);
  }

  function clearNotice() {
    if (!notice) return;
    clearTimeout(notice.timer);
    notice.root.remove();
    notice = null;
  }

  const PICKER_CSS = THEME_CSS + `
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    .hl {
      position: fixed; display: none; pointer-events: none;
      border: 2px solid #ef4444; background: rgba(239, 68, 68, .12);
      border-radius: 2px; z-index: 2;
    }
    .tip {
      position: fixed; display: none; pointer-events: none;
      max-width: 70vw; padding: 3px 8px; border-radius: 4px;
      background: var(--iu-surface); color: var(--iu-text);
      border: 1px solid var(--iu-border);
      font: 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      z-index: 3;
    }
    .panel {
      position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%);
      display: none; width: min(680px, calc(100vw - 24px)); padding: 12px 14px;
      max-height: calc(100vh - 24px); overflow-y: auto;
      border-radius: 12px; background: var(--iu-surface); color: var(--iu-text);
      border: 1px solid var(--iu-border);
      box-shadow: var(--iu-shadow); pointer-events: auto;
      z-index: 6; font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
    }
    .panel.show { display: block; }
    .panel-grip { display: none; }
    .panel-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .panel-title { font-weight: 650; font-size: 13px; }
    .panel-depth { margin-left: auto; color: var(--iu-muted); font-size: 12.5px; white-space: nowrap; }
    .panel-close {
      display: none; flex: none; appearance: none; padding: 0; border: 0;
      background: transparent; color: var(--iu-muted); border-radius: 10px;
      cursor: pointer; align-items: center; justify-content: center;
    }
    .panel-close:hover { background: var(--iu-hover); color: var(--iu-text); }
    .panel-close:focus-visible { outline: 2px solid var(--iu-primary); outline-offset: 1px; }
    .panel-close::before {
      content: ""; width: 13px; height: 13px; background: currentColor;
      -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M1.6 1.6l8.8 8.8M10.4 1.6l-8.8 8.8' stroke='%23000' stroke-width='1.7' stroke-linecap='round'/%3E%3C/svg%3E") center / 13px 13px no-repeat;
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M1.6 1.6l8.8 8.8M10.4 1.6l-8.8 8.8' stroke='%23000' stroke-width='1.7' stroke-linecap='round'/%3E%3C/svg%3E") center / 13px 13px no-repeat;
    }
    .panel-desc {
      margin-top: 2px; color: var(--iu-text); font: 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .panel-selector {
      display: block; width: 100%; margin-top: 8px; padding: 6px 8px; border-radius: 6px;
      background: var(--iu-surface-2); color: var(--iu-text);
      border: 1px solid var(--iu-border); outline: none;
      font: 12.5px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
    }
    .panel-selector:focus { border-color: var(--iu-primary); }
    .panel-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
    .panel-match-text { color: var(--iu-muted); font-size: 12.5px; }
    .panel-match-text.warn { color: var(--iu-danger); }
    .panel-label { color: var(--iu-muted); font-size: 12.5px; white-space: nowrap; }
    .panel-mini-btn {
      appearance: none; cursor: pointer; padding: 3px 9px; border-radius: 6px;
      border: 1px solid var(--iu-btn-border); background: transparent;
      color: var(--iu-text); font: inherit; font-size: 12.5px; line-height: 1.4;
    }
    .panel-mini-btn:hover:not(:disabled) { background: var(--iu-hover); }
    .panel-mini-btn.active { background: var(--iu-primary); border-color: var(--iu-primary); color: #fff; }
    .panel-mini-btn.active:hover:not(:disabled) {
      background: var(--iu-primary-hover); border-color: var(--iu-primary-hover); color: #fff;
    }
    .panel-mini-btn:disabled { opacity: .4; cursor: default; }
    .panel-mini-btn[hidden] { display: none; }
    .panel-select {
      appearance: none; max-width: 190px; padding: 4px 26px 4px 8px; border-radius: 6px;
      border: 1px solid var(--iu-border); color: var(--iu-text); font: inherit; font-size: 12.5px;
      background: var(--iu-surface-2)
        url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5'%3E%3Cpath d='M0 0l4 5 4-5z' fill='%239ca3af'/%3E%3C/svg%3E")
        no-repeat right 8px center;
    }
    .panel-check {
      display: inline-flex; align-items: center; gap: 5px;
      color: var(--iu-muted); font-size: 12.5px; cursor: pointer;
    }
    .panel-check input { margin: 0; accent-color: var(--iu-primary); }
    .panel-warning {
      display: none; margin-top: 7px; color: var(--iu-danger); font-size: 12.5px; line-height: 1.45;
    }
    .panel-warning.show { display: block; }
    .panel-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
    .panel.panel-empty .panel-depth,
    .panel.panel-empty .panel-selector,
    .panel.panel-empty .panel-row,
    .panel.panel-empty .panel-warning,
    .panel.panel-empty .panel-msg { display: none; }
    .panel.panel-empty .panel-actions {
      display: flex; justify-content: flex-end; margin-top: 8px;
    }
    .panel.panel-empty .panel-actions .pbtn:not(.exit) { display: none; }
    .panel.panel-empty .pbtn.exit { margin-right: 0; }
    .pbtn {
      appearance: none; padding: 5px 12px; border-radius: 7px; cursor: pointer;
      border: 1px solid var(--iu-btn-border); background: transparent;
      color: var(--iu-text); font: inherit; line-height: 1.4;
    }
    .pbtn:hover:not(:disabled) { background: var(--iu-hover); }
    .pbtn.exit { margin-right: auto; }
    .pbtn.primary { background: var(--iu-primary); border-color: var(--iu-primary); font-weight: 600; color: #fff; }
    .pbtn.primary:hover:not(:disabled) { background: var(--iu-primary-hover); border-color: var(--iu-primary-hover); }
    .pbtn:disabled { opacity: .4; cursor: default; }
    .pbtn:focus-visible { outline: 2px solid var(--iu-primary); outline-offset: 1px; }
    .panel-msg { display: none; margin-top: 8px; color: var(--iu-danger); font-size: 12.5px; }
    .panel-msg.show { display: block; }
    .panel-hint { margin-top: 8px; color: var(--iu-muted); font-size: 12.5px; }
    .zap-bar {
      position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%);
      display: flex; align-items: center; gap: 12px;
      max-width: calc(100vw - 24px); padding: 8px 12px;
      border-radius: 10px; background: var(--iu-surface); color: var(--iu-text);
      border: 1px solid var(--iu-border); box-shadow: var(--iu-shadow);
      font: 12.5px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
      z-index: 6; pointer-events: auto;
    }
    .zap-bar .zap-hint {
      flex: 1 1 auto; min-width: 0; color: var(--iu-text); font-size: 12px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .zap-bar .zap-count {
      flex: none; color: var(--iu-muted); font-size: 12px; white-space: nowrap;
    }
    .zap-bar .pbtn.exit { margin-left: auto; margin-right: 0; flex: none; }
    @media (pointer: coarse) {
      .panel { bottom: 10px; width: calc(100vw - 16px); padding: 12px; }
      .panel-grip {
        display: flex; align-items: center; justify-content: center;
        height: 26px; margin: -10px -6px 2px;
        touch-action: none; cursor: grab;
      }
      .panel-grip::before {
        content: ""; width: 44px; height: 5px; border-radius: 999px;
        background: var(--iu-btn-border);
      }
      .panel-head { touch-action: none; cursor: grab; padding-right: 46px; }
      .panel-close {
        display: inline-flex; position: absolute; top: 6px; right: 6px;
        width: 44px; height: 44px;
      }
      .panel.dragging { user-select: none; }
      .panel.dragging, .panel.dragging .panel-grip, .panel.dragging .panel-head { cursor: grabbing; }
      .panel-actions {
        display: grid; grid-template-columns: 1fr 1fr; gap: 8px;
      }
      .panel-actions .pbtn.exit { display: none; }
      .panel-actions .pbtn.primary { grid-column: auto; }
      .panel.panel-empty .panel-actions { display: none; }
      .pbtn { min-height: 44px; padding: 8px 12px; font-size: 14px; }
      .panel-mini-btn { min-height: 44px; padding: 6px 10px; font-size: 12.5px; }
      .panel-select { min-height: 44px; font-size: 12.5px; }
      .panel-check { min-height: 44px; }
      .panel-hint { display: none; }
      .zap-bar {
        bottom: 10px; width: calc(100vw - 16px); padding: 10px 12px;
      }
      .zap-bar .pbtn.exit { min-height: 44px; }
    }
  `;

  const MAX_SELECTOR_LENGTH = IUXX.MAX_SELECTOR_LENGTH;
  const { generateSelector, generateBroadSelector } = IUXX_SELECTOR;

  function pickScopeLabel(value) {
    if (value === 'base') return t('scopeBase');
    if (value === 'base-sub') return t('scopeRoot');
    if (value === 'current-sub') return t('scopeCurrentSub');
    if (value === 'global') return t('scopeGlobal');
    return t('scopeCurrent');
  }

  function createPicker(options) {
    const mode = options.mode === 'zap' ? 'zap' : 'block';
    const previousFocus = document.activeElement;
    const root = document.createElement(HOST_TAG);
    root.style.cssText =
      'all: initial !important; position: fixed !important; left: 0 !important; top: 0 !important;' +
      'width: 0 !important; height: 0 !important; z-index: 2147483647 !important; pointer-events: none !important;' +
      'display: block !important;';
    const shadow = root.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = PICKER_CSS;

    const hl = document.createElement('div');
    hl.className = 'hl';
    const tip = document.createElement('div');
    tip.className = 'tip';
    const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
    const panelBaseBottom = coarsePointer ? 10 : 20;

    let panel = null;
    let panelTitle = null;
    let panelGrip = null;
    let panelHead = null;
    let panelDesc = null;
    let panelDepth = null;
    let panelSelector = null;
    let panelMsg = null;
    let matchText = null;
    let matchToggleBtn = null;
    let previewBtn = null;
    let scopeSelect = null;
    let pathCheck = null;
    let pathPreview = null;
    let panelWarning = null;
    let shrinkBtn = null;
    let growBtn = null;
    let prevElementBtn = null;
    let nextElementBtn = null;
    let reselectBtn = null;
    let exitBtn = null;
    let closeBtn = null;
    let confirmBtn = null;
    let zapBar = null;
    let zapCount = null;
    let zapUndoBtn = null;

    if (mode === 'zap') {
      zapBar = document.createElement('div');
      zapBar.className = 'zap-bar';
      zapBar.tabIndex = -1;
      zapBar.setAttribute('role', 'group');
      zapBar.setAttribute('aria-label', t('zapBarAria'));
      const zapHint = document.createElement('span');
      zapHint.className = 'zap-hint';
      zapHint.textContent = coarsePointer ? t('pickerHudZapTap') : t('pickerHudZap');
      zapCount = document.createElement('span');
      zapCount.className = 'zap-count';
      zapCount.setAttribute('role', 'status');
      zapCount.setAttribute('aria-live', 'polite');
      zapCount.textContent = t('zapCount', ['0']);
      const zapExit = document.createElement('button');
      zapExit.type = 'button';
      zapExit.className = 'pbtn exit';
      zapExit.textContent = t('exit');
      zapExit.addEventListener('click', stopAndReport);
      zapUndoBtn = document.createElement('button');
      zapUndoBtn.type = 'button';
      zapUndoBtn.className = 'pbtn zap-undo';
      zapUndoBtn.textContent = t('undo');
      zapUndoBtn.disabled = true;
      zapUndoBtn.addEventListener('click', undoZapWithNotice);
      zapBar.append(zapHint, zapCount, zapUndoBtn, zapExit);
    }

    if (mode === 'block') {
      panel = document.createElement('div');
      panel.className = 'panel';
      panel.tabIndex = -1;
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'false');
      panel.setAttribute('aria-label', t('rangePanelAria'));

      panelGrip = document.createElement('div');
      panelGrip.className = 'panel-grip';
      panelGrip.setAttribute('aria-hidden', 'true');

      panelHead = document.createElement('div');
      panelHead.className = 'panel-head';
      panelTitle = document.createElement('span');
      panelTitle.className = 'panel-title';
      panelTitle.textContent = t('panelEmptyTitle');
      panelDepth = document.createElement('span');
      panelDepth.className = 'panel-depth';
      closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'panel-close';
      closeBtn.setAttribute('aria-label', t('exit'));
      closeBtn.title = t('exit');
      closeBtn.addEventListener('click', stopPicker);
      panelHead.append(panelTitle, panelDepth, closeBtn);

      panelDesc = document.createElement('div');
      panelDesc.className = 'panel-desc';
      panelDesc.setAttribute('aria-live', 'polite');
      panelDesc.setAttribute('aria-atomic', 'true');

      panelSelector = document.createElement('input');
      panelSelector.type = 'text';
      panelSelector.className = 'panel-selector';
      panelSelector.spellcheck = false;
      panelSelector.autocomplete = 'off';
      panelSelector.setAttribute('aria-label', t('selectorInputAria'));

      const matchRow = document.createElement('div');
      matchRow.className = 'panel-row';
      matchText = document.createElement('span');
      matchText.className = 'panel-match-text';
      matchText.setAttribute('role', 'status');
      matchText.setAttribute('aria-live', 'polite');
      matchText.setAttribute('aria-atomic', 'true');
      matchToggleBtn = document.createElement('button');
      matchToggleBtn.type = 'button';
      matchToggleBtn.className = 'panel-mini-btn';
      matchToggleBtn.hidden = true;
      previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'panel-mini-btn';
      previewBtn.textContent = t('preview');
      previewBtn.setAttribute('aria-pressed', 'false');
      matchRow.append(matchText, matchToggleBtn, previewBtn);

      const scopeRow = document.createElement('div');
      scopeRow.className = 'panel-row';
      const scopeLabel = document.createElement('span');
      scopeLabel.className = 'panel-label';
      scopeLabel.textContent = t('applyScope');
      scopeSelect = document.createElement('select');
      scopeSelect.className = 'panel-select';
      scopeSelect.setAttribute('aria-label', t('applyScope'));
      const baseInfo = baseDomainInfo(hostname);
      const baseHost = baseInfo.domain;
      const scopeChoices = PICK_SCOPES.filter((value) => (
        (value !== 'base' && value !== 'base-sub') ||
        (baseInfo.reliable && !!baseHost && baseHost !== hostname)
      ));
      for (const value of scopeChoices) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = pickScopeLabel(value);
        scopeSelect.appendChild(option);
      }
      const preferred = normalizePickScope(settings.defaultScope);
      const preferredFallback = preferred === 'base'
        ? 'current'
        : (preferred === 'base-sub' ? 'current-sub' : preferred);
      scopeSelect.value = scopeChoices.includes(preferred)
        ? preferred
        : (scopeChoices.includes(preferredFallback) ? preferredFallback : scopeChoices[0]);
      pathCheck = document.createElement('input');
      pathCheck.type = 'checkbox';
      const pathLabel = document.createElement('label');
      pathLabel.className = 'panel-check';
      pathLabel.append(pathCheck, document.createTextNode(t('onlyThisPath')));
      pathLabel.title = t('pathScopeTitle', [normalizePath(location.pathname) || '/']);
      pathPreview = document.createElement('span');
      pathPreview.className = 'panel-label panel-path';
      pathPreview.hidden = true;
      scopeRow.append(scopeLabel, scopeSelect, pathLabel, pathPreview);

      panelWarning = document.createElement('div');
      panelWarning.className = 'panel-warning';

      const panelActions = document.createElement('div');
      panelActions.className = 'panel-actions';
      shrinkBtn = document.createElement('button');
      shrinkBtn.type = 'button';
      shrinkBtn.className = 'pbtn';
      shrinkBtn.textContent = t('shrinkRange');
      shrinkBtn.title = t('shrinkRangeTitle');
      growBtn = document.createElement('button');
      growBtn.type = 'button';
      growBtn.className = 'pbtn';
      growBtn.textContent = t('growRange');
      growBtn.title = t('growRangeTitle');
      prevElementBtn = document.createElement('button');
      prevElementBtn.type = 'button';
      prevElementBtn.className = 'pbtn';
      prevElementBtn.textContent = t('prevElement');
      prevElementBtn.title = t('prevElementTitle');
      nextElementBtn = document.createElement('button');
      nextElementBtn.type = 'button';
      nextElementBtn.className = 'pbtn';
      nextElementBtn.textContent = t('nextElement');
      nextElementBtn.title = t('nextElementTitle');
      reselectBtn = document.createElement('button');
      reselectBtn.type = 'button';
      reselectBtn.className = 'pbtn';
      reselectBtn.textContent = t('reselect');
      exitBtn = document.createElement('button');
      exitBtn.type = 'button';
      exitBtn.className = 'pbtn exit';
      exitBtn.textContent = t('exit');
      exitBtn.addEventListener('click', stopPicker);
      confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'pbtn primary';
      confirmBtn.textContent = t('block');
      confirmBtn.title = t('blockTitle');
      panelActions.append(exitBtn, shrinkBtn, growBtn, prevElementBtn, nextElementBtn, reselectBtn, confirmBtn);

      panelMsg = document.createElement('div');
      panelMsg.className = 'panel-msg';
      panelMsg.setAttribute('role', 'alert');
      panelMsg.setAttribute('aria-live', 'assertive');
      const panelHint = document.createElement('div');
      panelHint.className = 'panel-hint';
      panelHint.textContent = t('pickerHintBar');

      panel.append(panelGrip, panelHead, panelDesc, panelSelector, matchRow, scopeRow, panelWarning, panelActions, panelMsg, panelHint);
      panelDesc.textContent = coarsePointer ? t('pickerHudTap') : t('pickerHudClick');
      panel.classList.add('panel-empty');
      panel.classList.add('show');
    }

    shadow.append(style, hl, tip);
    if (panel) shadow.appendChild(panel);
    if (zapBar) shadow.appendChild(zapBar);
    document.documentElement.appendChild(root);

    const cursorStyle = document.createElement('style');
    cursorStyle.textContent = 'html, html * { cursor: crosshair !important; }';
    (document.head || document.documentElement).appendChild(cursorStyle);

    let hoverInfo = null;
    const lastPoint = { x: -1, y: -1 };
    let selection = null;
    let selectionInShadow = false;
    let baseInShadow = false;
    let uniqueSelector = '';
    let broadSelector = '';
    let broadCount = 0;
    let matchState = { valid: false, count: 0, unsafe: false };
    let previewOn = false;
    let matchStyleEl = null;
    let previewStyleEl = null;
    let saving = false;
    let selectorRefreshTimer = 0;
    let rafId = 0;
    let destroyed = false;
    let dragPointerId = null;
    let dragOffsetX = 0;
    let dragOffsetY = 0;
    let dragWidth = 0;
    let dragHeight = 0;
    let dragMinTop = 6;
    let panelMoved = false;
    let selectedPath = '';
    const initialElements = pageElementOrder();
    if (initialElements.length) {
      hoverInfo = { el: initialElements[0], inShadow: false };
      if (mode === 'block' && panelDesc) {
        panelDesc.textContent = describeElement(initialElements[0]) || initialElements[0].localName;
      }
    }

    function isOwnEvent(event) {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (path.includes(root)) return true;
      return !!(notice && path.includes(notice.root));
    }

    function isPageElement(el) {
      return !!el && el !== document.body && el !== document.documentElement &&
        el.localName !== HOST_TAG && el.localName !== TOAST_TAG;
    }

    function pageElementOrder() {
      const scope = document.body || document.documentElement;
      if (!scope || typeof scope.querySelectorAll !== 'function') return [];
      let nodes;
      try {
        nodes = scope.querySelectorAll('*');
      } catch {
        return [];
      }
      return Array.from(nodes).filter((el) => {
        if (!isPageElement(el) || !el.isConnected) return false;
        if (typeof el.getBoundingClientRect !== 'function') return true;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
    }

    function keyboardNeighbor(direction) {
      const current = currentElement() || (hoverInfo && hoverInfo.el);
      const elements = pageElementOrder();
      if (!elements.length) return null;
      const index = current ? elements.indexOf(current) : -1;
      if (index === -1) return elements[direction < 0 ? elements.length - 1 : 0];
      const next = (index + (direction < 0 ? -1 : 1) + elements.length) % elements.length;
      return { el: elements[next], inShadow: false };
    }

    function targetInfoFromEvent(event) {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      let deep = null;
      for (const node of path) {
        if (node === root) return null;
        if (!(node instanceof Element)) continue;
        if (!deep) deep = node;
        if (node.getRootNode() === document && isPageElement(node)) {
          const inShadow = !!(deep && deep !== node && deep.getRootNode() instanceof ShadowRoot);
          return { el: node, inShadow };
        }
      }
      return null;
    }

    function deepElementFromPoint(x, y) {
      if (x < 0 || y < 0) return null;
      let el = document.elementFromPoint(x, y);
      let guard = 0;
      while (el && el.shadowRoot && guard < 10) {
        guard += 1;
        const inner = el.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === el) break;
        el = inner;
      }
      return el;
    }

    function targetInfoFromPoint(x, y) {
      const deep = deepElementFromPoint(x, y);
      if (!deep) return null;
      const inShadow = deep.getRootNode() instanceof ShadowRoot;
      let el = deep;
      while (el && el.getRootNode && el.getRootNode() !== document) {
        const nodeRoot = el.getRootNode();
        if (nodeRoot instanceof ShadowRoot) el = nodeRoot.host;
        else el = el.parentElement;
      }
      if (!(el instanceof Element) || el === root || !isPageElement(el)) return null;
      return { el, inShadow };
    }

    function currentElement() {
      return selection ? selection[selection.length - 1] : null;
    }

    function schedulePaint() {
      if (rafId || destroyed) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        paint();
      });
    }

    function paint() {
      if (destroyed) return;
      const info = selection ? { el: currentElement(), inShadow: selectionInShadow } : hoverInfo;
      const el = info && info.el;
      if (!el || !el.isConnected) {
        hl.style.display = 'none';
        tip.style.display = 'none';
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        hl.style.display = 'none';
        tip.style.display = 'none';
        return;
      }
      hl.style.display = 'block';
      hl.style.left = `${rect.left}px`;
      hl.style.top = `${rect.top}px`;
      hl.style.width = `${rect.width}px`;
      hl.style.height = `${rect.height}px`;

      if (selection) {
        tip.style.display = 'none';
        return;
      }
      tip.style.display = 'block';
      let label = describeElement(el) || el.localName;
      if (info.inShadow) label += ' · ' + t('shadowTag');
      tip.textContent = label;
      const margin = 4;
      const tipWidth = Math.min(tip.offsetWidth, window.innerWidth - margin * 2);
      const tipHeight = tip.offsetHeight;
      const left = Math.min(Math.max(margin, rect.left), Math.max(margin, window.innerWidth - tipWidth - margin));
      let top = rect.top - tipHeight - 6;
      if (top < margin) top = Math.min(rect.bottom + 6, window.innerHeight - tipHeight - margin);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    }

    function setPageStyle(el, css) {
      if (!css) {
        if (el) el.remove();
        return null;
      }
      let styleEl = el;
      if (!styleEl || !styleEl.isConnected) {
        const host = document.head || document.documentElement;
        if (!host) return null;
        styleEl = document.createElement('style');
        host.appendChild(styleEl);
      }
      styleEl.textContent = css;
      return styleEl;
    }

    function inspectSelector(value) {
      if (!value) return { valid: false, count: 0, unsafe: false, error: false };
      if (value.length > MAX_SELECTOR_LENGTH || /[{}]/.test(value) || /[\r\n\0]/.test(value)) {
        return { valid: false, count: 0, unsafe: false, error: true };
      }
      if (selectorTargetsRoot(value)) {
        return { valid: false, count: 0, unsafe: true, error: false };
      }
      let nodes;
      try {
        nodes = document.querySelectorAll(value);
      } catch {
        return { valid: false, count: 0, unsafe: false, error: true };
      }
      let unsafe = false;
      for (const node of nodes) {
        if (node === document.body || node === document.documentElement ||
            node === root || (notice && node === notice.root) ||
            node.localName === HOST_TAG || node.localName === TOAST_TAG) {
          unsafe = true;
          break;
        }
      }
      return { valid: true, count: nodes.length, unsafe, error: false };
    }

    function updateDerivedStyles() {
      if (mode !== 'block') return;
      const value = panelSelector.value.trim();
      const safeValue = value ? safeCssSelector(value) : '';
      let matchCss = '';
      if (!previewOn && matchState.valid && !matchState.unsafe &&
          matchState.count > 1 && matchState.count <= 200) {
        matchCss = `${safeValue} { outline: 2px dashed rgba(239, 68, 68, .9) !important; outline-offset: -2px !important; }`;
      }
      matchStyleEl = setPageStyle(matchStyleEl, matchCss);

      let previewCss = '';
      if (previewOn && matchState.valid && !matchState.unsafe && matchState.count > 0) {
        previewCss = `${safeValue} { display: none !important; }`;
      }
      previewStyleEl = setPageStyle(previewStyleEl, previewCss);
    }

    function refreshMatchToggle() {
      const value = panelSelector.value.trim();
      let target = '';
      let label = '';
      if (uniqueSelector && broadSelector && uniqueSelector !== broadSelector) {
        if (value === uniqueSelector) {
          target = broadSelector;
          label = t('matchSimilar', [String(broadCount)]);
        } else if (value === broadSelector) {
          target = uniqueSelector;
          label = t('matchSingle');
        } else {
          target = uniqueSelector;
          label = t('useAutoSelector');
        }
      } else if (uniqueSelector && value !== uniqueSelector) {
        target = uniqueSelector;
        label = t('useAutoSelector');
      } else if (!uniqueSelector && broadSelector && value !== broadSelector) {
        target = broadSelector;
        label = t('useAutoSelector');
      }
      matchToggleBtn.hidden = !target;
      matchToggleBtn.textContent = label;
      matchToggleBtn.dataset.target = target;
    }

    function updatePathPreview() {
      if (!pathPreview || !pathCheck) return;
      pathPreview.hidden = !pathCheck.checked;
      if (!pathCheck.checked) return;
      const visiblePath = selectedPath || '/';
      pathPreview.textContent = visiblePath;
      pathPreview.title = t('pathScopeTitle', [visiblePath]);
      const label = pathCheck.parentElement;
      if (label) label.title = pathPreview.title;
    }

    function setPathFromLocation() {
      const result = normalizePathResult(location.pathname);
      if (!result.ok) {
        selectedPath = '';
        pathCheck.checked = false;
        updatePathPreview();
        showMessage(t(result.error === 'tooLong' ? 'rulePathTooLong' : 'rulePathInvalid', [
          String(IUXX.MAX_PATH_LENGTH)
        ]));
        return false;
      }
      selectedPath = result.value;
      updatePathPreview();
      return true;
    }

    function pathDidChange() {
      if (mode !== 'block' || !pathCheck || !pathCheck.checked) return;
      setPathFromLocation();
      refreshPanel();
    }

    function refreshPanel() {
      if (mode !== 'block' || !panel || !selection) return;
      const el = currentElement();
      if (!el) return;
      panelDepth.textContent = selection.length > 1 ? t('selectionDepth', [String(selection.length)]) : '';
      panelDesc.textContent = describeElement(el) || el.localName;
      panelDesc.title = panelDesc.textContent;
      updatePathPreview();

      const value = panelSelector.value.trim();
      matchState = inspectSelector(value);
      if (previewOn && (!matchState.valid || matchState.unsafe || matchState.count === 0)) {
        previewOn = false;
      }
      previewBtn.classList.toggle('active', previewOn);
      previewBtn.setAttribute('aria-pressed', previewOn ? 'true' : 'false');
      previewBtn.textContent = previewOn ? t('previewOff') : t('preview');
      previewBtn.disabled = saving || !matchState.valid || matchState.unsafe || matchState.count === 0;

      matchText.classList.toggle('warn',
        !matchState.valid || matchState.unsafe || matchState.count === 0 || matchState.count > 100);
      if (!value) {
        matchText.textContent = t('noSelector');
      } else if (matchState.unsafe) {
        matchText.textContent = t('selectorUnsafe');
      } else if (!matchState.valid) {
        matchText.textContent = t('selectorInvalid');
      } else if (matchState.count === 0) {
        matchText.textContent = t('selectorNoMatch');
      } else if (matchState.count > 100) {
        matchText.textContent = t('matchCountLarge', [String(matchState.count)]);
      } else {
        matchText.textContent = t(pluralMessageKey('matchCount', matchState.count), [String(matchState.count)]);
      }

      refreshMatchToggle();
      const parent = el.parentElement;
      shrinkBtn.disabled = saving || !selection || selection.length <= 1;
      growBtn.disabled = saving || !parent || parent === document.body || parent === document.documentElement;
      prevElementBtn.disabled = saving;
      nextElementBtn.disabled = saving;
      reselectBtn.disabled = saving;
      confirmBtn.disabled = saving || !matchState.valid || matchState.unsafe || matchState.count === 0;
      confirmBtn.textContent = saving ? t('blocking') : t('block');

      let warning = '';
      if (selectionInShadow) warning = t('shadowWarning');
      if (scopeSelect.value === 'global') {
        warning += (warning ? ' ' : '') + t('globalScopeWarning');
      }
      panelWarning.textContent = warning;
      panelWarning.classList.toggle('show', !!warning);

      updateDerivedStyles();
    }

    function clearDerivedStyles() {
      matchStyleEl = setPageStyle(matchStyleEl, '');
      previewStyleEl = setPageStyle(previewStyleEl, '');
      previewOn = false;
    }

    function recomputeSelection() {
      clearTimeout(selectorRefreshTimer);
      selectorRefreshTimer = 0;
      const el = currentElement();
      uniqueSelector = el && el.isConnected ? generateSelector(el) || '' : '';
      broadSelector = '';
      broadCount = 0;
      if (el && el.isConnected) {
        const broad = generateBroadSelector(el);
        if (broad && broad.selector !== uniqueSelector && (!uniqueSelector || broad.count > 1)) {
          broadSelector = broad.selector;
          broadCount = broad.count;
        }
      }
      if (uniqueSelector) {
        panelSelector.value = uniqueSelector;
      } else if (broadSelector) {
        panelSelector.value = broadSelector;
      } else {
        panelSelector.value = '';
      }
      refreshPanel();
      schedulePaint();
    }

    function showMessage(text) {
      if (!panelMsg) return;
      panelMsg.textContent = text || '';
      panelMsg.classList.toggle('show', !!text);
      clampPanelToViewport();
    }

    function panelTopLimit() {
      return 6;
    }

    function updatePanelBottom() {
      if (!panel || !panel.classList.contains('show') || panelMoved) return;
      const viewport = window.visualViewport;
      let obscured = 0;
      if (viewport && viewport.height > 0) {
        obscured = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      }
      panel.style.bottom = `${panelBaseBottom + obscured}px`;
    }

    function clampPanelToViewport() {
      if (!panel || !panelMoved || destroyed || !panel.classList.contains('show')) return;
      const rect = panel.getBoundingClientRect();
      const margin = 6;
      const minTop = panelTopLimit();
      const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
      const maxTop = Math.max(minTop, window.innerHeight - rect.height - margin);
      const left = Math.min(Math.max(margin, rect.left), maxLeft);
      const top = Math.min(Math.max(minTop, rect.top), maxTop);
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
    }

    function startPanelDrag(event) {
      if (mode !== 'block' || dragPointerId !== null || event.button !== 0 ||
          !panel.classList.contains('show')) return;
      const target = event.target;
      if (target && typeof target.closest === 'function' && target.closest('button')) return;
      const rect = panel.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      dragPointerId = event.pointerId;
      dragOffsetX = event.clientX - rect.left;
      dragOffsetY = event.clientY - rect.top;
      dragWidth = rect.width;
      dragHeight = rect.height;
      dragMinTop = panelTopLimit();
      panelMoved = true;
      panel.style.left = `${rect.left}px`;
      panel.style.top = `${rect.top}px`;
      panel.style.bottom = 'auto';
      panel.style.transform = 'none';
      panel.classList.add('dragging');
      if (panelGrip.setPointerCapture) {
        try {
          panelGrip.setPointerCapture(event.pointerId);
        } catch {
        }
      }
      event.preventDefault();
    }

    function movePanelDrag(event) {
      if (dragPointerId === null || event.pointerId !== dragPointerId) return;
      event.preventDefault();
      const margin = 6;
      const maxLeft = Math.max(margin, window.innerWidth - dragWidth - margin);
      const maxTop = Math.max(dragMinTop, window.innerHeight - dragHeight - margin);
      const left = Math.min(Math.max(margin, event.clientX - dragOffsetX), maxLeft);
      const top = Math.min(Math.max(dragMinTop, event.clientY - dragOffsetY), maxTop);
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
    }

    function endPanelDrag(event) {
      if (dragPointerId === null || event.pointerId !== dragPointerId) return;
      if (panelGrip.hasPointerCapture && panelGrip.hasPointerCapture(event.pointerId)) {
        panelGrip.releasePointerCapture(event.pointerId);
      }
      dragPointerId = null;
      panel.classList.remove('dragging');
    }

    function selectElement(info) {
      if (!info || !info.el || !isPageElement(info.el) || !info.el.isConnected || saving) return;
      selection = [info.el];
      baseInShadow = !!info.inShadow;
      selectionInShadow = baseInShadow;
      hoverInfo = null;
      panelTitle.textContent = t('selectionRange');
      panel.classList.remove('panel-empty');
      panel.classList.add('show');
      updatePanelBottom();
      showMessage('');
      recomputeSelection();
    }

    function growRange() {
      if (!selection || saving) return;
      const parent = currentElement().parentElement;
      if (!parent || parent === document.body || parent === document.documentElement) {
        showMessage(t('outermostRange'));
        return;
      }
      selection.push(parent);
      selectionInShadow = false;
      showMessage('');
      recomputeSelection();
    }

    function shrinkRange() {
      if (!selection || saving || selection.length <= 1) return;
      selection.pop();
      selectionInShadow = selection.length === 1 ? baseInShadow : false;
      showMessage('');
      recomputeSelection();
    }

    function siblingElement(el, direction) {
      let node = direction < 0 ? el.previousElementSibling : el.nextElementSibling;
      while (node && (!node.isConnected || !isPageElement(node))) {
        node = direction < 0 ? node.previousElementSibling : node.nextElementSibling;
      }
      return node;
    }

    function stepElement(direction) {
      if (saving) return;
      if (!selection) {
        const info = keyboardNeighbor(direction);
        if (!info) {
          showMessage(t('noMoreElements'));
          return;
        }
        hoverInfo = info;
        panelDesc.textContent = describeElement(info.el) || info.el.localName;
        showMessage('');
        schedulePaint();
        return;
      }
      const el = currentElement();
      if (!el || !el.isConnected) return;
      const sibling = siblingElement(el, direction);
      const ordered = !sibling ? keyboardNeighbor(direction) : null;
      const target = sibling || (ordered && ordered.el);
      if (!target) {
        showMessage(t('noMoreElements'));
        return;
      }
      selection = [target];
      baseInShadow = false;
      selectionInShadow = false;
      hoverInfo = null;
      showMessage('');
      recomputeSelection();
    }

    function resetSelection() {
      if (!selection || saving) return;
      selection = null;
      selectionInShadow = false;
      baseInShadow = false;
      uniqueSelector = '';
      broadSelector = '';
      matchState = { valid: false, count: 0, unsafe: false };
      clearDerivedStyles();
      panelTitle.textContent = t('panelEmptyTitle');
      panelDesc.textContent = coarsePointer ? t('pickerHudTap') : t('pickerHudClick');
      panelDepth.textContent = '';
      panel.classList.add('panel-empty');
      panel.classList.add('show');
      panelSelector.value = '';
      updatePanelBottom();
      showMessage('');
      if (lastPoint.x >= 0) {
        hoverInfo = targetInfoFromPoint(lastPoint.x, lastPoint.y);
      } else {
        const elements = pageElementOrder();
        hoverInfo = elements.length ? { el: elements[0], inShadow: false } : null;
      }
      schedulePaint();
    }

    async function confirmSelection() {
      if (mode !== 'block' || !selection || saving) return;
      clearTimeout(selectorRefreshTimer);
      selectorRefreshTimer = 0;
      const el = currentElement();
      if (!el || !el.isConnected) {
        showMessage(t('elementGone'));
        return;
      }
      const selector = panelSelector.value.trim();
      if (!selector) {
        showMessage(t('selectorFailed'));
        return;
      }
      const state = inspectSelector(selector);
      if (!state.valid || state.unsafe || state.count === 0) {
        showMessage(state.unsafe ? t('selectorUnsafe') : t('selectorRequired'));
        return;
      }

      if (pathCheck.checked && !setPathFromLocation()) return;
      const target = ruleTargetForScope(scopeSelect.value, hostname);
      if (!target.host) {
        showMessage(t('scopeUnavailable'));
        return;
      }
      const path = selectedPath;
      const preview = describeElement(el);
      saving = true;
      panelMsg.classList.remove('show');
      refreshPanel();

      let result = null;
      try {
        result = await sendMessageWithRetry({
          type: 'ADD_RULE',
          hostname: target.host,
          selector,
          preview,
          scope: target.scope,
          path
        }, 2, 2500);
      } catch (error) {
        console.warn('[IUxx] Background messaging failed.', error);
        if (destroyed) {
          notify(t('backgroundUnavailable'));
          return;
        }
        saving = false;
        showMessage(t('backgroundUnavailable'));
        refreshPanel();
        return;
      }
      if (destroyed) {
        if (result && result.ok) notify(path ? t('blockSuccessPath', [path || '/']) : t('blockSuccess'));
        else notify(t('saveFailed'));
        return;
      }

      if (!result || !result.ok) {
        saving = false;
        if (result && result.error === 'whitelisted') showMessage(t('siteWhitelisted'));
        else if (result && result.error === 'limit') showMessage(t('ruleLimit'));
        else if (result && result.error === 'limitTotal') showMessage(t('ruleLimitTotal'));
        else showMessage(t('saveFailed'));
        refreshPanel();
        return;
      }
      if (result.duplicate) {
        saving = false;
        if (result.rule && result.rule.enabled === false) {
          showMessage(t('alreadyBlockedDisabled'));
        } else {
          await syncFromStorage();
          if (destroyed) {
            notify(t('alreadyBlocked'));
            return;
          }
          showMessage(t('alreadyBlocked'));
        }
        refreshPanel();
        return;
      }

      saving = false;
      previewOn = false;
      const ruleId = result.rule && result.rule.id;
      const undoAction = ruleId
        ? async () => {
          let removed = null;
          try {
            removed = await sendMessageWithRetry({ type: 'REMOVE_RULE', id: ruleId }, 2, 2000);
          } catch (error) {
            console.warn('[IUxx] Background remove failed.', error);
            return false;
          }
          if (!removed || !removed.ok) return false;
          await syncFromStorage();
          return true;
        }
        : null;
      await syncFromStorage();
      if (settings.keepPickerOpen) {
        if (panel) resetSelection();
      } else {
        stopPicker();
      }
      notify(path ? t('blockSuccessPath', [path || '/']) : t('blockSuccess'), undoAction ? {
        actionLabel: t('undo'),
        onAction: undoAction,
        doneText: t('undone'),
        failText: t('undoFailed')
      } : {});
    }

    function isScrollLockCandidate(el) {
      let node = el;
      while (node && node !== document.body && node !== document.documentElement) {
        const style = getComputedStyle(node);
        if (style.position === 'fixed' || style.position === 'sticky') return true;
        node = node.parentElement;
      }
      return false;
    }

    function styleValue(el, property) {
      return {
        value: el.style.getPropertyValue(property),
        priority: el.style.getPropertyPriority(property)
      };
    }

    function restoreStyleValue(el, property, saved) {
      if (!el) return;
      if (saved.value) el.style.setProperty(property, saved.value, saved.priority);
      else el.style.removeProperty(property);
    }

    function unlockScrollIfNeeded(el) {
      if (!isScrollLockCandidate(el)) return;
      const body = document.body;
      const docEl = document.documentElement;
      if (!body || !docEl) return;
      if (!scrollUnlock) {
        scrollUnlock = {
          bodyOverflow: styleValue(body, 'overflow'),
          bodyPosition: styleValue(body, 'position'),
          docOverflow: styleValue(docEl, 'overflow'),
          docPosition: styleValue(docEl, 'position')
        };
      }
      try {
        if (getComputedStyle(body).overflowY === 'hidden') {
          body.style.setProperty('overflow', 'auto', 'important');
        }
        if (getComputedStyle(body).position === 'fixed') {
          body.style.setProperty('position', 'initial', 'important');
        }
        if (getComputedStyle(docEl).overflowY === 'hidden') {
          docEl.style.setProperty('overflow', 'auto', 'important');
        }
        if (getComputedStyle(docEl).position === 'fixed') {
          docEl.style.setProperty('position', 'initial', 'important');
        }
      } catch {
      }
    }

    function restoreScrollUnlock() {
      if (!scrollUnlock) return;
      const body = document.body;
      const docEl = document.documentElement;
      restoreStyleValue(body, 'overflow', scrollUnlock.bodyOverflow);
      restoreStyleValue(body, 'position', scrollUnlock.bodyPosition);
      restoreStyleValue(docEl, 'overflow', scrollUnlock.docOverflow);
      restoreStyleValue(docEl, 'position', scrollUnlock.docPosition);
      scrollUnlock = null;
    }

    function updateZapHud() {
      zapCount.textContent = t(pluralMessageKey('zapCount', zapped.length), [String(zapped.length)]);
      if (zapUndoBtn) zapUndoBtn.disabled = zapped.length === 0;
    }

    function undoZapWithNotice() {
      const result = undoZap();
      if (result === false) {
        notify(t('undoFailed'));
        return;
      }
      notify(result.message, result.more ? {
        actionLabel: t('undo'),
        onAction: undoZap,
        doneText: t('zapUndone'),
        failText: t('undoFailed'),
        duration: 9000
      } : { duration: 5000 });
    }

    function undoZap() {
      const outcome = undoLatest(zapped, ({ el, parent, next }) => {
        if (!parent || !parent.isConnected) return 'missing';
        try {
          if (next && next.parentNode === parent) parent.insertBefore(el, next);
          else parent.appendChild(el);
          return true;
        } catch {
          return false;
        }
      });
      if (!outcome.ok) return false;
      updateZapHud();
      if (!zapped.length) restoreScrollUnlock();
      if (!outcome.restored) {
        return {
          message: t('zapUndoMissing', [String(outcome.remaining)]),
          more: outcome.remaining > 0
        };
      }
      return {
        message: outcome.remaining ? t('zapUndoneMore', [String(outcome.remaining)]) : t('zapUndone'),
        more: outcome.remaining > 0
      };
    }

    function zapElement(info) {
      if (!info || !info.el || !isPageElement(info.el)) return;
      const el = info.el;
      if (el === document.body || el === document.documentElement) return;
      const parent = el.parentElement;
      if (!parent) return;
      hoverInfo = info;
      const nextInfo = keyboardNeighbor(1) || keyboardNeighbor(-1);
      const next = el.nextSibling;
      unlockScrollIfNeeded(el);
      el.remove();
      zapped.push({ el, parent, next });
      updateZapHud();
      hoverInfo = nextInfo && nextInfo.el.isConnected ? nextInfo : null;
      if (!hoverInfo && lastPoint.x < 0) {
        const elements = pageElementOrder();
        if (elements.length) hoverInfo = { el: elements[0], inShadow: false };
      }
      if (lastPoint.x >= 0) hoverInfo = targetInfoFromPoint(lastPoint.x, lastPoint.y);
      schedulePaint();
      notify(t('zapSuccess'), {
        actionLabel: t('undo'),
        onAction: undoZap,
        doneText: t('zapUndone'),
        failText: t('undoFailed'),
        duration: 9000
      });
    }

    function stopAndReport() {
      const count = zapped.length;
      stopPicker();
      if (mode === 'zap' && count) {
        notify(t(pluralMessageKey('zapExitHint', count), [String(count)]), {
          actionLabel: t('undo'),
          onAction: undoZap,
          doneText: t('zapUndone'),
          failText: t('undoFailed'),
          duration: 12000
        });
      }
    }

    function toastOffset() {
      const target = mode === 'zap'
        ? zapBar
        : (panel && panel.classList.contains('show') ? panel : null);
      if (!target) return 24;
      const rect = target.getBoundingClientRect();
      if (!rect || rect.height < 1) return 24;
      const above = Math.round(window.innerHeight - rect.top + 12);
      return Math.min(Math.max(24, above), Math.max(24, window.innerHeight - 72));
    }

    function onMouseMove(event) {
      lastPoint.x = event.clientX;
      lastPoint.y = event.clientY;
      if (selection) return;
      hoverInfo = targetInfoFromEvent(event);
      schedulePaint();
    }

    function onMouseLeave() {
      if (selection) return;
      hoverInfo = null;
      schedulePaint();
    }

    function onMouseOut(event) {
      if (!event.relatedTarget) onMouseLeave();
    }

    function onClick(event) {
      if (isOwnEvent(event)) return;
      const info = targetInfoFromEvent(event);
      event.preventDefault();
      event.stopImmediatePropagation();
      event.stopPropagation();
      if (!info) return;
      if (mode === 'zap') zapElement(info);
      else selectElement(info);
    }

    function onGuard(event) {
      if (isOwnEvent(event)) return;
      if (event.type === 'contextmenu' || event.type === 'dblclick' ||
          event.type === 'selectstart' || event.type === 'dragstart' ||
          event.type === 'auxclick') {
        event.preventDefault();
      }
      event.stopImmediatePropagation();
      event.stopPropagation();
    }

    function isEditableTarget(target) {
      if (!target) return false;
      const name = String(target.localName || '').toLowerCase();
      return name === 'input' || name === 'textarea' || name === 'select' || !!target.isContentEditable;
    }

    function trapFocus(event) {
      event.preventDefault();
      event.stopImmediatePropagation();
      event.stopPropagation();
      const container = mode === 'zap' ? zapBar : panel;
      if (!container) return;
      const items = Array.from(container.querySelectorAll('button, input, select, [tabindex="0"]')).filter((el) => {
        if (el.disabled || el.hidden) return false;
        return typeof el.getClientRects !== 'function' || el.getClientRects().length > 0;
      });
      if (notice && notice.button && notice.button.isConnected) items.push(notice.button);
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const current = path[0] || event.target;
      let index = items.indexOf(current);
      if (!items.length) {
        container.focus();
        return;
      }
      if (index === -1) index = event.shiftKey ? 0 : -1;
      const next = (index + (event.shiftKey ? -1 : 1) + items.length) % items.length;
      items[next].focus();
    }

    function stopKey(event) {
      event.preventDefault();
      event.stopImmediatePropagation();
      event.stopPropagation();
    }

    function onKeyDown(event) {
      if (event.key === 'Tab') {
        trapFocus(event);
        return;
      }
      const hasSelection = mode === 'block' && !!selection;
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const eventTarget = path[0] || event.target;
      const hasTarget = hasSelection || !!(hoverInfo && hoverInfo.el && hoverInfo.el.isConnected);
      const action = pickerKeyAction(event.key, mode, hasTarget, hasSelection);
      if (!action) return;
      if (action === 'exit') {
        stopKey(event);
        if (mode === 'zap') stopAndReport();
        else stopPicker();
        return;
      }
      if (isEditableTarget(eventTarget)) return;
      const own = isOwnEvent(event);
      if (own && (action === 'select' || action === 'confirm') &&
          eventTarget !== panel && eventTarget !== zapBar) return;
      stopKey(event);
      if (action === 'zap') {
        zapElement(hoverInfo);
      } else if (action === 'previous') {
        stepElement(-1);
      } else if (action === 'next') {
        stepElement(1);
      } else if (action === 'grow') {
        growRange();
      } else if (action === 'shrink') {
        shrinkRange();
      } else if (action === 'select') {
        selectElement(hoverInfo);
      } else if (action === 'confirm') {
        confirmSelection();
      }
    }

    function onViewportChange() {
      updatePanelBottom();
      clampPanelToViewport();
      if (selection) {
        schedulePaint();
        return;
      }
      if (lastPoint.x >= 0) hoverInfo = targetInfoFromPoint(lastPoint.x, lastPoint.y);
      schedulePaint();
    }

    if (mode === 'block') {
      panelGrip.addEventListener('pointerdown', startPanelDrag);
      panelHead.addEventListener('pointerdown', startPanelDrag);
      shrinkBtn.addEventListener('click', shrinkRange);
      growBtn.addEventListener('click', growRange);
      prevElementBtn.addEventListener('click', () => stepElement(-1));
      nextElementBtn.addEventListener('click', () => stepElement(1));
      reselectBtn.addEventListener('click', resetSelection);
      confirmBtn.addEventListener('click', confirmSelection);
      scopeSelect.addEventListener('change', refreshPanel);
      pathCheck.addEventListener('change', () => {
        if (pathCheck.checked) setPathFromLocation();
        else {
          selectedPath = '';
          updatePathPreview();
        }
        refreshPanel();
      });
      previewBtn.addEventListener('click', () => {
        if (!selection) return;
        previewOn = !previewOn;
        refreshPanel();
      });
      matchToggleBtn.addEventListener('click', () => {
        const target = matchToggleBtn.dataset.target || '';
        if (!target) return;
        clearTimeout(selectorRefreshTimer);
        selectorRefreshTimer = 0;
        panelSelector.value = target;
        showMessage('');
        refreshPanel();
      });
      panelSelector.addEventListener('input', () => {
        showMessage('');
        clearTimeout(selectorRefreshTimer);
        selectorRefreshTimer = setTimeout(() => {
          selectorRefreshTimer = 0;
          refreshPanel();
        }, 120);
      });
      panelSelector.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          confirmSelection();
        }
      });
    }

    const viewport = window.visualViewport;
    const guardTypes = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick',
      'contextmenu', 'dragstart', 'selectstart', 'auxclick', 'touchstart', 'touchend'];
    guardTypes.forEach((type) => window.addEventListener(type, onGuard, true));
    window.addEventListener('mousemove', onMouseMove, true);
    window.addEventListener('mouseout', onMouseOut, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange, true);
    if (viewport) {
      viewport.addEventListener('resize', onViewportChange);
      viewport.addEventListener('scroll', onViewportChange);
    }
    if (mode === 'block') {
      window.addEventListener('pointermove', movePanelDrag, { passive: false });
      window.addEventListener('pointerup', endPanelDrag);
      window.addEventListener('pointercancel', endPanelDrag);
    }

    if (mode === 'zap') updateZapHud();
    schedulePaint();
    const initialFocus = mode === 'zap' ? zapBar : panel;
    if (initialFocus && typeof initialFocus.focus === 'function') {
      try {
        initialFocus.focus({ preventScroll: true });
      } catch {
        initialFocus.focus();
      }
    }

    return {
      mode,
      toastOffset,
      pathDidChange,
      preselectAt(x, y) {
        const info = targetInfoFromPoint(x, y);
        if (!info) return;
        lastPoint.x = x;
        lastPoint.y = y;
        if (mode === 'zap') {
          hoverInfo = info;
          schedulePaint();
        } else {
          selectElement(info);
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        clearTimeout(selectorRefreshTimer);
        selectorRefreshTimer = 0;
        if (rafId) cancelAnimationFrame(rafId);
        guardTypes.forEach((type) => window.removeEventListener(type, onGuard, true));
        window.removeEventListener('mousemove', onMouseMove, true);
        window.removeEventListener('mouseout', onMouseOut, true);
        window.removeEventListener('click', onClick, true);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('scroll', onViewportChange, true);
        window.removeEventListener('resize', onViewportChange, true);
        if (viewport) {
          viewport.removeEventListener('resize', onViewportChange);
          viewport.removeEventListener('scroll', onViewportChange);
        }
        if (mode === 'block') {
          window.removeEventListener('pointermove', movePanelDrag, { passive: false });
          window.removeEventListener('pointerup', endPanelDrag);
          window.removeEventListener('pointercancel', endPanelDrag);
        }
        clearDerivedStyles();
        cursorStyle.remove();
        root.remove();
        if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
          try {
            previousFocus.focus({ preventScroll: true });
          } catch {
            previousFocus.focus();
          }
        }
      }
    };
  }
})();