import assert from 'node:assert/strict';
import test from 'node:test';
import { closingStatus } from '../desktop/renderer/closing-status.mjs';

test('closing status lines are recognised by what they tell the user', () => {
  assert.equal(closingStatus('All done, you can close this session.'), 'done');
  assert.equal(closingStatus("You can close this session now, I'm done."), 'done');
  assert.equal(closingStatus("Please wait: I am waiting for the build. Don't close this session."), 'wait');
  assert.equal(closingStatus('Please dont close the session yet because the tests are running.'), 'wait');
  assert.equal(closingStatus('Your turn: enter the password.'), 'turn');
});

test('ordinary bold sentences are not a closing status', () => {
  for (const text of ['Important: read this first.', 'You can close the settings dialog.', 'Your turn will come', "Don't close the lid", 'Done', 'The turn is yours to plan', '', 'All done\nand more', 'x'.repeat(401)])
    assert.equal(closingStatus(text), null, text.slice(0, 40));
});
