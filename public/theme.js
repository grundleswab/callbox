/* Swab theme switcher: shared across swab.party and call.swab.party. */
'use strict';

(() => {
  const MODE_KEY = 'swab-theme';
  const SCHEMES = [
    { id: 'gameboy-light', mode: 'light', name: 'Game Boy' },
    { id: 'amber-light', mode: 'light', name: 'Amber Light' },
    { id: 'eink-light', mode: 'light', name: 'E-Ink' },
    { id: 'oat-light', mode: 'light', name: 'Oat Latte' },
    { id: 'teal-light', mode: 'light', name: 'Terminal Teal' },
    { id: 'rose-light', mode: 'light', name: 'Terminal Rose' },
    { id: 'ember-light', mode: 'light', name: 'Ember' },
    { id: 'saffron-light', mode: 'light', name: 'Saffron' },
    { id: 'cobalt-light', mode: 'light', name: 'Cobalt' },
    { id: 'amethyst-light', mode: 'light', name: 'Amethyst' },
    { id: 'amber-dark', mode: 'dark', name: 'Amber Glow' },
    { id: 'dracula-dark', mode: 'dark', name: 'Dracula' },
    { id: 'tokyo-night', mode: 'dark', name: 'Tokyo Night' },
    { id: 'latte-mocha', mode: 'dark', name: 'Catppuccin Mocha' },
    { id: 'solarized-dark', mode: 'dark', name: 'Solarized Dark' },
    { id: 'gruvbox-dark', mode: 'dark', name: 'Gruvbox Dark' },
    { id: 'everforest-dark', mode: 'dark', name: 'Everforest Dark' },
    { id: 'nightfox-dark', mode: 'dark', name: 'Nightfox' },
    { id: 'espresso-dark', mode: 'dark', name: 'Espresso' },
    { id: 'xbox-dark', mode: 'dark', name: 'OG Xbox' }
  ];
  const SCHEME_BY_ID = new Map(SCHEMES.map((scheme) => [scheme.id, scheme]));
  const DEFAULTS = { light: 'gameboy-light', dark: 'amber-dark' };
  const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: light)');

  const normalizeMode = (value) => (value === 'light' || value === 'dark' ? value : '');
  const storageKeyFor = (mode) => `swab-theme-${mode}`;

  const cookieValue = (name) => {
    const prefix = `${name}=`;
    for (const part of document.cookie.split(';')) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) return trimmed.slice(prefix.length);
    }
    return '';
  };

  const readCookieMode = () => normalizeMode(cookieValue(MODE_KEY));

  const readStored = (key) => {
    try {
      return localStorage.getItem(key) || '';
    } catch {
      return '';
    }
  };

  const writeCookie = (name, value) => {
    try {
      const host = location.hostname.toLowerCase();
      const domain =
        host === 'swab.party' || host.endsWith('.swab.party') ? '; Domain=.swab.party' : '';
      const secure = location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `${name}=${value}; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax${domain}${secure}`;
    } catch {
      /* ignore cookie failures */
    }
  };

  const writeLocal = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* private mode */
    }
  };

  const validSchemeForMode = (id, mode) => {
    const scheme = SCHEME_BY_ID.get(id);
    return scheme && scheme.mode === mode ? scheme.id : '';
  };

  const readSchemeForMode = (mode) => {
    const fromCookie = validSchemeForMode(cookieValue(storageKeyFor(mode)), mode);
    if (fromCookie) return fromCookie;
    const fromLocal = validSchemeForMode(readStored(storageKeyFor(mode)), mode);
    if (fromLocal) return fromLocal;
    return DEFAULTS[mode];
  };

  const queryTheme = () => {
    const param = new URLSearchParams(location.search).get('theme') || '';
    if (normalizeMode(param)) return { mode: normalizeMode(param), scheme: '' };
    const scheme = SCHEME_BY_ID.get(param);
    if (scheme) return { mode: scheme.mode, scheme: scheme.id };
    return { mode: '', scheme: '' };
  };

  const state = {
    mode: 'dark',
    schemes: { light: DEFAULTS.light, dark: DEFAULTS.dark }
  };

  function resolveInitial() {
    const query = queryTheme();
    const storedMode = normalizeMode(readStored(MODE_KEY));
    const initial = {
      mode: query.mode || readCookieMode() || storedMode || (media.matches ? 'light' : 'dark'),
      schemes: { light: readSchemeForMode('light'), dark: readSchemeForMode('dark') },
      fromQuery: Boolean(query.mode || query.scheme),
      seed: false
    };
    if (query.scheme) {
      const scheme = SCHEME_BY_ID.get(query.scheme);
      if (scheme) initial.schemes[scheme.mode] = scheme.id;
    }
    if (!query.mode && !query.scheme) {
      initial.seed = !cookieValue(MODE_KEY) && !storedMode;
    }
    return initial;
  }

  function persistState() {
    writeLocal(MODE_KEY, state.mode);
    writeCookie(MODE_KEY, state.mode);
    for (const mode of ['light', 'dark']) {
      const id = state.schemes[mode];
      writeLocal(storageKeyFor(mode), id);
      writeCookie(storageKeyFor(mode), id);
    }
  }

  const initial = resolveInitial();
  state.mode = initial.mode;
  state.schemes = initial.schemes;
  root.dataset.theme = state.mode;
  root.dataset.scheme = state.schemes[state.mode];
  if (!initial.fromQuery) persistState();

  function updateButton() {
    const button = document.getElementById('themeToggle');
    if (!button) return;
    const theme = state.mode === 'light' ? 'light' : 'dark';
    const label = document.getElementById('themeLabel');
    const visibleLabel = theme === 'light' ? '[LIGHT]' : '[DARK]';
    if (label) label.textContent = visibleLabel;
    button.title = theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode';
    button.setAttribute('aria-label', `${visibleLabel} — ${button.title}`);
    button.dataset.theme = theme;
  }

  let menuOpen = false;

  function closePresetMenu({ focusButton = false } = {}) {
    const button = document.getElementById('themePresetButton');
    const list = document.getElementById('themePresetList');
    if (!button || !list) return;
    menuOpen = false;
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (focusButton) button.focus();
  }

  function updatePresetMenu() {
    const button = document.getElementById('themePresetButton');
    const label = document.getElementById('themePresetLabel');
    const list = document.getElementById('themePresetList');
    if (!button || !label || !list) return;
    const mode = state.mode;
    const scheme = SCHEME_BY_ID.get(state.schemes[mode]);
    const currentName = scheme ? scheme.name : '';
    label.textContent = currentName;
    button.dataset.mode = mode;
    button.setAttribute('aria-label', `${currentName} — choose ${mode} mode theme`);
    if (list.dataset.mode !== mode || !list.children.length) {
      list.innerHTML = '';
      for (const item of SCHEMES) {
        if (item.mode !== mode) continue;
        const option = document.createElement('li');
        option.className = 'theme-preset-option';
        option.id = `theme-option-${item.id}`;
        option.setAttribute('role', 'option');
        option.setAttribute('data-scheme-id', item.id);
        option.setAttribute('aria-selected', item.id === state.schemes[mode] ? 'true' : 'false');
        option.tabIndex = -1;
        option.textContent = item.name;
        list.appendChild(option);
      }
      list.dataset.mode = mode;
      list.setAttribute('aria-label', mode === 'light' ? 'Light mode presets' : 'Dark mode presets');
    }
    for (const option of list.querySelectorAll('[data-scheme-id]')) {
      const selected = option.dataset.schemeId === state.schemes[mode];
      option.setAttribute('aria-selected', selected ? 'true' : 'false');
      option.classList.toggle('is-selected', selected);
    }
  }

  function openPresetMenu() {
    const button = document.getElementById('themePresetButton');
    const list = document.getElementById('themePresetList');
    if (!button || !list) return;
    menuOpen = true;
    list.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const selected = list.querySelector('[aria-selected="true"]') || list.querySelector('[role="option"]');
    if (selected) selected.focus();
  }

  function movePresetOption(step) {
    const list = document.getElementById('themePresetList');
    if (!list) return;
    const options = [...list.querySelectorAll('[role="option"]')];
    if (!options.length) return;
    const current = options.indexOf(document.activeElement);
    let next = current + step;
    if (next < 0) next = options.length - 1;
    if (next >= options.length) next = 0;
    options[next].focus();
  }

  function applyState() {
    root.dataset.theme = state.mode;
    root.dataset.scheme = state.schemes[state.mode];
    updateButton();
    updatePresetMenu();
  }

  function setMode(mode) {
    if (!state.schemes[mode]) return;
    if (menuOpen) closePresetMenu();
    state.mode = mode;
    applyState();
    persistState();
  }

  function setPreset(id) {
    const scheme = SCHEME_BY_ID.get(id);
    if (!scheme) return;
    state.schemes[scheme.mode] = scheme.id;
    state.mode = scheme.mode;
    applyState();
    persistState();
  }

  function syncFromShared() {
    const query = queryTheme();
    if (query.mode || query.scheme) return;
    let changed = false;
    const sharedMode = readCookieMode() || normalizeMode(readStored(MODE_KEY));
    if (sharedMode && sharedMode !== state.mode) {
      state.mode = sharedMode;
      changed = true;
    }
    for (const mode of ['light', 'dark']) {
      const id = readSchemeForMode(mode);
      if (id && id !== state.schemes[mode]) {
        state.schemes[mode] = id;
        changed = true;
      }
    }
    if (changed) applyState();
  }

  const onReady = () => {
    applyState();
    const modeButton = document.getElementById('themeToggle');
    if (modeButton) {
      modeButton.addEventListener('click', () => {
        setMode(state.mode === 'light' ? 'dark' : 'light');
      });
    }
    const presetButton = document.getElementById('themePresetButton');
    const presetList = document.getElementById('themePresetList');
    if (presetButton && presetList) {
      presetButton.addEventListener('click', (event) => {
        event.stopPropagation();
        if (menuOpen) closePresetMenu();
        else openPresetMenu();
      });
      presetButton.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          openPresetMenu();
        } else if (event.key === 'Escape') {
          closePresetMenu();
        }
      });
      presetList.addEventListener('click', (event) => {
        const option = event.target.closest('[role="option"]');
        if (!option || !option.dataset.schemeId) return;
        setPreset(option.dataset.schemeId);
        closePresetMenu({ focusButton: true });
      });
      presetList.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          movePresetOption(1);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          movePresetOption(-1);
        } else if (event.key === 'Home') {
          event.preventDefault();
          const first = presetList.querySelector('[role="option"]');
          if (first) first.focus();
        } else if (event.key === 'End') {
          event.preventDefault();
          const options = presetList.querySelectorAll('[role="option"]');
          if (options.length) options[options.length - 1].focus();
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          const option = document.activeElement;
          if (option && option.dataset.schemeId) {
            setPreset(option.dataset.schemeId);
            closePresetMenu({ focusButton: true });
          }
        } else if (event.key === 'Escape') {
          event.preventDefault();
          closePresetMenu({ focusButton: true });
        } else if (event.key === 'Tab') {
          closePresetMenu();
        }
      });
      document.addEventListener('click', (event) => {
        if (!menuOpen) return;
        if (!event.target.closest('.theme-menu')) closePresetMenu();
      });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady);
  } else {
    onReady();
  }

  media.addEventListener('change', (event) => {
    if (queryTheme().mode || queryTheme().scheme) return;
    if (!cookieValue(MODE_KEY) && !readStored(MODE_KEY)) {
      setMode(event.matches ? 'light' : 'dark');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncFromShared();
  });
  window.addEventListener('focus', syncFromShared);
  window.addEventListener('pageshow', syncFromShared);
  window.addEventListener('storage', (event) => {
    if (event.key === MODE_KEY || event.key === storageKeyFor('light') || event.key === storageKeyFor('dark')) {
      syncFromShared();
    }
  });
})();
