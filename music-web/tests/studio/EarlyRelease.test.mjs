import assert from 'node:assert/strict';
import test from 'node:test';

import { isEarlyRelease } from '../../src/components/player/engine/earlyRelease.ts';

test('warns only when a playable note is released well before half its expected duration', () => {
  assert.equal(isEarlyRelease(300, 1000), true);
  assert.equal(isEarlyRelease(420, 1000), false);
  assert.equal(isEarlyRelease(800, 1000), false);
});

test('does not warn for short notes, invalid durations, or a release beyond the expected duration', () => {
  assert.equal(isEarlyRelease(0, 199), false);
  assert.equal(isEarlyRelease(-1, 1000), false);
  assert.equal(isEarlyRelease(Number.NaN, 1000), false);
  assert.equal(isEarlyRelease(1100, 1000), false);
});
