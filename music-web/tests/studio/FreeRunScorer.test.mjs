import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_TOLERANCE_WINDOW_MS,
  FreeRunScorer,
  hasReachedFreeRunEnd,
} from '../../src/components/player/engine/FreeRunScorer.ts';

const expected = (noteId, midi, expectedMs, measure = 1, hand = 'RIGHT') => ({
  noteId,
  midi,
  expectedMs,
  measure,
  hand,
});

const NARROW = { perfectWindowMs: 40, toleranceWindowMs: 100 };

test('auto-finishes one-pass ranges at the end tolerance, but keeps explicit loops running', () => {
  const durationMs = 5000;

  assert.equal(hasReachedFreeRunEnd(durationMs + DEFAULT_TOLERANCE_WINDOW_MS - 1, durationMs, false), false);
  assert.equal(hasReachedFreeRunEnd(durationMs + DEFAULT_TOLERANCE_WINDOW_MS, durationMs, false), true);
  assert.equal(hasReachedFreeRunEnd(durationMs + DEFAULT_TOLERANCE_WINDOW_MS, durationMs, true), false);
});

test('classifies perfect, early, and late hits at configurable boundaries', () => {
  const scorer = new FreeRunScorer(NARROW);
  scorer.scheduleExpectedNotes([expected('n1', 60, 1000), expected('n2', 62, 2000), expected('n3', 64, 3000)]);

  const events = [
    ...scorer.play({ midi: 60, playedMs: 1040 }),
    ...scorer.play({ midi: 62, playedMs: 1940 }),
    ...scorer.play({ midi: 64, playedMs: 3060 }),
  ];

  assert.deepEqual(
    events.map(({ seq, result, deltaMs }) => [seq, result, deltaMs]),
    [
      [0, 'PERFECT', 40],
      [1, 'EARLY', -60],
      [2, 'LATE', 60],
    ],
  );
});

test('accepts hits through the tolerance boundary and marks later hits missed', () => {
  const scorer = new FreeRunScorer(NARROW);
  scorer.scheduleExpectedNotes([expected('n1', 60, 1000), expected('n2', 62, 2000)]);

  const atBoundary = scorer.play({ midi: 60, playedMs: 1100 });
  const afterBoundary = scorer.play({ midi: 62, playedMs: 2101 });

  assert.deepEqual(
    atBoundary.map(({ result, deltaMs }) => [result, deltaMs]),
    [['LATE', 100]],
  );
  assert.deepEqual(
    afterBoundary.map(({ result, noteId }) => [result, noteId]),
    [
      ['MISSED', 'n2'],
      ['WRONG_PITCH', null],
    ],
  );
});

test('matches chord tones independently, including simultaneous equal-pitch notes', () => {
  const scorer = new FreeRunScorer();
  scorer.scheduleExpectedNotes([
    expected('right-c', 60, 500, 1, 'RIGHT'),
    expected('left-c', 60, 500, 1, 'LEFT'),
    expected('right-e', 64, 500, 1, 'RIGHT'),
  ]);

  const events = [
    ...scorer.play({ midi: 60, playedMs: 500, hand: 'LEFT' }),
    ...scorer.play({ midi: 60, playedMs: 500, hand: 'RIGHT' }),
    ...scorer.play({ midi: 64, playedMs: 500 }),
  ];

  assert.deepEqual(
    events.map(({ noteId, result }) => [noteId, result]),
    [
      ['left-c', 'PERFECT'],
      ['right-c', 'PERFECT'],
      ['right-e', 'PERFECT'],
    ],
  );
});

test('records an extra wrong pitch without consuming the expected note, then marks it missed', () => {
  const scorer = new FreeRunScorer(NARROW);
  scorer.scheduleExpectedNotes([expected('n1', 60, 1000)]);

  const wrongPitch = scorer.play({ midi: 61, playedMs: 1010 })[0];
  const missed = scorer.advanceTo(1101)[0];

  assert.deepEqual(
    [wrongPitch.result, wrongPitch.noteId, wrongPitch.expectedMidi, wrongPitch.expectedMs],
    ['WRONG_PITCH', 'n1', null, null],
  );
  assert.deepEqual([missed.seq, missed.result, missed.noteId, missed.playedMidi], [1, 'MISSED', 'n1', null]);
});

test('finish marks only expected notes through the covered playback time as missed', () => {
  const scorer = new FreeRunScorer();
  scorer.scheduleExpectedNotes([expected('n1', 60, 1000), expected('n2', 62, 2000)]);

  const events = scorer.finish(1500);

  assert.deepEqual(
    events.map(({ noteId, result }) => [noteId, result]),
    [['n1', 'MISSED']],
  );
  assert.throws(() => scorer.play({ midi: 62, playedMs: 2000 }), /already finished/);
});

test('supports repeated note ids as distinct loop occurrences', () => {
  const scorer = new FreeRunScorer();
  scorer.scheduleExpectedNotes([expected('n1', 60, 1000), expected('n1', 60, 3000)]);

  const events = [...scorer.play({ midi: 60, playedMs: 1000 }), ...scorer.play({ midi: 60, playedMs: 3000 })];

  assert.deepEqual(
    events.map(({ seq, noteId }) => [seq, noteId]),
    [
      [0, 'n1'],
      [1, 'n1'],
    ],
  );
});

test('rejects invalid scoring windows and non-monotonic input time', () => {
  assert.throws(() => new FreeRunScorer({ perfectWindowMs: 101, toleranceWindowMs: 100 }), RangeError);

  const scorer = new FreeRunScorer();
  scorer.advanceTo(100);
  assert.throws(() => scorer.advanceTo(99), /monotonic/);
});

test('a note whose callback runs late is scored at the time it was really pressed', () => {
  const scorer = new FreeRunScorer();
  scorer.scheduleExpectedNotes([expected('n1', 60, 1000)]);
  scorer.advanceTo(1100); // the clock already moved on while the main thread was busy
  const [event] = scorer.play({ midi: 60, playedMs: 1010 });
  assert.deepEqual([event.result, event.deltaMs], ['PERFECT', 10]);
  assert.deepEqual(scorer.advanceTo(1101), []);
});

test('default windows: within 60 ms is perfect, up to 150 ms is early / late', () => {
  const scorer = new FreeRunScorer();
  scorer.scheduleExpectedNotes([expected('n1', 60, 1000), expected('n2', 62, 2000), expected('n3', 64, 3000)]);

  const events = [
    ...scorer.play({ midi: 60, playedMs: 1055 }),
    ...scorer.play({ midi: 62, playedMs: 1860 }),
    ...scorer.play({ midi: 64, playedMs: 3150 }),
  ];

  assert.deepEqual(
    events.map(({ result, deltaMs }) => [result, deltaMs]),
    [
      ['PERFECT', 55],
      ['EARLY', -140],
      ['LATE', 150],
    ],
  );
});

test('the right key a little early counts as early, not wrong pitch followed by missed', () => {
  const scorer = new FreeRunScorer();
  scorer.scheduleExpectedNotes([expected('n1', 60, 1000)]);

  const pressed = scorer.play({ midi: 60, playedMs: 880 });
  const later = scorer.advanceTo(1400);

  assert.deepEqual(
    pressed.map(({ result, noteId }) => [result, noteId]),
    [['EARLY', 'n1']],
  );
  assert.deepEqual(later, []);
});

test('a long note can be played up to half its length late; a short note keeps the default window', () => {
  const scorer = new FreeRunScorer();
  scorer.scheduleExpectedNotes([
    { ...expected('long', 60, 1000), durationMs: 800 },
    { ...expected('short', 62, 3000), durationMs: 100 },
  ]);

  const lateLong = scorer.play({ midi: 60, playedMs: 1390 });
  const lateShort = scorer.play({ midi: 62, playedMs: 3200 });

  assert.deepEqual(
    lateLong.map(({ result, noteId }) => [result, noteId]),
    [['LATE', 'long']],
  );
  assert.deepEqual(
    lateShort.map(({ result, noteId }) => [result, noteId]),
    [
      ['MISSED', 'short'],
      ['WRONG_PITCH', null],
    ],
  );
});

test('a long note is not reported missed until half of it has passed', () => {
  const scorer = new FreeRunScorer();
  scorer.scheduleExpectedNotes([{ ...expected('long', 60, 1000), durationMs: 800 }]);

  assert.deepEqual(scorer.advanceTo(1399), []);
  assert.deepEqual(
    scorer.advanceTo(1401).map(({ result }) => result),
    ['MISSED'],
  );
});

test('a wrong octave is linked to the note it should have been, not to a nearer unrelated note', () => {
  const scorer = new FreeRunScorer();
  scorer.scheduleExpectedNotes([expected('c4', 60, 1000), expected('e4', 64, 1050)]);

  const [octave] = scorer.play({ midi: 72, playedMs: 1050 });
  assert.deepEqual([octave.result, octave.noteId, octave.expectedMidi], ['WRONG_PITCH', 'c4', 60]);
  const [wrong] = scorer.play({ midi: 61, playedMs: 1050 });
  assert.deepEqual([wrong.result, wrong.noteId, wrong.expectedMidi], ['WRONG_PITCH', 'e4', null]);
  // nốt đúng vẫn đánh được sau đó
  assert.equal(scorer.play({ midi: 60, playedMs: 1055 })[0].result, 'PERFECT');
});
