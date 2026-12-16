/* 404 logo glitch: briefly flip to X-eyed logo */
'use strict';

(() => {
  const logo = document.querySelector('.logo');
  if (!logo) return;

  const FIRST_GLITCH_MS = 1600;
  const CYCLE_MS = 8000;
  const GLITCH_DURATION_MS = 520;

  let nextGlitchAt = performance.now() + FIRST_GLITCH_MS;
  let glitchTimer = null;

  function tick() {
    const now = performance.now();
    if (now >= nextGlitchAt) {
      logo.classList.add('is-glitching');
      window.clearTimeout(glitchTimer);
      glitchTimer = window.setTimeout(() => {
        logo.classList.remove('is-glitching');
      }, GLITCH_DURATION_MS);
      nextGlitchAt += CYCLE_MS;
      while (nextGlitchAt <= now) nextGlitchAt += CYCLE_MS;
    }
    const delay = Math.max(16, Math.ceil(nextGlitchAt - performance.now()));
    window.setTimeout(tick, delay);
  }

  tick();
})();
