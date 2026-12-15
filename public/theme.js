/* Swab theme switcher: system preference by default, persisted manual override. */
'use strict';

(() => {
  const STORAGE_KEY = 'swab-theme';
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: light)');

  const stored = () => {
    try {
      const value = localStorage.getItem(STORAGE_KEY);
      return value === 'light' || value === 'dark' ? value : '';
    } catch {
      return '';
    }
  };

  const resolve = () => {
    const param = new URLSearchParams(location.search).get('theme');
    if (param === 'light' || param === 'dark') return param;
    return stored() || (media.matches ? 'light' : 'dark');
  };
  root.dataset.theme = resolve();

  function updateButton() {
    const button = document.getElementById('themeToggle');
    if (!button) return;
    const theme = root.dataset.theme === 'light' ? 'light' : 'dark';
    const label = document.getElementById('themeLabel');
    if (label) label.textContent = theme === 'light' ? '[LIGHT]' : '[DARK]';
    button.title = theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode';
    button.setAttribute('aria-label', button.title);
    button.dataset.theme = theme;
  }

  function setTheme(theme, persist) {
    root.dataset.theme = theme === 'light' ? 'light' : 'dark';
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, root.dataset.theme);
      } catch {
        /* private mode */
      }
    }
    updateButton();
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
    if (!stored()) setTheme(event.matches ? 'light' : 'dark', false);
  });
})();
