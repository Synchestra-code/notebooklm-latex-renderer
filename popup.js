'use strict';

const DEFAULT_SETTINGS = {
  enabled: true,
  highlightMode: 'auto',
  customBgColor: '#6366f1',
  enableSingleDollar: true,
  enableMhchem: true,
  clickToCopy: true,
};

document.addEventListener('DOMContentLoaded', () => {
  const els = {
    enabled: document.getElementById('enabled'),
    enableMhchem: document.getElementById('enableMhchem'),
    enableSingleDollar: document.getElementById('enableSingleDollar'),
    clickToCopy: document.getElementById('clickToCopy'),
    highlightMode: document.getElementById('highlightMode'),
    customBgColor: document.getElementById('customBgColor'),
    customColorWrap: document.getElementById('customColorWrap'),
    controls: document.getElementById('controls'),
  };

  function updateVisibility() {
    const isCustom = els.highlightMode.value === 'custom';
    els.customColorWrap.classList.toggle('hidden', !isCustom);
    els.controls.style.opacity = els.enabled.checked ? '1' : '0.5';
  }

  function saveSetting(key, value) {
    chrome.storage.sync.set({ [key]: value });
  }

  chrome.storage.sync.get(Object.keys(DEFAULT_SETTINGS), (stored) => {
    const cfg = { ...DEFAULT_SETTINGS, ...(stored || {}) };
    els.enabled.checked = Boolean(cfg.enabled);
    els.enableMhchem.checked = Boolean(cfg.enableMhchem);
    els.enableSingleDollar.checked = Boolean(cfg.enableSingleDollar);
    els.clickToCopy.checked = Boolean(cfg.clickToCopy);
    els.highlightMode.value = cfg.highlightMode || 'auto';
    els.customBgColor.value = cfg.customBgColor || '#6366f1';
    updateVisibility();
  });

  els.enabled.addEventListener('change', () => {
    saveSetting('enabled', els.enabled.checked);
    updateVisibility();
  });

  els.enableMhchem.addEventListener('change', () => {
    saveSetting('enableMhchem', els.enableMhchem.checked);
  });

  els.enableSingleDollar.addEventListener('change', () => {
    saveSetting('enableSingleDollar', els.enableSingleDollar.checked);
  });

  els.clickToCopy.addEventListener('change', () => {
    saveSetting('clickToCopy', els.clickToCopy.checked);
  });

  els.highlightMode.addEventListener('change', () => {
    saveSetting('highlightMode', els.highlightMode.value);
    updateVisibility();
  });

  els.customBgColor.addEventListener('input', () => {
    saveSetting('customBgColor', els.customBgColor.value);
  });
});
