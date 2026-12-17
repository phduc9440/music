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
  // lấy đà 1 phách trong nhịp 3/4: hai ô đếm đủ, thêm 2 phách đầu của ô lấy đà để nốt đầu vào đúng phách 3
  assert.deepEqual(countInOf(pickupTimeline, 1, 100), {
    beats: 8,
    beatsPerMeasure: 3,
    bpm: 120,
    beatMs: 500,
    leadInMs: 4000,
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

test('pickup measure: clicks follow the barlines and the pickup is not accented', () => {
  const pickup = {
    ...timeline,
    measureCount: 2,
    timeSignatures: [{ measure: 1, beats: 3, beatType: 4 }],
    tempoChanges: [],
    measures: [
      { index: 1, startBeat: 0, beats: 1, source: 1 },
      { index: 2, startBeat: 1, beats: 3, source: 2 },
    ],
    notes: [],
  };
  const schedule = buildStudioSchedule(pickup, { startMeasure: 1, endMeasure: 2, tempoPercent: 100, handMode: 'BOTH' });
  assert.deepEqual(
    schedule.metronomeClicks.map((c) => [c.expectedMs, c.accent]),
    [
      [0, false],
      [500, true],
      [1000, false],
      [1500, false],
    ],
  );
});

test('tempo change inside a measure applies from its own beat, including the count-in of later measures', () => {
  const midMeasure = { ...timeline, tempoChanges: [{ measure: 1, offset: 2, bpm: 60 }] };
  const schedule = buildStudioSchedule(midMeasure, {
    startMeasure: 1,
    endMeasure: 1,
    tempoPercent: 100,
    handMode: 'BOTH',
  });
  assert.deepEqual(
    schedule.metronomeClicks.map((c) => c.expectedMs),
    [0, 500, 1000, 2000],
  );
  assert.equal(countInOf(midMeasure, 1, 100).bpm, 120);
  assert.equal(countInOf(midMeasure, 2, 100).bpm, 60);
});

test('a unison between both hands is scored once when practising with both hands', () => {
  const unison = {
    ...timeline,
    notes: [
      { id: 'right', measure: 1, staff: 1, hand: 'RIGHT', midi: 65, startBeat: 0, durationBeat: 1, scorable: true },
      { id: 'left', measure: 1, staff: 2, hand: 'LEFT', midi: 65, startBeat: 0, durationBeat: 2, scorable: true },
      { id: 'other', measure: 1, staff: 2, hand: 'LEFT', midi: 60, startBeat: 0, durationBeat: 1, scorable: true },
    ],
    steps: [{ stepIndex: 0, startBeat: 0, noteIds: ['right', 'left', 'other'] }],
  };
  const both = buildStudioSchedule(unison, { startMeasure: 1, endMeasure: 1, tempoPercent: 100, handMode: 'BOTH' });
  assert.deepEqual(both.notes.map((note) => note.noteId).sort(), ['left', 'other']);
  assert.deepEqual(both.waitSteps[0].notes.map((note) => note.noteId).sort(), ['left', 'other']);
  assert.equal(both.visualNotes.length, 3, 'nốt trùng vẫn hiện, chỉ không chấm hai lần');
  const right = buildStudioSchedule(unison, { startMeasure: 1, endMeasure: 1, tempoPercent: 100, handMode: 'RIGHT_ONLY' });
  assert.deepEqual(right.notes.map((note) => note.noteId), ['right'], 'tập một tay vẫn chấm nốt của tay đó');
});

test('a caesura pause delays the notes after it but not the note that ends there', () => {
  const withPause = {
    ...timeline,
    tempoChanges: [],
    pauses: [{ measure: 1, offset: 1, beats: 1 }],
    notes: [
      { id: 'a', measure: 1, staff: 1, hand: 'RIGHT', midi: 60, startBeat: 0, durationBeat: 1, scorable: true },
      { id: 'b', measure: 1, staff: 1, hand: 'RIGHT', midi: 62, startBeat: 1, durationBeat: 1, scorable: true },
    ],
    steps: [],
  };
  const schedule = buildStudioSchedule(withPause, { startMeasure: 1, endMeasure: 1, tempoPercent: 100, handMode: 'BOTH' });
  // 120 bpm: một phách 500 ms; quãng lặng một phách sau nốt a
  assert.deepEqual(schedule.notes.map((note) => [note.noteId, note.expectedMs, note.durationMs]), [
    ['a', 0, 500],
    ['b', 1000, 500],
  ]);
  assert.equal(schedule.durationMs, 2500);
});
