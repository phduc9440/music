import assert from 'node:assert/strict';
import test from 'node:test';
import { activeTimeExcludingPauses } from '../../src/components/player/engine/studioPauseTiming.ts';

test('active timestamps exclude completed pauses and drop notes recorded during a pause', () => {
  const pauses = [
    { startMs: 100, endMs: 250 },
    { startMs: 400, endMs: 500 },
  ];

  assert.equal(activeTimeExcludingPauses(80, pauses), 80);
  assert.equal(activeTimeExcludingPauses(160, pauses), null);
  assert.equal(activeTimeExcludingPauses(160, pauses, true), 100);
  assert.equal(activeTimeExcludingPauses(300, pauses), 150);
  assert.equal(activeTimeExcludingPauses(550, pauses), 300);
});

test('open pauses suppress notes while coverage is clamped at the pause boundary', () => {
  const pauses = [{ startMs: 120, endMs: null }];

  assert.equal(activeTimeExcludingPauses(160, pauses), null);
  assert.equal(activeTimeExcludingPauses(160, pauses, true), 120);
});
