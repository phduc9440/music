import assert from 'node:assert/strict';
import test from 'node:test';

import { visibleStudioNoteOccurrences } from '../../src/components/player/studio/studioVisualNoteWindow.ts';

test('shows at most one upcoming copy of each note in a short repeated passage', () => {
  const notes = [
    { noteId: 'first', expectedMs: 0 },
    { noteId: 'second', expectedMs: 500 },
  ];

  assert.deepEqual(visibleStudioNoteOccurrences(notes, 0, 1000, true, 4000), notes);
  assert.deepEqual(
    visibleStudioNoteOccurrences(notes, 600, 1000, true, 4000).map(({ noteId, expectedMs }) => [
      noteId,
      expectedMs,
    ]),
    [
      ['first', 1000],
      ['second', 500],
    ],
  );
});

test('does not repeat notes when the selected section is not looping', () => {
  const notes = [{ noteId: 'first', expectedMs: 0 }];

  assert.deepEqual(visibleStudioNoteOccurrences(notes, 1100, 1000, false, 4000), []);
});
