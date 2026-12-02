import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMotion, WORKING_VARIANTS, FLOURISH_VARIANTS, ENTRANCE_VARIANTS, IDLE_VARIANTS } from '../desktop/renderer/motion.mjs';

function seededRandom() {
  let seed = 37;
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

function fixture(random = seededRandom()) {
  const timers = new Map();
  let time = 0, id = 0, onPreference, onWelcome;
  const motion = createMotion({ random, now: () => time, schedule: (fn, delay) => {
    timers.set(++id, { fn, at: time + delay });
    return id;
  }, cancel: id => timers.delete(id) });
  const preference = { matches: false, addEventListener: (event, fn) => { onPreference = fn; } };
  const node = () => ({ dataset: {}, children: [], attributes: new Map(), style: new Map(),
    append(child) { this.children.push(child); },
    remove() { this.removed = true; },
    setAttribute(name, value) { this.attributes.set(name, value); },
    removeAttribute(name) { if (name === 'data-motion-fading') delete this.dataset.motionFading; },
  });
  const mark = node(), rat = node();
  const document = { body: node(), createElement() {
    const element = node();
    element.style.setProperty = element.style.set.bind(element.style);
    return element;
  }, defaultView: { matchMedia: () => preference, MutationObserver: class {
    constructor(fn) { onWelcome = fn; }
    observe() {}
  } } };
  const status = { ownerDocument: document, querySelector: selector => selector === '.working-mark' ? mark : null };
  const welcome = { ownerDocument: document, hidden: false, querySelector: selector => selector === '.hero-rat' ? rat : null };
  function tick(ms) {
    const end = time + ms;
    while (true) {
      const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, { fn, at }] = next;
      timers.delete(id);
      time = at;
      fn();
    }
    time = end;
  }
  return { motion, mark, status, welcome, rat, document, timers, tick,
    reduce(value) { preference.matches = value; onPreference?.(); },
    show(value) { welcome.hidden = !value; onWelcome?.(); },
  };
}

function checkPool(pool, draw) {
  let previous;
  const seen = new Set();
  for (let i = 0; i < 150; i++) {
    const variant = draw(i);
    assert.notEqual(variant, previous);
    seen.add(variant);
    previous = variant;
  }
  assert.deepEqual(seen, new Set(pool));
}

test('new turns use the full working pool without consecutive repeats', () => {
  const { motion, status, mark } = fixture();
  checkPool(WORKING_VARIANTS, i => {
    motion.setWorking(status, i);
    const variant = mark.dataset.variant;
    motion.setWorking(status, i);
    assert.equal(mark.dataset.variant, variant);
    return variant;
  });
  assert.equal(mark.attributes.get('aria-hidden'), 'true');
});

test('the 40-second swap fades through, repeats on schedule, and stops with the turn', () => {
  const { motion, status, mark, timers, tick } = fixture();
  motion.setWorking(status, 'turn');
  const first = mark.dataset.variant;
  tick(39_899);
  assert.equal(mark.dataset.motionFading, undefined);
  tick(1);
  assert.equal(mark.dataset.motionFading, '');
  tick(99);
  assert.equal(mark.dataset.variant, first);
  tick(1);
  const second = mark.dataset.variant;
  assert.notEqual(second, first);
  assert.equal(mark.dataset.motionFading, undefined);
  tick(39_999);
  assert.equal(mark.dataset.variant, second);
  tick(1);
  assert.notEqual(mark.dataset.variant, second);
  tick(39_900);
  motion.setWorking(status, null);
  assert.equal(timers.size, 0);
  assert.equal(mark.dataset.motionFading, undefined);
});

test('reduced motion cancels swaps, including during a fade, and skips flourishes', () => {
  const { motion, status, mark, document, timers, reduce, tick } = fixture(() => .55);
  motion.setWorking(status, 'turn');
  assert.equal(mark.dataset.variant, 'pi');
  tick(39_900);
  reduce(true);
  assert.equal(timers.size, 0);
  assert.equal(mark.dataset.motionFading, undefined);
  tick(60_000);
  assert.equal(mark.dataset.variant, 'pi');
  motion.celebrate(document);
  assert.equal(document.body.children.length, 0);
  reduce(false);
  tick(40_000);
  assert.notEqual(mark.dataset.variant, 'pi');
});

test('flourishes use each nonrepeating design and remove their nodes within a second', () => {
  const { motion, document, tick } = fixture();
  const pieceCounts = { confetti: 12, crumbs: 9, slices: 6 };
  checkPool(FLOURISH_VARIANTS, () => {
    motion.celebrate(document);
    const burst = document.body.children.at(-1);
    const variant = burst.dataset.flourish;
    assert.equal(burst.children.length, pieceCounts[variant]);
    assert.equal(burst.attributes.get('aria-hidden'), 'true');
    if (variant === 'confetti') assert.deepEqual([...new Set(burst.children.map(piece => piece.style.get('--color')))],
      ['var(--accent)', 'var(--crust)', 'var(--rat)', 'var(--route)', 'var(--lane-1)']);
    tick(1_000);
    assert.equal(burst.removed, true);
    return variant;
  });
});

test('only a newly composed live ask enters, and does so only once', () => {
  const { motion } = fixture();
  const ask = { kind: 'user', optimistic: true };
  assert.equal(motion.entranceClass({ kind: 'user' }, true), '');
  assert.equal(motion.entranceClass({ kind: 'assistant' }, true), '');
  assert.equal(motion.entranceClass(ask, false), '');
  assert.match(motion.entranceClass(ask, true), /^ motion-ask-(rise|stamp|turn)$/);
  assert.equal(motion.entranceClass(ask, true), '');
  const seen = new Set(Array.from({ length: 150 }, () => motion.entranceClass({ ...ask }, true).slice(' motion-ask-'.length)));
  assert.deepEqual(seen, new Set(ENTRANCE_VARIANTS));
});

test('welcome idle changes when the screen is shown, not when it stays visible', () => {
  const { motion, welcome, rat, show } = fixture();
  motion.watchWelcome(welcome);
  checkPool(IDLE_VARIANTS, i => {
    if (i) { show(false); show(true); }
    const current = rat.dataset.idle;
    show(true);
    assert.equal(rat.dataset.idle, current);
    return current;
  });
});

test('the stylesheet has a selector for every motion variant', () => {
  const css = readFileSync(new URL('../desktop/renderer/styles/motion.css', import.meta.url), 'utf8');
  for (const name of WORKING_VARIANTS) assert.ok(css.includes(`[data-variant="${name}"]`), name);
  for (const name of FLOURISH_VARIANTS) assert.ok(css.includes(`[data-flourish="${name}"]`), name);
  for (const name of ENTRANCE_VARIANTS) assert.ok(css.includes(`.motion-ask-${name}::before`), name);
  for (const name of IDLE_VARIANTS) assert.ok(css.includes(`[data-idle="${name}"]`), name);
});
