import test from 'node:test';
import assert from 'node:assert/strict';
import { firstLine, isNearSlice, pickCurrent, sliceEntries, initSlices } from '../desktop/renderer/slices.mjs';

test('initSlices is safe when elements are missing', () => {
  const controls = initSlices({});
  controls.refresh();
  controls.destroy();
});

test('firstLine finds and normalizes the first non-empty line', () => {
  assert.equal(firstLine('  \n\t \n  hello   world\tagain  \nignored'), 'hello world again');
  assert.equal(firstLine('12345', 5), '12345');
  assert.equal(firstLine('123456', 5), '1234…');
  assert.equal(firstLine(null), '');
  assert.equal(firstLine(42), '');
});

test('isNearSlice keeps numbers at both ends and around the ask in view', () => {
  const near = current => Array.from({ length: 20 }, (_, index) => isNearSlice(index, current, 20)).flatMap((on, index) => on ? [index] : []);
  assert.deepEqual(near(10), [0, 7, 8, 9, 10, 11, 12, 13, 19]);
  assert.deepEqual(near(0), [0, 1, 2, 3, 19]);
  assert.deepEqual(near(19), [0, 16, 17, 18, 19]);
  assert.deepEqual(near(-1), [0, 1, 2, 19]);
});

test('pickCurrent selects the last top at or before the threshold', () => {
  assert.equal(pickCurrent([], 10), -1);
  assert.equal(pickCurrent([20, 30], 10), 0);
  assert.equal(pickCurrent([-20, 10, 30], 10), 1);
  assert.equal(pickCurrent([-20, 0, 10], 10), 2);
});

test('sliceEntries numbers plain and goal asks, skipping other user messages', () => {
  const bubble = { textContent: '  First   ask\nmore' };
  const goal = { querySelector: selector => selector === '.goal-words' ? { textContent: '  Goal  words\nmore' } : null };
  const plain = { querySelector: selector => selector === '.user-bubble' ? bubble : null };
  const skipped = { querySelector: () => null };
  const goalNode = { querySelector: selector => selector === '.goal-card' ? goal : selector === '.user-bubble' ? bubble : null };
  const root = { querySelectorAll: selector => {
    assert.equal(selector, '.message');
    return [plain, skipped, goalNode];
  } };
  assert.deepEqual(sliceEntries(root), [
    { number: 1, text: 'First ask', node: plain },
    { number: 2, text: 'Goal words', node: goalNode },
  ]);
});
