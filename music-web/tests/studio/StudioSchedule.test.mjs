import assert from 'node:assert/strict';
import test from 'node:test';

import { buildStudioSchedule, countInOf } from '../../src/components/player/engine/studioSchedule.ts';

const timeline = {
  scoreId: 'score-1',
  contentHash: 'hash',
  title: 'Test',
  measureCount: 3,
  tempoBpm: 120,
  timeSignatures: [{ measure: 1, beats: 4, beatType: 4 }],
  measures: [
    { index: 1, startBeat: 0, beats: 4 },
    { index: 2, startBeat: 4, beats: 4 },
    { index: 3, startBeat: 8, beats: 4 },
  ],
  tempoChanges: [{ measure: 2, bpm: 60 }],
  notes: [
    { id: 'n1', measure: 1, staff: 1, hand: 'RIGHT', midi: 60, startBeat: 0, durationBeat: 1, scorable: true },
    { id: 'n2', measure: 1, staff: 2, hand: 'LEFT', midi: 48, startBeat: 2, durationBeat: 1, scorable: true },
    { id: 'n3', measure: 2, staff: 1, hand: 'RIGHT', midi: 62, startBeat: 4, durationBeat: 1, scorable: true },
    { id: 'tie', measure: 2, staff: 1, hand: 'RIGHT', midi: 62, startBeat: 5, durationBeat: 1, scorable: false },
    { id: 'long', measure: 1, staff: 1, hand: 'RIGHT', midi: 64, startBeat: 3, durationBeat: 2, scorable: true },
  ],
  steps: [],
  warnings: [],
};

const timelineWithSteps = {
  ...timeline,
  steps: [
    { stepIndex: 0, startBeat: 0, noteIds: ['n1'] },
    { stepIndex: 1, startBeat: 2, noteIds: ['n2'] },
    { stepIndex: 2, startBeat: 3, noteIds: ['long'] },
    { stepIndex: 3, startBeat: 4, noteIds: ['n3'] },
    { stepIndex: 4, startBeat: 5, noteIds: ['tie'] },
  ],
};

test('builds a tempo-aware schedule for the selected hand and measure range', () => {
  const schedule = buildStudioSchedule(timeline, {
    startMeasure: 1,
    endMeasure: 2,
    tempoPercent: 100,
    handMode: 'RIGHT_ONLY',
  });

  assert.deepEqual(
    schedule.notes.map(({ noteId, expectedMs }) => [noteId, expectedMs]),
    [
      ['n1', 0],
      ['long', 1500],
      ['n3', 2000],
    ],
  );
  assert.equal(schedule.durationMs, 6000);
  assert.deepEqual(
    schedule.visualNotes.map(({ noteId, expectedMs, durationMs, scorable }) => [
      noteId,
      expectedMs,
      durationMs,
      scorable,
    ]),
    [
      ['n1', 0, 500, true],
      ['long', 1500, 1500, true],
      ['n3', 2000, 1000, true],
      ['tie', 3000, 1000, false],
    ],
  );
  assert.equal(
    schedule.notes.some(({ noteId }) => noteId === 'tie'),
    false,
  );
  assert.deepEqual(
    schedule.waitSteps.map(({ stepIndex, expectedMs, notes }) => [
      stepIndex,
      expectedMs,
      notes.map(({ noteId }) => noteId),
    ]),
    [
      [0, 0, ['n1']],
      [1, 1500, ['long']],
      [2, 2000, ['n3']],
    ],
  );
  assert.deepEqual(
    schedule.accompanimentSteps.map(({ expectedMs, notes }) => [expectedMs, notes.map(({ noteId }) => noteId)]),
    [[1000, ['n2']]],
  );
});

test('applies tempo percent to beat timing and retains both hands when requested', () => {
  const schedule = buildStudioSchedule(timeline, {
    startMeasure: 1,
    endMeasure: 1,
    tempoPercent: 50,
    handMode: 'BOTH',
  });

  assert.deepEqual(
    schedule.notes.map(({ noteId, expectedMs }) => [noteId, expectedMs]),
    [
      ['n1', 0],
      ['n2', 2000],
      ['long', 3000],
    ],
  );
  assert.equal(schedule.durationMs, 4000);
});

test('builds metronome clicks on each score beat and follows tempo changes', () => {
  const schedule = buildStudioSchedule(timeline, {
    startMeasure: 1,
    endMeasure: 2,
    tempoPercent: 100,
    handMode: 'BOTH',
  });

  assert.deepEqual(
    schedule.metronomeClicks.map(({ expectedMs, accent }) => [expectedMs, accent]),
    [
      [0, true],
      [500, false],
      [1000, false],
      [1500, false],
      [2000, true],
      [3000, false],
      [4000, false],
      [5000, false],
    ],
  );
});

test('groups compound-meter metronome clicks by dotted-quarter beats', () => {
  const compoundTimeline = {
    ...timeline,
    timeSignatures: [{ measure: 1, beats: 6, beatType: 8 }],
    measures: [
      { index: 1, startBeat: 0, beats: 3 },
      { index: 2, startBeat: 3, beats: 3 },
    ],
    tempoChanges: [],
  };
  const schedule = buildStudioSchedule(compoundTimeline, {
    startMeasure: 1,
    endMeasure: 2,
    tempoPercent: 100,
    handMode: 'BOTH',
  });

  assert.deepEqual(
    schedule.metronomeClicks.map(({ expectedMs, accent }) => [expectedMs, accent]),
    [
      [0, true],
      [750, false],
      [1500, true],
      [2250, false],
    ],
  );
});

test('builds wait steps from timeline groups after filtering hands and non-scorable notes', () => {
  const schedule = buildStudioSchedule(timelineWithSteps, {
    startMeasure: 1,
    endMeasure: 2,
    tempoPercent: 100,
    handMode: 'BOTH',
  });

  assert.deepEqual(
    schedule.waitSteps.map(({ expectedMs, notes }) => [expectedMs, notes.map(({ noteId }) => noteId)]),
    [
      [0, ['n1']],
      [1000, ['n2']],
      [1500, ['long']],
      [2000, ['n3']],
    ],
  );
  assert.deepEqual(schedule.accompanimentSteps, []);
});

test('rejects invalid measure ranges and tempo percentages', () => {
  assert.throws(
    () => buildStudioSchedule(timeline, { startMeasure: 0, endMeasure: 2, tempoPercent: 100, handMode: 'BOTH' }),
    RangeError,
  );
  assert.throws(
    () => buildStudioSchedule(timeline, { startMeasure: 1, endMeasure: 1, tempoPercent: 201, handMode: 'BOTH' }),
    RangeError,
  );
});

test('counts in for two full measures at the tempo and meter of the selected measure', () => {
  assert.deepEqual(countInOf(timeline, 1, 100), {
    beats: 8,
    beatsPerMeasure: 4,
    bpm: 120,
    beatMs: 500,
    leadInMs: 4000,
  });
  assert.deepEqual(countInOf(timeline, 2, 100), {
    beats: 8,
    beatsPerMeasure: 4,
    bpm: 60,
    beatMs: 1000,
    leadInMs: 8000,
  });

  const pickupTimeline = {
    ...timeline,
    timeSignatures: [{ measure: 1, beats: 3, beatType: 4 }],
    measures: [
      { index: 1, startBeat: 0, beats: 1 },
      { index: 2, startBeat: 1, beats: 3 },
      { index: 3, startBeat: 4, beats: 3 },
    ],
  };
  assert.deepEqual(countInOf(pickupTimeline, 1, 100), {
    beats: 6,
    beatsPerMeasure: 3,
    bpm: 120,
    beatMs: 500,
    leadInMs: 3000,
  });
  assert.deepEqual(countInOf({ ...timeline, timeSignatures: [{ measure: 1, beats: 6, beatType: 8 }] }, 1, 100), {
    beats: 4,
    beatsPerMeasure: 2,
    bpm: 120,
    beatMs: 750,
    leadInMs: 3000,
  });
  assert.equal(countInOf(timeline, 1, 20).bpm, 24);
});
