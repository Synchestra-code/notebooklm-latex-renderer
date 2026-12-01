/**
 * @fileoverview Content script for Gemini Notebook & NotebookLM LaTeX Enhancer.
 *
 * Designed to safely coexist with Gemini Notebook's native LaTeX renderer:
 * - Never touches editable inputs, code blocks, or already-rendered native math.
 * - Uses time-sliced incremental rendering to prevent UI freezes on large documents.
 * - Pauses MutationObserver during DOM updates to prevent infinite feedback loops.
 * - Adds mhchem chemistry/unit rendering (\ce{...}, \pu{...}) and Click-to-Copy LaTeX.
 */
(function () {
  'use strict';

  const parser = globalThis.NLMLatexParser;
  if (!parser || typeof katex === 'undefined') {
    return;
  }

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    highlightMode: 'auto', // 'auto' | 'none' | 'custom'
    customBgColor: '#6366f1',
    enableSingleDollar: true,
    enableMhchem: true,
    clickToCopy: true,
    debug: false,
  });

  const EXCLUDED_TAGS = new Set([
    'SCRIPT',
    'NOSCRIPT',
    'STYLE',
    'TEXTAREA',
    'INPUT',
    'SELECT',
    'OPTION',
    'PRE',
    'CODE',
    'KBD',
    'SAMP',
    'SVG',
    'MATH',
    'CANVAS',
    'IFRAME',
    'AUDIO',
    'VIDEO',
  ]);

  const EXCLUDED_SELECTOR =
    '.katex, .katex-display, .nlm-latex-rendered, mjx-container, [data-nlm-latex-skip], [contenteditable="true"], [contenteditable=""]';

  const DEBOUNCE_DELAY_MS = 180;
  const TIME_BUDGET_MS = 10;
  const MAX_NODES_PER_SLICE = 60;

  let settings = { ...DEFAULT_SETTINGS };
  let observer = null;
  let observerActive = false;
  let debounceTimer = null;
  let idleHandle = null;
  let toastTimer = null;

  const pendingRoots = new Set();
  /** @type {Text[]} */
  const textNodeQueue = [];
  const queuedTextNodes = new WeakSet();
  const processedSnapshots = new WeakMap();

  const scheduleIdle =
    typeof globalThis.requestIdleCallback === 'function'
      ? (cb) => globalThis.requestIdleCallback(cb, { timeout: 200 })
      : (cb) => globalThis.setTimeout(() => cb({ timeRemaining: () => TIME_BUDGET_MS }), 16);

  const cancelIdle =
    typeof globalThis.cancelIdleCallback === 'function'
      ? (id) => globalThis.cancelIdleCallback(id)
      : (id) => globalThis.clearTimeout(id);

  function debugLog(...args) {
    if (settings.debug) {
      console.log('[NLM LaTeX Enhancer]', ...args);
    }
  }

  // --- Theme & Style Attributes ---

  function applyStyleSettings() {
    const root = document.documentElement;
    if (!root) return;

    const effectiveHighlight = settings.enabled ? settings.highlightMode : 'none';
    root.dataset.nlmLatexHighlight = effectiveHighlight;
    root.dataset.nlmLatexCopy = settings.enabled && settings.clickToCopy ? 'true' : 'false';

    if (effectiveHighlight === 'custom' && settings.customBgColor) {
      root.style.setProperty('--nlm-latex-custom-bg', settings.customBgColor);
    } else {
      root.style.removeProperty('--nlm-latex-custom-bg');
    }
  }

  // --- Exclusion Checks ---

  /**
   * @param {Element | null} el
   * @returns {boolean}
   */
  function isExcludedElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (EXCLUDED_TAGS.has(el.tagName)) return true;
    if (el.isContentEditable) return true;
    if (typeof el.matches === 'function' && el.matches(EXCLUDED_SELECTOR)) return true;
    return false;
  }

  /**
   * Checks whether `node` or any of its ancestors should be skipped.
   * @param {Node | null} node
   * @returns {boolean}
   */
  function isInsideExcludedSubtree(node) {
    let cur = node && node.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (isExcludedElement(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  // --- Rendering ---

  /**
   * Renders LaTeX/mhchem segments inside a single Text node.
   * @param {Text} textNode
   * @returns {boolean} true if the DOM was modified
   */
  function renderTextNode(textNode) {
    if (!textNode.isConnected) return false;
    const parent = textNode.parentElement;
    if (!parent || isInsideExcludedSubtree(parent)) return false;

    const rawText = textNode.nodeValue;
    if (!rawText) return false;

    // Skip if we already processed this exact text snapshot on this node
    if (processedSnapshots.get(textNode) === rawText) return false;
    processedSnapshots.set(textNode, rawText);

    const parseOpts = {
      enableSingleDollar: settings.enableSingleDollar,
      enableMhchem: settings.enableMhchem,
    };

    if (!parser.containsPotentialMath(rawText, parseOpts)) return false;

    const segments = parser.splitMathSegments(rawText, parseOpts);
    const hasMath = segments.some((seg) => seg.type === 'math');
    if (!hasMath) return false;

    const fragment = document.createDocumentFragment();
    let renderedCount = 0;

    for (const seg of segments) {
      if (seg.type === 'text') {
        fragment.appendChild(document.createTextNode(seg.value));
        continue;
      }

      const wrapper = document.createElement(seg.display ? 'div' : 'span');
      wrapper.className = seg.display
        ? 'nlm-latex-rendered nlm-latex-display'
        : 'nlm-latex-rendered nlm-latex-inline';
      wrapper.dataset.latexSource = seg.value;

      try {
        katex.render(seg.value, wrapper, {
          displayMode: Boolean(seg.display),
          throwOnError: true,
          strict: 'ignore',
          trust: false,
        });
        fragment.appendChild(wrapper);
        renderedCount++;
      } catch (err) {
        // On parse failure, preserve original text untouched instead of breaking prose
        debugLog('Skipped invalid TeX expression:', seg.value, err.message);
        fragment.appendChild(document.createTextNode(seg.raw || seg.value));
      }
    }

    if (renderedCount === 0) return false;

    parent.replaceChild(fragment, textNode);
    return true;
  }

  // --- Time-Sliced Queue ---

  function enqueueTextNodesFromRoot(rootNode) {
    if (!rootNode || !rootNode.isConnected) return;

    if (rootNode.nodeType === Node.TEXT_NODE) {
      const textNode = /** @type {Text} */ (rootNode);
      if (
        !queuedTextNodes.has(textNode) &&
        !isInsideExcludedSubtree(textNode) &&
        parser.containsPotentialMath(textNode.nodeValue || '', settings)
      ) {
        queuedTextNodes.add(textNode);
        textNodeQueue.push(textNode);
      }
      return;
    }

    if (rootNode.nodeType !== Node.ELEMENT_NODE) return;
    if (isInsideExcludedSubtree(rootNode)) return;

    const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          return isExcludedElement(/** @type {Element} */ (node))
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP;
        }
        const value = node.nodeValue;
        if (!value || value.length < 3) return NodeFilter.FILTER_REJECT;
        if (processedSnapshots.get(node) === value) return NodeFilter.FILTER_REJECT;
        return parser.containsPotentialMath(value, settings)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      },
    });

    let current;
    while ((current = walker.nextNode())) {
      const textNode = /** @type {Text} */ (current);
      if (!queuedTextNodes.has(textNode)) {
        queuedTextNodes.add(textNode);
        textNodeQueue.push(textNode);
      }
    }
  }

  function processQueueSlice(deadline) {
    idleHandle = null;
    if (!settings.enabled || textNodeQueue.length === 0) return;

    const startTime = performance.now();
    let processed = 0;

    // Disconnect observer while mutating DOM to guarantee zero self-triggered loops
    pauseObserver();
    try {
      while (textNodeQueue.length > 0 && processed < MAX_NODES_PER_SLICE) {
        const elapsed = performance.now() - startTime;
        if (elapsed >= TIME_BUDGET_MS) break;
        if (deadline && typeof deadline.timeRemaining === 'function' && deadline.timeRemaining() < 2) {
          break;
        }

        const textNode = textNodeQueue.shift();
        queuedTextNodes.delete(textNode);
        renderTextNode(textNode);
        processed++;
      }
    } finally {
      resumeObserver();
    }

    if (textNodeQueue.length > 0) {
      idleHandle = scheduleIdle(processQueueSlice);
    }
  }

  function flushPendingRoots() {
    debounceTimer = null;
    if (!settings.enabled || pendingRoots.size === 0) {
      pendingRoots.clear();
      return;
    }

    const roots = Array.from(pendingRoots);
    pendingRoots.clear();

    for (const root of roots) {
      enqueueTextNodesFromRoot(root);
    }

    if (textNodeQueue.length > 0 && idleHandle === null) {
      idleHandle = scheduleIdle(processQueueSlice);
    }
  }

  function scheduleRootScan(node) {
    if (!settings.enabled || !node) return;
    pendingRoots.add(node);
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flushPendingRoots, DEBOUNCE_DELAY_MS);
  }

  // --- MutationObserver ---

  function handleMutations(mutationsList) {
    if (!settings.enabled) return;

    for (const mutation of mutationsList) {
      if (mutation.type === 'childList') {
        for (const added of mutation.addedNodes) {
          if (added.nodeType === Node.ELEMENT_NODE) {
            if (!isInsideExcludedSubtree(added)) {
              pendingRoots.add(added);
            }
          } else if (added.nodeType === Node.TEXT_NODE) {
            if (!isInsideExcludedSubtree(added)) {
              pendingRoots.add(added);
            }
          }
        }
      } else if (mutation.type === 'characterData') {
        const target = mutation.target;
        if (target && !isInsideExcludedSubtree(target)) {
          pendingRoots.add(target);
        }
      }
    }

    if (pendingRoots.size > 0) {
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(flushPendingRoots, DEBOUNCE_DELAY_MS);
    }
  }

  function pauseObserver() {
    if (observer && observerActive) {
      observer.disconnect();
      observerActive = false;
    }
  }

  function resumeObserver() {
    if (!settings.enabled || !document.body) return;
    if (!observer) {
      observer = new MutationObserver(handleMutations);
    }
    if (!observerActive) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      observerActive = true;
    }
  }

  function stopProcessing() {
    pauseObserver();
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (idleHandle !== null) {
      cancelIdle(idleHandle);
      idleHandle = null;
    }
    pendingRoots.clear();
    textNodeQueue.length = 0;
  }

  // --- Click-to-Copy LaTeX (works on both extension-rendered & native KaTeX) ---

  /**
   * Extracts raw LaTeX source from an extension-rendered or native KaTeX element.
   * @param {Element} mathEl
   * @returns {string | null}
   */
  function extractTexSource(mathEl) {
    if (mathEl.dataset && mathEl.dataset.latexSource) {
      return mathEl.dataset.latexSource;
    }
    const annotation = mathEl.querySelector('annotation[encoding="application/x-tex"]');
    if (annotation && annotation.textContent) {
      return annotation.textContent.trim();
    }
    return null;
  }

  function showToast(message) {
    let toast = document.getElementById('nlm-latex-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'nlm-latex-toast';
      toast.className = 'nlm-latex-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      toast.dataset.nlmLatexSkip = 'true';
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('nlm-latex-toast--visible');

    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('nlm-latex-toast--visible');
    }, 1800);
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return;
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
  }

  function setupClickToCopy() {
    document.addEventListener('click', (event) => {
      if (!settings.enabled || !settings.clickToCopy) return;

      // Do not interfere when user is selecting text
      const selection = window.getSelection();
      if (selection && selection.toString().trim().length > 0) return;

      const target = event.target;
      if (!(target instanceof Element)) return;

      const mathEl = target.closest('.nlm-latex-rendered, .katex-display, .katex');
      if (!mathEl) return;

      const tex = extractTexSource(mathEl);
      if (!tex) return;

      copyTextToClipboard(tex)
        .then(() => {
          mathEl.classList.add('nlm-latex-copied');
          setTimeout(() => mathEl.classList.remove('nlm-latex-copied'), 600);
          showToast('LaTeX kopiert ✓');
        })
        .catch((err) => debugLog('Clipboard copy failed:', err));
    });
  }

  // --- Bootstrap & Storage Sync ---

  function startExtension() {
    applyStyleSettings();
    if (!settings.enabled || !document.body) return;

    resumeObserver();
    scheduleRootScan(document.body);
    debugLog('Started with settings:', settings);
  }

  function init() {
    setupClickToCopy();

    const onSettingsLoaded = (stored) => {
      settings = { ...DEFAULT_SETTINGS, ...(stored || {}) };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startExtension, { once: true });
      } else {
        startExtension();
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
      chrome.storage.sync.get(Object.keys(DEFAULT_SETTINGS), onSettingsLoaded);

      chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace !== 'sync') return;
        let shouldRescan = false;

        for (const [key, change] of Object.entries(changes)) {
          if (key in DEFAULT_SETTINGS) {
            settings[key] = change.newValue;
            if (key === 'enabled' || key === 'enableSingleDollar' || key === 'enableMhchem') {
              shouldRescan = true;
            }
          }
        }

        applyStyleSettings();

        if (!settings.enabled) {
          stopProcessing();
        } else if (shouldRescan) {
          resumeObserver();
          scheduleRootScan(document.body);
        }
      });
    } else {
      onSettingsLoaded(DEFAULT_SETTINGS);
    }
  }

  init();
})();
