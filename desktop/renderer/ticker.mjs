// One shared clock for everything on screen that counts: the turn, a running tool, a retry countdown.
// It ticks once a second while something is live and not at all otherwise, so an idle window does no work.
export function createTicker(tick, { setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let timer;
  return {
    /** Start the clock when `live` becomes true and stop it when it becomes false. */
    set(live) {
      if (live && timer === undefined) timer = setTimer(tick, 1000);
      else if (!live && timer !== undefined) { clearTimer(timer); timer = undefined; }
    },
    get running() { return timer !== undefined; },
  };
}

// While the window is hidden or has lost focus, every looping animation is held on one root class.
export function watchWindowPause(win = window) {
  const root = win.document.documentElement;
  const sync = () => root.classList.toggle('is-paused', win.document.hidden || !win.document.hasFocus());
  win.document.addEventListener('visibilitychange', sync);
  win.addEventListener('blur', sync);
  win.addEventListener('focus', sync);
  sync();
}
