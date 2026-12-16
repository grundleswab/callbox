/* 404 logo glitch: burst to X-eyed logo, hold, then burst back */
'use strict';

(() => {
  const logo = document.querySelector('.logo');
  if (!logo) return;

  const FIRST_GLITCH_MS = 1600;
  const CYCLE_MS = 8000;
  const BURST_MS = 380;
  const HOLD_MS = 1500;

  let nextGlitchAt = performance.now() + FIRST_GLITCH_MS;
  let burstInTimer = null;
  let burstOutTimer = null;
  let endTimer = null;

  function startGlitch() {
    window.clearTimeout(burstInTimer);
    window.clearTimeout(burstOutTimer);
    window.clearTimeout(endTimer);

    logo.classList.add('is-glitching', 'is-bursting');
    burstInTimer = window.setTimeout(() => {
      logo.classList.remove('is-bursting');
    }, BURST_MS);
    burstOutTimer = window.setTimeout(() => {
      logo.classList.add('is-bursting');
    }, BURST_MS + HOLD_MS);
    endTimer = window.setTimeout(() => {
      logo.classList.remove('is-bursting', 'is-glitching');
    }, BURST_MS + HOLD_MS + BURST_MS);
  }

  function tick() {
    const now = performance.now();
    if (now >= nextGlitchAt) {
      startGlitch();
      nextGlitchAt += CYCLE_MS;
      while (nextGlitchAt <= now) nextGlitchAt += CYCLE_MS;
    }
    const delay = Math.max(16, Math.ceil(nextGlitchAt - performance.now()));
    window.setTimeout(tick, delay);
  }

  tick();
})();
