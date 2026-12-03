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
const Q = 24; // nốt đen = 24 đơn vị (divisions 24)

/** Tên cao độ và trường độ của các nốt (không tính nốt trong hợp âm) trên một khuông của một ô. */
const summary = (doc, measureIndex, staff = 1) =>
  doc.notes
    .filter((n) => n.measureIndex === measureIndex && n.staff === staff && n.chordIndex === 0)
    .map((n) => `${nameOf(doc, n.id)}:${n.element.getElementsByTagName('type')[0]?.textContent ?? 'measure'}`);

const parse = (tracks, settings = PIANO, min = 1) => ScoreDocument.parse(buildMusicXml(tracks, settings, META, min));

test('unitsOf: nốt đen 24, trắng chấm dôi 72, móc ba không có chấm dôi', () => {
  assert.equal(unitsOf({ type: 'quarter', dotted: false }), 24);
  assert.equal(unitsOf({ type: 'half', dotted: true }), 72);
  assert.equal(unitsOf({ type: '32nd', dotted: true }), 3);
});

test('splitDuration: nốt nghịch phách tách theo phách; dấu lặng 4/4 không vắt giữa ô; 6/8 theo đen chấm dôi', () => {
  assert.deepEqual(
    splitDuration(72, 24, { beats: 4, beatType: 4 }, true).map((p) => p.type),
    ['quarter', 'half'],
  );
  assert.deepEqual(
    splitDuration(36, 36, { beats: 6, beatType: 8 }).map((p) => [p.type, p.dots]),
    [['quarter', 1]],
  );
  // 4/4: đen chấm dôi ở phách 1 và 3 giữ nguyên, ở phách 2 tách đen + móc đơn
  assert.deepEqual(
    splitDuration(36, 0).map((p) => [p.type, p.dots]),
    [['quarter', 1]],
  );
  assert.deepEqual(
    splitDuration(36, 48).map((p) => [p.type, p.dots]),
    [['quarter', 1]],
  );
  assert.deepEqual(
    splitDuration(36, 24).map((p) => [p.type, p.dots]),
    [
      ['quarter', 0],
      ['eighth', 0],
    ],
  );
  assert.deepEqual(
    splitDuration(24, 12).map((p) => p.type),
    ['eighth', 'eighth'],
  );
  assert.deepEqual(
    splitDuration(72, 0).map((p) => [p.type, p.dots]),
    [['half', 1]],
  );
  assert.deepEqual(
    splitDuration(96, 0).map((p) => p.type),
    ['whole'],
  );
});

/** Bước có nốt: chia khuông theo Đô giữa như bộ xử lý phím. */
const step = (pitches, length) => ({
  length,
  staves: [pitches.filter((p) => p >= 60), pitches.filter((p) => p < 60)].map((p) =>
    p.length ? { pitches: p } : 'rest',
  ),
});

test('stepTracks: bước có cả hai tay ra hai khuông cùng lúc; hold kéo dài nốt trước', () => {
  const tracks = stepTracks(
    [
      step([60, 64, 48], Q),
      { length: Q, staves: ['rest', 'hold'] },
      { length: Q * 2, staves: [{ pitches: [67] }, 'rest'] },
      { length: Q, staves: ['rest', 'hold'] }, // sau dấu lặng thì không có gì để kéo dài
    ],
    PIANO,
  );
  assert.deepEqual(tracks[0], [
    { start: 0, length: Q, pitches: [60, 64] },
    { start: Q * 2, length: Q * 2, pitches: [67] },
  ]);
  assert.deepEqual(tracks[1], [{ start: 0, length: Q * 2, pitches: [48] }]);
});

test('buildMusicXml: editor đọc được, ô nào cũng đủ phách, dấu lặng lấp chỗ trống', () => {
  const tracks = stepTracks([step([60, 64, 67], Q), step([], Q), step([62], Q * 2), step([43], Q * 4)], PIANO);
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
    [[{ start: 0, length: 72, pitches: [72] }]],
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
  const sixteenth = unitMs(120) * 6; // nốt móc kép = 125 ms ở ♩ = 120
  const notes = [
    { midi: 60, on: 10, off: 480 }, // ~phách 1, dài ~1 phách
    { midi: 64, on: 25, off: 490 }, // nhấn lệch 15 ms: vẫn cùng hợp âm
    { midi: 67, on: 500, off: 740 }, // phách 2, dài nửa phách
    { midi: 40, on: 0, off: 1980 }, // tay trái giữ cả ô
  ];
  const tracks = quantize(notes, PIANO, 'sixteenth', 2000);
  assert.deepEqual(tracks[0], [
    { start: 0, length: 24, pitches: [60, 64] },
    { start: 24, length: 12, pitches: [67] },
  ]);
  assert.deepEqual(tracks[1], [{ start: 0, length: 96, pitches: [40] }]);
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
    { start: 0, length: 24, pitches: [72] },
    { start: 24, length: 24, pitches: [74] },
  ]);
});

test('quantize: nốt chạm rất ngắn vẫn dài ít nhất một ô lưới; measuresFor đếm đủ ô', () => {
  const tracks = quantize([{ midi: 62, on: 2010, off: 2020 }], TREBLE, 'eighth', 2100);
  assert.deepEqual(tracks[0], [{ start: 96, length: 12, pitches: [62] }]);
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
  assert.deepEqual(tracks[0], [{ start: 0, length: 24, pitches: [60, 64, 67] }]);
});

test('quantize: chia tay cố định ở Đô giữa: Si3 luôn khuông Fa, Đô4 luôn khuông Sol, hợp âm vắt qua thì tách', () => {
  const beat = 500; // ♩ = 120
  const notes = [64, 62, 60, 59].map((midi, i) => ({ midi, on: i * beat, off: (i + 1) * beat - 10 }));
  for (const midi of [55, 59, 62]) notes.push({ midi, on: 4 * beat, off: 5 * beat - 10 });
  const tracks = quantize(notes, PIANO, 'sixteenth', 2500);
  assert.deepEqual(
    tracks.map((t) => t.map((c) => [c.start, c.pitches])),
    [
      [
        [0, [64]],
        [24, [62]],
        [48, [60]],
        [96, [62]],
      ],
      [
        [72, [59]],
        [96, [55, 59]],
      ],
    ],
  );
});

test('quantize: nhả phím sớm không sinh dấu lặng vụn, nhưng khoảng nghỉ từ một phách vẫn là dấu lặng', () => {
  const beat = 500;
  const tracks = quantize(
    [
      { midi: 72, on: 0, off: 0.7 * beat }, // giữ 70%: nối tới nốt kế
      { midi: 74, on: beat, off: 1.75 * beat }, // kế tiếp là dấu lặng đen: chỉ kéo tới hết phách của nó
      { midi: 76, on: 3 * beat, off: 3.45 * beat }, // ngắt: móc đơn thật
      { midi: 77, on: 4 * beat, off: 4.8 * beat }, // nốt cuối
    ],
    TREBLE,
    'sixteenth',
    5 * beat,
  );
  assert.deepEqual(
    tracks[0].map((c) => [c.start, c.length]),
    [
      [0, 24],
      [24, 24],
      [72, 12],
      [96, 24],
    ],
  );
});

test('buildMusicXml: ô lấy đà viết implicit từ phách có nốt đầu; không có nốt lấy đà thì bỏ ô đếm vào', () => {
  const settings = { ...PIANO, pickup: true };
  const main = [
    { start: 72, length: 24, pitches: [67] },
    { start: 96, length: 96, pitches: [72] },
  ];
  const xml = buildMusicXml([main, []], settings, META);
  assert.match(xml, /<measure number="0" implicit="yes"><attributes>/);
  const doc = ScoreDocument.parse(xml);
  assert.deepEqual(summary(doc, 0), ['G4:quarter']);
  assert.deepEqual(summary(doc, 1), ['C5:whole']);
  assert.deepEqual(checkMeasures(doc), []);
  const without = buildMusicXml([main.slice(1), []], settings, META);
  assert.doesNotMatch(without, /implicit/);
  assert.equal((without.match(/<measure /g) ?? []).length, 1);
  // Bè 2 trong ô lấy đà cũng lùi đúng độ dài ô ngắn
  const two = buildMusicXml([[...main, { start: 72, length: 24, pitches: [60], voice: 2 }], []], settings, META);
  assert.deepEqual(checkMeasures(ScoreDocument.parse(two)), []);
});

test('buildMusicXml: chỉ dựng mấy ô cuối khi đang ghi, nội dung như bản đầy đủ', () => {
  const track = Array.from({ length: 10 }, (_, i) => ({ start: i * 96, length: 96, pitches: [60 + i] }));
  const tail = buildMusicXml([track, []], PIANO, META, 1, 3);
  assert.deepEqual(
    [...tail.matchAll(/<measure number="(\d+)"/g)].map((m) => m[1]),
    ['8', '9', '10'],
  );
  assert.deepEqual(summary(ScoreDocument.parse(tail), 2), ['A4:whole']);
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
  assert.deepEqual(tracks[0], [{ start: 0, length: 48, pitches: [72] }]);
});

test('quantize: lưới liên ba: phách đánh liên ba theo liên ba, phách đánh móc kép vẫn theo móc kép', () => {
  const beat = 500; // ♩ = 120
  const third = beat / 3;
  const notes = [
    // phách 1: ba nốt liên ba, đánh hơi lệch
    { midi: 72, on: 5, off: third - 10 },
    { midi: 74, on: third + 8, off: 2 * third - 10 },
    { midi: 76, on: 2 * third - 6, off: beat - 10 },
    // phách 2: hai nốt móc đơn và hai nốt móc kép
    { midi: 77, on: beat, off: beat + 240 },
    { midi: 79, on: beat + 250, off: beat + 370 },
    { midi: 81, on: beat + 375, off: beat + 490 },
  ];
  const tracks = quantize(notes, TREBLE, 'triplet', 1000);
  assert.deepEqual(
    tracks[0].map((c) => [c.start, c.length]),
    [
      [0, 8],
      [8, 8],
      [16, 8],
      [24, 12],
      [36, 6],
      [42, 6],
    ],
  );
  // Lưới móc kép thường: ba nốt liên ba bị ép về móc kép (1/3 phách → 6, 2/3 phách → 18)
  assert.deepEqual(
    quantize(notes, TREBLE, 'sixteenth', 1000)[0]
      .slice(0, 3)
      .map((c) => c.start),
    [0, 6, 18],
  );
  // Nhịp 6/8: lưới liên ba như móc kép
  assert.deepEqual(
    quantize(notes.slice(0, 3), { ...TREBLE, beats: 6, beatType: 8 }, 'triplet', 1000)[0].map((c) => c.start),
    [0, 6, 18],
  );
});

test('buildMusicXml: phách liên ba viết thành chùm ba có ngoặc, ô vẫn đủ phách', () => {
  const tracks = [
    [
      { start: 0, length: 8, pitches: [72] },
      { start: 8, length: 8, pitches: [74] },
      { start: 16, length: 8, pitches: [76] },
      { start: 24, length: 16, pitches: [77] }, // đen chùm ba + móc đơn chùm ba (lặng)
      { start: 48, length: 48, pitches: [79] },
    ],
  ];
  const xml = buildMusicXml(tracks, TREBLE, META);
  assert.equal((xml.match(/<time-modification>/g) ?? []).length, 5);
  assert.deepEqual(
    [...xml.matchAll(/<tuplet type="(\w+)"/g)].map((m) => m[1]),
    ['start', 'stop', 'start', 'stop'],
  );
  const doc = ScoreDocument.parse(xml);
  assert.deepEqual(summary(doc, 0), ['C5:eighth', 'D5:eighth', 'E5:eighth', 'F5:quarter', 'rest:eighth', 'G5:half']);
  assert.deepEqual(checkMeasures(doc), []);
});

test('quantize: nốt còn giữ quá một phách sau khi nốt kế bắt đầu sang bè 2 với đủ độ dài', () => {
  const beat = 500;
  const tracks = quantize(
    [
      { midi: 64, on: 0, off: 4 * beat - 10 }, // Mi giữ cả ô dưới giai điệu
      { midi: 72, on: 0, off: beat - 10 },
      { midi: 74, on: beat, off: 2 * beat - 10 },
      { midi: 76, on: 2 * beat, off: 4 * beat - 10 },
      // đánh liền tay chồng một chút: không sang bè 2
      { midi: 60, on: 4 * beat, off: 5 * beat + 100 },
      { midi: 62, on: 5 * beat, off: 6 * beat - 10 },
    ],
    TREBLE,
    'sixteenth',
    3000,
  );
  assert.deepEqual(tracks[0], [
    { start: 0, length: 24, pitches: [72] },
    { start: 24, length: 24, pitches: [74] },
    { start: 48, length: 48, pitches: [76] },
    { start: 96, length: 24, pitches: [60] },
    { start: 120, length: 24, pitches: [62] },
    { start: 0, length: 96, pitches: [64], voice: 2 },
  ]);
});

test('buildMusicXml: bè 2 viết sau <backup>, đuôi nốt hai bè ngược nhau, mỗi bè đủ phách', () => {
  const tracks = [
    [
      { start: 0, length: 24, pitches: [72] },
      { start: 24, length: 72, pitches: [74] },
      { start: 0, length: 96, pitches: [64], voice: 2 },
      { start: 96, length: 96, pitches: [67] },
    ],
    [{ start: 0, length: 48, pitches: [48], voice: 2 }],
  ];
  const xml = buildMusicXml(tracks, PIANO, META);
  const measures = xml.split('<measure ').slice(1);
  // ô 1: khuông 1 bè 1 → lùi → bè 2 → lùi → khuông 2 bè 5 (lặng) → lùi → bè 6
  assert.deepEqual(
    [...measures[0].matchAll(/<voice>(\d)<\/voice>/g)].map((m) => m[1]).filter((v, i, a) => v !== a[i - 1]),
    ['1', '2', '5', '6'],
  );
  assert.equal((measures[0].match(/<backup>/g) ?? []).length, 3);
  assert.match(measures[0], /<pitch><step>C<\/step><octave>5<\/octave><\/pitch>.*?<stem>up<\/stem>/);
  assert.match(measures[0], /<pitch><step>E<\/step><octave>4<\/octave><\/pitch>.*?<stem>down<\/stem>/);
  // ô 2 không có bè 2: không lùi giữa hai bè, không ghi hướng đuôi
  assert.equal((measures[1].match(/<backup>/g) ?? []).length, 1);
  assert.doesNotMatch(measures[1], /<stem>/);
  const doc = ScoreDocument.parse(xml);
  assert.deepEqual(checkMeasures(doc), []);
  assert.deepEqual(
    doc.notes.filter((n) => n.measureIndex === 0 && n.staff === 2).map((n) => n.voice),
    [5, 6, 6],
  );
});
