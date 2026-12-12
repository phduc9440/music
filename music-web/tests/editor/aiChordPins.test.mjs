import assert from 'node:assert/strict';
import test from 'node:test';

import { ScoreDocument } from '../../src/components/editor/core/ScoreDocument.ts';
import { readChord, setChord } from '../../src/components/editor/notation/harmony.ts';
import { measureRefsOf } from '../../src/components/editor/live/LiveSession.ts';
import { clearedChords, diffChords, draftNoteIds } from '../../src/components/scores/chords/aiChords.ts';
import { quarters, score } from './support/score.mjs';

/**
 * Bản nháp hợp âm AI giữ khóa các ô của nốt nó chạm tới (useAiChordDraft → editor.pinNotes(draftNoteIds(draft)) →
 * LiveSession.pin(measureRefsOf(...))). Test đi đúng đường đó với diffChords / clearedChords thật.
 */

const MEASURES = 6;
const blank = () =>
  ScoreDocument.parse(score(Array.from({ length: MEASURES }, () => quarters('C4', 'E4', 'G4', 'C5'))));

/** Bản nhạc có hợp âm: { 'm1-s1-v1-0': 'C', ... }. */
function withChords(chords) {
  const doc = blank();
  for (const [id, text] of Object.entries(chords)) {
    const result = setChord(doc, id, text);
    assert.ok(result.ok, `không đặt được ${text} ở ${id}`);
  }
  return doc;
}

/** Bản nháp như useAiChordDraft dựng: so bản đề xuất với bản ngay trước khi nạp. */
const draftOf = (pristine, proposed) => ({
  items: diffChords(pristine, proposed),
  cleared: clearedChords(pristine, proposed),
});

const pinnedMeasures = (doc, draft) => measureRefsOf(doc, draftNoteIds(draft)).map((r) => r.measureIndex);

test('không có bản nháp: không giữ ô nào', () => {
  assert.deepEqual(draftNoteIds(null), []);
});

test('giữ ô của nốt mang hợp âm AI và của nốt bị gỡ hợp âm cũ, mỗi ô một lần', () => {
  const pristine = withChords({ 'm1-s1-v1-0': 'C' });
  // AI: thêm F ở ô 0, G và Am ở ô 3 (cùng một ô), bỏ hợp âm cũ ở ô 1
  const proposed = withChords({ 'm0-s1-v1-0': 'F', 'm3-s1-v1-0': 'G', 'm3-s1-v1-2': 'Am' });
  const draft = draftOf(pristine, proposed);

  assert.deepEqual(draftNoteIds(draft), ['m0-s1-v1-0', 'm3-s1-v1-0', 'm3-s1-v1-2', 'm1-s1-v1-0']);
  assert.deepEqual(pinnedMeasures(pristine, draft), [0, 3, 1]);
});

test('hợp âm AI trùng hợp âm sẵn có: nốt đó không thuộc bản nháp nên ô không bị giữ', () => {
  const pristine = withChords({ 'm2-s1-v1-0': 'Dm' });
  const proposed = withChords({ 'm2-s1-v1-0': 'Dm', 'm4-s1-v1-0': 'G' });
  assert.deepEqual(pinnedMeasures(pristine, draftOf(pristine, proposed)), [4]);
});

test('người dùng sửa hoặc xóa hợp âm AI: ô vẫn được giữ tới khi đóng bản nháp', () => {
  const pristine = blank();
  const proposed = withChords({ 'm0-s1-v1-0': 'F', 'm5-s1-v1-0': 'C' });
  const draft = draftOf(pristine, proposed);
  const doc = withChords({ 'm0-s1-v1-0': 'F', 'm5-s1-v1-0': 'C' }); // bản nhạc sau khi nạp bản nháp

  assert.ok(setChord(doc, 'm0-s1-v1-0', 'D').ok); // sửa
  assert.ok(setChord(doc, 'm5-s1-v1-0', '').ok); // xóa
  assert.equal(readChord(doc, 'm5-s1-v1-0'), '');
  assert.deepEqual(pinnedMeasures(doc, draft), [0, 5]);
});

test('đổi phương án: giữ theo phương án mới, thôi giữ các ô chỉ phương án cũ chạm tới', () => {
  const pristine = withChords({ 'm1-s1-v1-0': 'C' });
  const optionA = withChords({ 'm0-s1-v1-0': 'F', 'm3-s1-v1-0': 'G' });
  const optionB = withChords({ 'm1-s1-v1-0': 'C', 'm5-s1-v1-0': 'Em' });

  assert.deepEqual(pinnedMeasures(pristine, draftOf(pristine, optionA)), [0, 3, 1]);
  // Phương án B giữ nguyên C ở ô 1 và chỉ thêm Em ở ô 5
  assert.deepEqual(pinnedMeasures(pristine, draftOf(pristine, optionB)), [5]);
});

test('lưu hoặc bỏ bản nháp (draft = null): thôi giữ hết', () => {
  const pristine = blank();
  const draft = draftOf(pristine, withChords({ 'm2-s1-v1-0': 'Am' }));
  assert.deepEqual(pinnedMeasures(pristine, draft), [2]);
  assert.deepEqual(measureRefsOf(pristine, draftNoteIds(null)), []);
});
