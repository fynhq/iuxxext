(function () {
  'use strict';
  if (globalThis.IUXX_SELECTOR) return;

  const {
    looksDynamicId,
    stableClasses,
    MAX_SELECTOR_LENGTH
  } = IUXX;

  const MAX_DEPTH = 32;
  const ATTRIBUTE_CANDIDATES = [
    'data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy',
    'name', 'aria-label', 'role'
  ];
  const MEDIA_TAGS = new Set(['img', 'iframe', 'embed', 'video', 'audio', 'source']);

  function isUnique(selector) {
    try {
      return document.querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  }

  function countMatches(selector) {
    try {
      return document.querySelectorAll(selector).length;
    } catch {
      return 0;
    }
  }

  function selectorForId(el) {
    if (!el.id || looksDynamicId(el.id)) return null;
    const selector = '#' + CSS.escape(el.id);
    return isUnique(selector) ? selector : null;
  }

  function escapeAttrValue(value) {
    return String(value)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/[\r\n\f]/g, ' ');
  }

  function mediaAttributeCandidates(el) {
    const out = [];
    const tag = el.localName;
    if (tag === 'a') {
      const href = el.getAttribute('href');
      if (href) {
        const trimmed = href.trim();
        const withoutHash = trimmed.split('#')[0];
        const clean = withoutHash.split('?')[0];
        if (clean && clean.length <= 220) {
          out.push({ name: 'href', value: clean, op: clean !== trimmed ? '^' : '=' });
        }
      }
    }
    if (MEDIA_TAGS.has(tag)) {
      const src = el.getAttribute('src');
      if (src) {
        const trimmed = src.trim();
        if (trimmed && !trimmed.startsWith('data:') && !trimmed.startsWith('blob:') && trimmed.length <= 300) {
          out.push({ name: 'src', value: trimmed, op: '=' });
        }
      }
    }
    if (tag === 'img') {
      const alt = el.getAttribute('alt');
      if (alt && alt.length <= 120) out.push({ name: 'alt', value: alt, op: '=' });
    }
    return out;
  }

  function attributeCandidates(el) {
    const out = [];
    for (const name of ATTRIBUTE_CANDIDATES) {
      const value = el.getAttribute(name);
      if (!value || value.length > 160) continue;
      out.push({ name, value, op: '=' });
    }
    out.push(...mediaAttributeCandidates(el));
    return out;
  }

  function attributeSelector(el, candidate) {
    return `${el.localName}[${candidate.name}${candidate.op}"${escapeAttrValue(candidate.value)}"]`;
  }

  function selectorForAttributes(el) {
    for (const candidate of attributeCandidates(el)) {
      const selector = attributeSelector(el, candidate);
      if (selector.length <= MAX_SELECTOR_LENGTH && isUnique(selector)) return selector;
    }
    return null;
  }

  function selectorForClasses(el) {
    const classes = stableClasses(el);
    if (!classes.length) return null;
    const tag = el.localName;
    const combos = [classes];
    for (const cls of classes) combos.push([cls]);
    for (const combo of combos) {
      const selector = tag + '.' + combo.map((name) => CSS.escape(name)).join('.');
      if (selector.length <= MAX_SELECTOR_LENGTH && isUnique(selector)) return selector;
    }
    return null;
  }

  function sameTypeSiblings(el) {
    const parent = el.parentElement;
    if (!parent) return false;
    let count = 0;
    for (const child of parent.children) {
      if (child.localName === el.localName && ++count > 1) return true;
    }
    return false;
  }

  function nthOfType(el) {
    let index = 1;
    let sibling = el.previousElementSibling;
    while (sibling) {
      if (sibling.localName === el.localName) index += 1;
      sibling = sibling.previousElementSibling;
    }
    return index;
  }

  function structuralSegment(el) {
    let segment = el.localName;
    const classes = stableClasses(el).slice(0, 2);
    if (classes.length) segment += '.' + classes.map((name) => CSS.escape(name)).join('.');
    if (sameTypeSiblings(el)) segment += `:nth-of-type(${nthOfType(el)})`;
    return segment;
  }

  function generateSelector(el) {
    if (!(el instanceof Element) || !el.isConnected) return null;
    if (el === document.body || el === document.documentElement) return null;

    const idSelector = selectorForId(el);
    if (idSelector) return idSelector;

    const attrSelector = selectorForAttributes(el);
    if (attrSelector) return attrSelector;

    const classSelector = selectorForClasses(el);
    if (classSelector) return classSelector;

    const parts = [];
    let node = el;
    let anchored = false;
    for (let depth = 0; node && depth < MAX_DEPTH; depth += 1) {
      if (node === document.body || node === document.documentElement) {
        parts.unshift(node.localName);
        anchored = true;
        break;
      }
      if (node !== el) {
        const ancestorId = selectorForId(node);
        if (ancestorId) {
          parts.unshift(ancestorId);
          anchored = true;
          break;
        }
        const ancestorAttr = selectorForAttributes(node);
        if (ancestorAttr) {
          parts.unshift(ancestorAttr);
          anchored = true;
          break;
        }
      }
      parts.unshift(structuralSegment(node));
      node = node.parentElement;
    }

    if (!anchored || !parts.length) return null;
    const selector = parts.join(' > ');
    if (selector.length > MAX_SELECTOR_LENGTH) return null;
    return isUnique(selector) ? selector : null;
  }

  function broadPathSelector(el) {
    const parts = [];
    let node = el;
    let anchored = false;
    let strong = false;
    for (let depth = 0; node && depth < 16; depth += 1) {
      if (node !== el) {
        const anchor = selectorForId(node) || selectorForAttributes(node);
        if (anchor) {
          parts.unshift(anchor);
          anchored = true;
          strong = true;
          break;
        }
      }
      const classes = stableClasses(node).slice(0, 2);
      let segment = node.localName;
      if (classes.length) {
        segment += '.' + classes.map((name) => CSS.escape(name)).join('.');
        strong = true;
      }
      if (node !== el && sameTypeSiblings(node)) {
        segment += `:nth-of-type(${nthOfType(node)})`;
      }
      parts.unshift(segment);
      if (node === document.body || node === document.documentElement) {
        anchored = true;
        break;
      }
      node = node.parentElement;
    }
    if (!anchored || !parts.length || !strong) return null;
    const selector = parts.join(' > ');
    return selector.length <= MAX_SELECTOR_LENGTH ? selector : null;
  }

  function generateBroadSelector(el) {
    if (!(el instanceof Element) || !el.isConnected) return null;
    if (el === document.body || el === document.documentElement) return null;

    const candidates = [];
    const classes = stableClasses(el);
    if (classes.length) {
      candidates.push(el.localName + '.' + classes.map((name) => CSS.escape(name)).join('.'));
      for (const name of classes) {
        candidates.push(el.localName + '.' + CSS.escape(name));
      }
    }
    for (const candidate of attributeCandidates(el)) {
      const selector = attributeSelector(el, candidate);
      if (selector.length <= MAX_SELECTOR_LENGTH) candidates.push(selector);
    }
    const path = broadPathSelector(el);
    if (path) candidates.push(path);
    const id = selectorForId(el);
    if (id) candidates.push(id);

    const seen = new Set();
    let best = null;
    let fallback = null;
    for (const selector of candidates) {
      if (!selector || seen.has(selector) || selector.length > MAX_SELECTOR_LENGTH) continue;
      seen.add(selector);
      const count = countMatches(selector);
      if (count <= 0) continue;
      if (count > 1) {
        if (!best || count < best.count) best = { selector, count };
      } else if (!fallback) {
        fallback = { selector, count };
      }
    }
    return best || fallback;
  }

  globalThis.IUXX_SELECTOR = Object.freeze({
    generateSelector,
    generateBroadSelector
  });
})();