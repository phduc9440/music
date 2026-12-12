import assert from 'node:assert/strict';
import test from 'node:test';

import { ScoreDocument } from '../../src/components/editor/core/ScoreDocument.ts';
import { makeTuplet, ratioOf, removeTuplet, TUPLET_PRESETS } from '../../src/components/editor/notes/tuplets.ts';
import { checkMeasures } from '../../src/components/editor/structure/measureCheck.ts';
import { measureSummary, note, quarters, score } from './support/score.mjs';

test('TUPLET_PRESETS có chùm ba 3:2', () => {
  assert.equal(
    TUPLET_PRESETS.some((p) => p.actual === 3 && p.normal === 2),
    true,
  );
});

test('makeTuplet 3:2 trên một nốt đen tạo ba nốt chùm ba, ô vẫn đủ phách', () => {
  const doc = ScoreDocument.parse(score([quarters('C4', 'D4', 'E4', 'F4')]));
  const result = makeTuplet(doc, 'm0-s1-v1-0', 3, 2);
  assert.equal(result.ok, true);
  const tupletNotes = doc.notes.filter((n) => ratioOf(n.element));
  assert.equal(tupletNotes.length, 3);
  assert.deepEqual(ratioOf(tupletNotes[0].element), { actual: 3, normal: 2 });
  assert.deepEqual(checkMeasures(doc), []);
});

test('removeTuplet trả về một nốt thường, ô vẫn đủ phách', () => {
  const doc = ScoreDocument.parse(score([quarters('C4', 'D4', 'E4', 'F4')]));
  makeTuplet(doc, 'm0-s1-v1-0', 3, 2);
  const result = removeTuplet(doc, 'm0-s1-v1-0');
  assert.equal(result.ok, true);
  assert.equal(
    doc.notes.some((n) => ratioOf(n.element)),
    false,
  );
  assert.deepEqual(checkMeasures(doc), []);
});

test('removeTuplet trên nốt thường báo noTuplet', () => {
  const doc = ScoreDocument.parse(score([quarters('C4', 'D4', 'E4', 'F4')]));
  assert.deepEqual(removeTuplet(doc, 'm0-s1-v1-0'), { ok: false, reason: 'noTuplet' });
});

test('ratioOf đọc time-modification', () => {
  const doc = ScoreDocument.parse(
    score(
      [
        note('C4', { dur: 2, type: 'eighth', tuplet: [3, 2] }) +
          note('D4', { dur: 2, type: 'eighth', tuplet: [3, 2] }) +
          note('E4', { dur: 2, type: 'eighth', tuplet: [3, 2] }) +
          note('F4', { dur: 6, type: 'half', dots: 1 }),
      ],
      { divisions: 3 },
    ),
  );
  assert.deepEqual(ratioOf(doc.getNote('m0-s1-v1-0')), { actual: 3, normal: 2 });
  assert.equal(ratioOf(doc.getNote('m0-s1-v1-3')), null);
});

// ô 15 người dùng gặp: bản quét ra móc đơn, thêm một nốt nữa nên ô thừa nửa phách; ba nốt cuối phải là chùm ba
const overfull = () =>
  ScoreDocument.parse(
    score(
      [
        [
          ['E5', 'eighth', 2],
          ['E5', '16th', 1],
          ['D5', '16th', 1],
          ['C5', 'eighth', 2],
          ['D5', 'eighth', 2],
          ['E5', 'quarter', 4],
          ['A4', 'eighth', 2],
          ['E5', 'eighth', 2],
          ['D5', 'eighth', 2],
        ]
          .map(([p, type, dur]) => note(p, { type, dur }))
          .join(''),
      ],
      { divisions: 4 },
    ),
  );

const lastThree = ['A4:eighth', 'E5:eighth', 'D5:eighth'];
const assertTriplet = (doc) => {
  const grouped = doc.notes.filter((n) => ratioOf(n.element));
  assert.deepEqual(
    measureSummary(doc, 0)
      .slice(-3)
      .map((s) => s.split('/')[0]),
    lastThree,
  );
  assert.equal(measureSummary(doc, 0).length, 9, 'không chèn thêm dấu lặng');
  assert.equal(grouped.length, 3);
  assert.deepEqual(
    grouped.map((n) => n.element.querySelector(':scope > beam')?.textContent),
    ['begin', 'continue', 'end'],
  );
  assert.deepEqual(checkMeasures(doc), []);
};

test('chọn ba móc đơn rồi bấm chùm ba: gộp chính ba nốt đó thành một phách', () => {
  const doc = overfull();
  const result = makeTuplet(doc, ['m0-s1-v1-6', 'm0-s1-v1-7', 'm0-s1-v1-8'], 3, 2);
  assert.equal(result.ok, true);
  assertTriplet(doc);
});

for (const picked of [6, 7, 8]) {
  test(`ô đang thừa phách, chọn một nốt (${picked}) trong ba móc đơn: cũng gộp cả ba`, () => {
    const doc = overfull();
    assert.equal(makeTuplet(doc, [`m0-s1-v1-${picked}`], 3, 2).ok, true);
    assertTriplet(doc);
  });
}

test('chọn nhiều nốt không ghép được thành chùm ba thì báo lỗi, không chẻ nốt đầu', () => {
  const doc = overfull();
  const before = measureSummary(doc, 0);
  assert.deepEqual(makeTuplet(doc, ['m0-s1-v1-6', 'm0-s1-v1-7'], 3, 2), { ok: false, reason: 'tupletSelect' });
  assert.deepEqual(measureSummary(doc, 0), before);
});
