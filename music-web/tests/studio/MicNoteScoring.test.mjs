import assert from 'node:assert/strict';
import test from 'node:test';

import { filterMicNotesForScore } from '../../src/components/player/engine/micNoteScoring.ts';

const expected = (midi, expectedMs = 1000, durationMs = 300) => ({
  noteId: `note-${midi}-${expectedMs}`,
  measure: 1,
  hand: 'RIGHT',
  midi,
  expectedMs,
  durationMs,
});

test('keeps expected chord tones and filters unrelated pitches and weaker piano harmonics', () => {
  const notes = [
    { midi: 60, playedMs: 1005, amplitude: 0.8 },
    { midi: 64, playedMs: 1008, amplitude: 0.7 },
    { midi: 72, playedMs: 1010, amplitude: 0.45 },
    { midi: 79, playedMs: 1012, amplitude: 0.25 },
    { midi: 55, playedMs: 1015, amplitude: 0.3 },
  ];

  assert.deepEqual(
    filterMicNotesForScore(notes, [expected(60), expected(64)]).map((note) => note.midi),
    [60, 64],
  );
});

test('keeps a nearby wrong key so it can still be scored as wrong pitch', () => {
  const notes = [
    { midi: 65, playedMs: 1010, amplitude: 0.7 },
    { midi: 79, playedMs: 1015, amplitude: 0.8 },
  ];

  assert.deepEqual(
    filterMicNotesForScore(notes, [expected(64)]).map((note) => note.midi),
    [65],
  );
});

test('does not suppress a possible octave mistake when activation is unavailable', () => {
  const notes = [{ midi: 72, playedMs: 1010 }];

  assert.deepEqual(filterMicNotesForScore(notes, [expected(60)]), notes);
});

test('preserves expected octave notes even when they coincide with a fundamental harmonic', () => {
  const notes = [
    { midi: 60, playedMs: 1000, amplitude: 0.8 },
    { midi: 72, playedMs: 1005, amplitude: 0.4 },
  ];

  assert.deepEqual(
    filterMicNotesForScore(notes, [expected(60), expected(72)]).map((note) => note.midi),
    [60, 72],
  );
});

test('matches expected notes across repeated-loop boundaries', () => {
  const notes = [{ midi: 60, playedMs: 1205, amplitude: 0.7 }];

  assert.deepEqual(filterMicNotesForScore(notes, [expected(60, 200)], 1000), notes);
});
