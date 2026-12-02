export const WORKING_VARIANTS = Object.freeze(['crumbs', 'eaten', 'pin', 'pi', 'tail', 'steam']);
export const FLOURISH_VARIANTS = Object.freeze(['confetti', 'crumbs', 'slices']);
export const ENTRANCE_VARIANTS = Object.freeze(['rise', 'stamp', 'turn']);
export const IDLE_VARIANTS = Object.freeze(['float', 'nibble', 'hop']);

const ROTATE_AFTER = 40_000;
const FADE_HALF = 100; // Half of --dur, with the mark change at zero opacity.
const CONFETTI_COLORS = ['--accent', '--crust', '--rat', '--route', '--lane-1'];

export function createMotion({ random = Math.random, now = Date.now, schedule = setTimeout, cancel = clearTimeout } = {}) {
  let lastWork, lastFlourish, lastIdle, turnKey = null, mark, motionPreference, timer, welcome;
  let nextSwap;

  function pick(pool, previous) {
    const index = pool.indexOf(previous);
    const draw = Math.floor(random() * (pool.length - Number(index >= 0)));
    return pool[index >= 0 && draw >= index ? draw + 1 : draw];
  }

  function clearSwap() {
    cancel(timer);
    timer = undefined;
    mark?.removeAttribute('data-motion-fading');
  }

  function showWorkVariant() {
    lastWork = pick(WORKING_VARIANTS, lastWork);
    mark.dataset.variant = lastWork;
  }

  function queueSwap() {
    if (turnKey === null || motionPreference?.matches) return;
    timer = schedule(() => {
      mark.dataset.motionFading = '';
      timer = schedule(() => {
        showWorkVariant();
        mark.removeAttribute('data-motion-fading');
        nextSwap = now() + ROTATE_AFTER;
        queueSwap();
      }, FADE_HALF);
    }, Math.max(0, nextSwap - now() - FADE_HALF));
  }

  function preferenceChanged() {
    clearSwap();
    nextSwap = now() + ROTATE_AFTER;
    queueSwap();
  }

  function setWorking(status, key) {
    if (!mark) {
      mark = status.querySelector('.working-mark');
      mark.setAttribute('aria-hidden', 'true');
      motionPreference = status.ownerDocument.defaultView.matchMedia('(prefers-reduced-motion: reduce)');
      motionPreference.addEventListener('change', preferenceChanged);
    }
    if (key === turnKey) return;
    clearSwap();
    turnKey = key;
    if (key === null) return;
    showWorkVariant();
    nextSwap = now() + ROTATE_AFTER;
    queueSwap();
  }

  const enteredAsks = new WeakSet();
  function entranceClass(message, live) {
    if (!live || message.kind !== 'user' || !message.optimistic || enteredAsks.has(message)) return '';
    enteredAsks.add(message);
    return motionPreference?.matches ? '' : ` motion-ask-${pick(ENTRANCE_VARIANTS)}`;
  }

  function watchWelcome(screen) {
    if (welcome === screen) return;
    welcome = screen;
    const rat = screen.querySelector('.hero-rat');
    let visible = false;
    const sync = () => {
      if (!screen.hidden && !visible) {
        lastIdle = pick(IDLE_VARIANTS, lastIdle);
        rat.dataset.idle = lastIdle;
      }
      visible = !screen.hidden;
    };
    const observer = new screen.ownerDocument.defaultView.MutationObserver(sync);
    observer.observe(screen, { attributes: true, attributeFilter: ['hidden'] });
    sync();
  }

  function celebrate(document) {
    if (document.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const variant = lastFlourish = pick(FLOURISH_VARIANTS, lastFlourish);
    const burst = document.createElement('div');
    burst.className = 'confetti';
    burst.dataset.flourish = variant;
    burst.setAttribute('aria-hidden', 'true');
    const count = variant === 'slices' ? 6 : variant === 'crumbs' ? 9 : 12;
    for (let i = 0; i < count; i++) {
      const piece = document.createElement('i');
      const style = piece.style;
      if (variant === 'slices') {
        const angle = i * Math.PI / 3 - Math.PI / 2;
        style.setProperty('--x', `${Math.round(Math.cos(angle) * 76)}px`);
        style.setProperty('--y', `${Math.round(Math.sin(angle) * 76)}px`);
        style.setProperty('--spin', `${i * 60}deg`);
      } else if (variant === 'crumbs') {
        style.setProperty('--x', `${(i - 4) * 9}px`);
        style.setProperty('--y', `${26 + (i % 3) * 9}px`);
        style.setProperty('--spin', `${i % 2 ? 80 : 10}deg`);
      } else {
        style.setProperty('--color', `var(${CONFETTI_COLORS[i % CONFETTI_COLORS.length]})`);
        style.setProperty('--x', `${(i - 5.5) * 14}px`);
        style.setProperty('--y', `${50 + (i % 4) * 15}px`);
        style.setProperty('--spin', `${(i % 2 ? 1 : -1) * (120 + i * 20)}deg`);
      }
      burst.append(piece);
    }
    document.body.append(burst);
    schedule(() => burst.remove(), 1000);
  }

  return { setWorking, entranceClass, watchWelcome, celebrate };
}

export const motion = createMotion();
