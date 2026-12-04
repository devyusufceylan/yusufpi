import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMotion, ENTRANCE_VARIANTS } from '../desktop/renderer/motion.mjs';

function seededRandom() {
  let seed = 37;
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

test('only a newly composed live ask enters, and it uses every entrance once', () => {
  const motion = createMotion({ random: seededRandom(), reducedMotion: () => false });
  const ask = { kind: 'user', optimistic: true };
  assert.equal(motion.entranceClass({ kind: 'user' }, true), '');
  assert.equal(motion.entranceClass({ kind: 'assistant' }, true), '');
  assert.equal(motion.entranceClass(ask, false), '');
  assert.match(motion.entranceClass(ask, true), /^ motion-ask-(rise|stamp|turn)$/);
  assert.equal(motion.entranceClass(ask, true), '');
  const seen = new Set(Array.from({ length: 150 }, () => motion.entranceClass({ ...ask }, true).slice(' motion-ask-'.length)));
  assert.deepEqual(seen, new Set(ENTRANCE_VARIANTS));
});

test('reduced motion skips the entrance and still consumes the ask', () => {
  const motion = createMotion({ random: seededRandom(), reducedMotion: () => true });
  const ask = { kind: 'user', optimistic: true };
  assert.equal(motion.entranceClass(ask, true), '');
  assert.equal(motion.entranceClass(ask, true), '');
});

test('the stylesheet keeps the entrance selectors and no decorative effects', () => {
  const css = readFileSync(new URL('../desktop/renderer/styles/motion.css', import.meta.url), 'utf8');
  for (const name of ENTRANCE_VARIANTS) assert.ok(css.includes(`.motion-ask-${name}::before`), name);
  for (const gone of ['confetti', '[data-variant', '[data-flourish', '.hero-rat', 'rat-small.svg', 'pie-rat.svg', '.context-pie']) {
    assert.ok(!css.includes(gone), `${gone} must not return to the renderer`);
  }
});
