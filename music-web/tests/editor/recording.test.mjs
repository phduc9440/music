import assert from 'node:assert/strict';
import test from 'node:test';

import { ScoreDocument } from '../../src/components/editor/core/ScoreDocument.ts';
import { checkMeasures } from '../../src/components/editor/structure/measureCheck.ts';
import {
  applySustain,
  buildMusicXml,
  measuresFor,
  quantize,
  splitDuration,
  stepTracks,
  unitMs,
  unitsOf,
} from '../../src/components/scores/record/recording.ts';
import { nameOf } from './support/score.mjs';

const PIANO = { keyFifths: 0, mode: 'MAJOR', beats: 4, beatType: 4, tempoBpm: 120, layout: 'PIANO', splitMidi: 60 };
const TREBLE = { ...PIANO, layout: 'TREBLE' };
const META = { title: 'Ghi thử' };
const Q = 8; // nốt đen = 8 đơn vị 1/32

/** Tên cao độ và trường độ của các nốt (không tính nốt trong hợp âm) trên một khuông của một ô. */
const summary = (doc, measureIndex, staff = 1) =>
  doc.notes
    .filter((n) => n.measureIndex === measureIndex && n.staff === staff && n.chordIndex === 0)
    .map((n) => `${nameOf(doc, n.id)}:${n.element.getElementsByTagName('type')[0]?.textContent ?? 'measure'}`);

const parse = (tracks, settings = PIANO, min = 1) => ScoreDocument.parse(buildMusicXml(tracks, settings, META, min));

test('unitsOf: nốt đen 8, trắng chấm dôi 24, móc ba không có chấm dôi', () => {
  assert.equal(unitsOf({ type: 'quarter', dotted: false }), 8);
  assert.equal(unitsOf({ type: 'half', dotted: true }), 24);
  assert.equal(unitsOf({ type: '32nd', dotted: true }), 1);
});

test('splitDuration: nốt nghịch phách tách theo phách; dấu lặng 4/4 không vắt giữa ô; 6/8 theo đen chấm dôi', () => {
  assert.deepEqual(
    splitDuration(24, 8, { beats: 4, beatType: 4 }, true).map((p) => p.type),
    ['quarter', 'half'],
  );
  assert.deepEqual(
    splitDuration(12, 12, { beats: 6, beatType: 8 }).map((p) => [p.type, p.dots]),
    [['quarter', 1]],
  );
  // 4/4: đen chấm dôi ở phách 1 và 3 giữ nguyên, ở phách 2 tách đen + móc đơn
  assert.deepEqual(
    splitDuration(12, 0).map((p) => [p.type, p.dots]),
    [['quarter', 1]],
  );
  assert.deepEqual(
    splitDuration(12, 16).map((p) => [p.type, p.dots]),
    [['quarter', 1]],
  );
  assert.deepEqual(
    splitDuration(12, 8).map((p) => [p.type, p.dots]),
    [
      ['quarter', 0],
      ['eighth', 0],
    ],
  );
  assert.deepEqual(
    splitDuration(8, 4).map((p) => p.type),
    ['eighth', 'eighth'],
  );
  assert.deepEqual(
    splitDuration(24, 0).map((p) => [p.type, p.dots]),
    [['half', 1]],
  );
  assert.deepEqual(
    splitDuration(32, 0).map((p) => p.type),
    ['whole'],
  );
});

test('stepTracks: chia tay theo Đô giữa, bước có cả hai tay ra hai khuông cùng lúc', () => {
  const tracks = stepTracks(
    [
      { pitches: [60, 64, 48], length: Q },
      { pitches: [], length: Q },
      { pitches: [67], length: Q * 2 },
    ],
    PIANO,
  );
  assert.deepEqual(tracks[0], [
    { start: 0, length: Q, pitches: [60, 64] },
    { start: Q * 2, length: Q * 2, pitches: [67] },
  ]);
  assert.deepEqual(tracks[1], [{ start: 0, length: Q, pitches: [48] }]);
});

test('buildMusicXml: editor đọc được, ô nào cũng đủ phách, dấu lặng lấp chỗ trống', () => {
  const tracks = stepTracks(
    [
      { pitches: [60, 64, 67], length: Q },
      { pitches: [], length: Q },
      { pitches: [62], length: Q * 2 },
      { pitches: [43], length: Q * 4 },
    ],
    PIANO,
  );
  const doc = parse(tracks);
  assert.deepEqual(summary(doc, 0, 1), ['C4:quarter', 'rest:quarter', 'D4:half']);
  assert.deepEqual(summary(doc, 0, 2), ['rest:measure']);
  assert.deepEqual(summary(doc, 1, 2), ['G2:whole']);
  // hợp âm Đô trưởng ở phách đầu: 3 nốt cùng thân
  assert.equal(doc.notes.filter((n) => n.measureIndex === 0 && n.staff === 1 && n.entryIndex === 0).length, 3);
  assert.deepEqual(checkMeasures(doc), []);
});

test('buildMusicXml: nốt dài qua vạch nhịp được tách và nối dấu luyến', () => {
  const xml = buildMusicXml([[{ start: Q * 3, length: Q * 2, pitches: [65] }], []], PIANO, META);
  const doc = ScoreDocument.parse(xml);
  assert.deepEqual(summary(doc, 0, 1), ['rest:half', 'rest:quarter', 'F4:quarter']);
  assert.deepEqual(summary(doc, 1, 1), ['F4:quarter', 'rest:quarter', 'rest:half']);
  const ties = [...xml.matchAll(/<tie type="(\w+)"\/>/g)].map((m) => m[1]);
  assert.deepEqual(ties, ['start', 'stop']);
  assert.deepEqual(checkMeasures(doc), []);
});

test('buildMusicXml: viết dấu hóa theo khóa nhạc (Fa trưởng: Si giáng, Rê trưởng: Fa thăng)', () => {
  const f = parse([[{ start: 0, length: Q, pitches: [70] }]], { ...TREBLE, keyFifths: -1 });
  assert.deepEqual(summary(f, 0), ['Bb4:quarter', 'rest:quarter', 'rest:half']);
  const d = parse([[{ start: 0, length: Q, pitches: [66] }]], { ...TREBLE, keyFifths: 2 });
  assert.equal(summary(d, 0)[0], 'F#4:quarter');
});

test('buildMusicXml: một khuông khóa Sol, nhịp 3/4, tiêu đề có ký tự đặc biệt', () => {
  const xml = buildMusicXml(
    [[{ start: 0, length: 24, pitches: [72] }]],
    { ...TREBLE, beats: 3 },
    {
      title: 'Tom & <Jerry>',
      composer: 'Bé "An"',
    },
  );
  assert.match(xml, /<work-title>Tom &amp; &lt;Jerry&gt;<\/work-title>/);
  assert.match(xml, /<creator type="composer">Bé &quot;An&quot;<\/creator>/);
  const doc = ScoreDocument.parse(xml);
  assert.deepEqual(summary(doc, 0), ['C5:half']);
  assert.doesNotMatch(xml, /<staves>/);
  assert.deepEqual(checkMeasures(doc), []);
});

test('buildMusicXml: chưa có nốt nào vẫn có đủ số ô tối thiểu để xem trước', () => {
  const doc = parse([[], []], PIANO, 4);
  assert.equal(new Set(doc.notes.map((n) => n.measureIndex)).size, 4);
  assert.deepEqual(checkMeasures(doc), []);
});

test('quantize: làm tròn về lưới móc kép, gom phím nhấn cùng lúc thành hợp âm', () => {
  const sixteenth = unitMs(120) * 2; // nốt móc kép = 125 ms ở ♩ = 120
  const notes = [
    { midi: 60, on: 10, off: 480 }, // ~phách 1, dài ~1 phách
    { midi: 64, on: 25, off: 490 }, // nhấn lệch 15 ms: vẫn cùng hợp âm
    { midi: 67, on: 500, off: 740 }, // phách 2, dài nửa phách
    { midi: 40, on: 0, off: 1980 }, // tay trái giữ cả ô
  ];
  const tracks = quantize(notes, PIANO, 'sixteenth', 2000);
  assert.deepEqual(tracks[0], [
    { start: 0, length: 8, pitches: [60, 64] },
    { start: 8, length: 4, pitches: [67] },
  ]);
  assert.deepEqual(tracks[1], [{ start: 0, length: 32, pitches: [40] }]);
  assert.equal(sixteenth, 125);
});

test('quantize: đánh liền tay hơi chồng nhau thì nốt trước bị cắt ở nốt sau; phím còn giữ kéo tới hiện tại', () => {
  const tracks = quantize(
    [
      { midi: 72, on: 0, off: 600 }, // nhả muộn hơn lúc nốt sau bắt đầu
      { midi: 74, on: 500, off: null }, // còn giữ
    ],
    TREBLE,
    'eighth',
    1000,
  );
  assert.deepEqual(tracks[0], [
    { start: 0, length: 8, pitches: [72] },
    { start: 8, length: 8, pitches: [74] },
  ]);
});

test('quantize: nốt chạm rất ngắn vẫn dài ít nhất một ô lưới; measuresFor đếm đủ ô', () => {
  const tracks = quantize([{ midi: 62, on: 2010, off: 2020 }], TREBLE, 'eighth', 2100);
  assert.deepEqual(tracks[0], [{ start: 32, length: 4, pitches: [62] }]);
  assert.equal(measuresFor(tracks, TREBLE), 2);
});

test('quantize: hợp âm rải nhẹ vắt qua ranh giới ô lưới vẫn là một hợp âm (gom theo 50 ms)', () => {
  // Lưới móc kép = 125 ms; ranh giới làm tròn ở 62,5 ms: 50 ms về ô 0, 80 ms về ô kế bên nếu làm tròn từng nốt
  const tracks = quantize(
    [
      { midi: 60, on: 50, off: 480 },
      { midi: 64, on: 80, off: 480 },
      { midi: 67, on: 95, off: 480 },
    ],
    TREBLE,
    'sixteenth',
    500,
  );
  assert.deepEqual(tracks[0], [{ start: 0, length: 8, pitches: [60, 64, 67] }]);
});

test('quantize: giai điệu tay phải đi xuống dưới Đô giữa vẫn ở khuông trên (chia tay theo nốt trước)', () => {
  const beat = 500; // ♩ = 120
  const notes = [
    { midi: 48, on: 0, off: 4 * beat - 10 }, // tay trái giữ Đô thấp
    { midi: 64, on: 0, off: beat - 10 },
    { midi: 62, on: beat, off: 2 * beat - 10 },
    { midi: 60, on: 2 * beat, off: 3 * beat - 10 },
    { midi: 59, on: 3 * beat, off: 4 * beat - 10 }, // Si dưới Đô giữa: điểm chia cố định sẽ đưa xuống tay trái
  ];
  const tracks = quantize(notes, PIANO, 'sixteenth', 2000);
  assert.deepEqual(
    tracks[0].map((c) => c.pitches[0]),
    [64, 62, 60, 59],
  );
  assert.deepEqual(tracks[1], [{ start: 0, length: 32, pitches: [48] }]);
});

test('quantize: nốt xa Đô giữa luôn theo điểm chia; hợp âm rộng hơn quãng 10 chia hai tay ở khoảng trống lớn nhất', () => {
  const tracks = quantize(
    [43, 47, 50, 67, 72, 76].map((midi) => ({ midi, on: 0, off: 490 })),
    PIANO,
    'sixteenth',
    500,
  );
  assert.deepEqual(tracks[0], [{ start: 0, length: 8, pitches: [67, 72, 76] }]);
  assert.deepEqual(tracks[1], [{ start: 0, length: 8, pitches: [43, 47, 50] }]);
});

test('quantize: hợp âm gọn trong một tay (≤ quãng 10) quanh Đô giữa không bị xé đôi', () => {
  // C4-E4-G4 có Đô giữa và nốt dưới điểm chia nếu xét từng nốt; cả hợp âm thuộc tay phải vì vừa chơi tay phải ở trên
  const tracks = quantize(
    [
      { midi: 67, on: 0, off: 490 },
      { midi: 57, on: 500, off: 990 },
      { midi: 60, on: 500, off: 990 },
      { midi: 64, on: 500, off: 990 },
    ],
    PIANO,
    'sixteenth',
    1000,
  );
  assert.deepEqual(tracks[0], [
    { start: 0, length: 8, pitches: [67] },
    { start: 8, length: 8, pitches: [57, 60, 64] },
  ]);
  assert.deepEqual(tracks[1], []);
});

test('applySustain: nhả phím lúc giữ pedal thì ngân tới lúc nhả pedal, đánh lại cùng phím thì dừng ở đó', () => {
  const pedal = [
    { at: 100, down: true },
    { at: 900, down: false },
  ];
  const out = applySustain(
    [
      { midi: 60, on: 0, off: 50 }, // nhả trước khi nhấn pedal: giữ nguyên
      { midi: 64, on: 120, off: 300 }, // nhả lúc pedal đang giữ: ngân tới 900
      { midi: 67, on: 150, off: 200 },
      { midi: 67, on: 600, off: 700 }, // đánh lại Sol: Sol trước dừng ở 600
    ],
    pedal,
    1000,
  );
  assert.deepEqual(
    out.map((n) => n.off),
    [50, 900, 600, 900],
  );
  // Pedal chưa nhả: ngân tới hiện tại; quantize dùng pedal để kéo dài nốt
  const tracks = quantize([{ midi: 72, on: 0, off: 200 }], TREBLE, 'eighth', 1000, [{ at: 100, down: true }]);
  assert.deepEqual(tracks[0], [{ start: 0, length: 16, pitches: [72] }]);
});
