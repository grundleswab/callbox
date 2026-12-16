/* Swab theme switcher: shared across swab.party and call.swab.party. */
'use strict';

(() => {
  const STORAGE_KEY = 'swab-theme';
  const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: light)');

  const normalize = (value) => (value === 'light' || value === 'dark' ? value : '');
  const queryTheme = () => normalize(new URLSearchParams(location.search).get('theme'));

  const cookieTheme = () => {
    const match = document.cookie.match(/(?:^|;\s*)swab-theme=(light|dark)(?:;|$)/);
    return match ? match[1] : '';
  };

  const stored = () => {
    try {
      return normalize(localStorage.getItem(STORAGE_KEY));
    } catch {
      return '';
    }
  };

  const writeCookie = (theme) => {
    try {
      const host = location.hostname.toLowerCase();
      const domain =
        host === 'swab.party' || host.endsWith('.swab.party') ? '; Domain=.swab.party' : '';
      const secure = location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `swab-theme=${theme}; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax${domain}${secure}`;
    } catch {
      /* ignore cookie failures */
    }
  };

  const writeLocal = (theme) => {
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      /* private mode */
    }
  };

  const writeShared = (theme) => {
    writeLocal(theme);
    writeCookie(theme);
  };

  const resolveTheme = () => {
    const param = queryTheme();
    if (param) return { theme: param, fromQuery: true };
    const cookie = cookieTheme();
    if (cookie) return { theme: cookie, fromQuery: false };
    const local = stored();
    if (local) return { theme: local, fromQuery: false, seed: true };
    return { theme: media.matches ? 'light' : 'dark', fromQuery: false, seed: true };
  };

  const initial = resolveTheme();
  root.dataset.theme = initial.theme;
  if (!initial.fromQuery) {
    writeLocal(initial.theme);
    if (initial.seed || !cookieTheme()) writeCookie(initial.theme);
  }

  function updateButton() {
    const button = document.getElementById('themeToggle');
    if (!button) return;
    const theme = root.dataset.theme === 'light' ? 'light' : 'dark';
    const label = document.getElementById('themeLabel');
    const visibleLabel = theme === 'light' ? '[LIGHT]' : '[DARK]';
    if (label) label.textContent = visibleLabel;
    button.title = theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode';
    button.setAttribute('aria-label', `${visibleLabel} — ${button.title}`);
    button.dataset.theme = theme;
  }

  function applyTheme(theme) {
    root.dataset.theme = theme === 'light' ? 'light' : 'dark';
    updateButton();
  }

  function setTheme(theme, persist) {
    applyTheme(theme);
    if (persist) writeShared(root.dataset.theme);
  }

  function syncFromShared() {
    if (queryTheme()) return;
    const theme = cookieTheme() || stored();
    if (theme && root.dataset.theme !== theme) applyTheme(theme);
  }

  const onReady = () => {
    updateButton();
    const button = document.getElementById('themeToggle');
    if (button) {
      button.addEventListener('click', () => {
        setTheme(root.dataset.theme === 'light' ? 'dark' : 'light', true);
      });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady);
  } else {
    onReady();
  }

  media.addEventListener('change', (event) => {
    if (!queryTheme() && !cookieTheme() && !stored()) {
      setTheme(event.matches ? 'light' : 'dark', false);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncFromShared();
  });
  window.addEventListener('focus', syncFromShared);
  window.addEventListener('pageshow', syncFromShared);
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY || queryTheme()) return;
    const theme = normalize(event.newValue);
    if (theme) applyTheme(theme);
  });
})();
