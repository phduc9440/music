import assert from 'node:assert/strict';
import test from 'node:test';

import { ScoreDocument } from '../../src/components/editor/core/ScoreDocument.ts';
import { checkMeasures } from '../../src/components/editor/structure/measureCheck.ts';
import { performanceTimeAt } from '../../src/components/player/engine/audioClock.ts';
import { CALIBRATION_GAP_MS, measureOffset } from '../../src/components/player/engine/latencyCalibration.ts';
import { suggestKey } from '../../src/components/scores/record/keyDetect.ts';
import { LiveQuantizer } from '../../src/components/scores/record/liveQuantizer.ts';
import {
  fromMidiFile,
  RawRecordingError,
  readRawRecording,
  toJson,
  toMidiFile,
} from '../../src/components/scores/record/rawRecording.ts';
import { buildMusicXml, quantize, stepTracks } from '../../src/components/scores/record/recording.ts';
import {
  bookTracks,
  canMoveToStaff,
  canStartTriplet,
  hasTriplets,
  insideTriplet,
  joinLanes,
  moveToStaff,
  splitLanes,
  StepInput,
} from '../../src/components/scores/record/stepInput.ts';
import {
  collectTakes,
  TakeRecorder,
  takesEnd,
  tempoFromTaps,
  warpByTaps,
} from '../../src/components/scores/record/takes.ts';
import { answerOf, perform, PIECES, PROFILES, seeded } from './support/humanize.mjs';
import { addScore, emptyScore, notesOfTracks, percentages } from './support/metrics.mjs';

const PIANO = { keyFifths: 0, mode: 'MAJOR', beats: 4, beatType: 4, tempoBpm: 120, layout: 'PIANO', splitMidi: 60 };
const Q = 24;
const BEAT = 500;
const META = { title: 'Ghi thử' };

// ------------------------------------------------------------------------------------------------ lượt ghi

test('note-on lặp khi phím còn mở: nốt cũ đóng ở đó, Dừng đóng các phím còn giữ', () => {
  const r = new TakeRecorder({ startMeasure: 0, latencyMs: 0, originMs: 1000 });
  r.noteOn(60, 0.5, 1000);
  r.noteOn(60, 0.5, 1500); // mất note-off
  r.noteOff(62, 1600); // nhả phím chưa từng nhấn
  r.stop(2000);
  assert.deepEqual(
    r.snapshot().notes.map((n) => [n.on, n.off]),
    [
      [0, 500],
      [500, 1000],
    ],
  );
});

test('nốt đánh lúc đếm vào: mặc định không ghi nhưng đếm được, bật ô lấy đà thì vào ô đếm vào', () => {
  const r = new TakeRecorder({ startMeasure: 0, latencyMs: 0, originMs: 10_000 });
  r.noteOn(67, 0.8, 10_000 - BEAT);
  r.noteOff(67, 10_000 - 20);
  r.noteOn(72, 0.8, 10_000 - 15); // bắt phách 1 hơi sớm
  r.stop(12_000);
  const plain = collectTakes([r.snapshot()], PIANO);
  assert.equal(plain.ignored, 1);
  assert.deepEqual(
    plain.notes.map((n) => n.midi),
    [72],
  );
  const settings = { ...PIANO, pickup: true };
  const pickup = collectTakes([r.snapshot()], settings);
  assert.equal(pickup.ignored, 0);
  const tracks = quantize(pickup.notes, settings, 'sixteenth', takesEnd(pickup));
  assert.deepEqual(
    tracks[0].map((c) => c.start),
    [72, 96],
  );
});

test('bù độ trễ và ghi tiếp từ ô kế: thời gian của lượt sau dời theo số ô đã ghi', () => {
  const r = new TakeRecorder({ startMeasure: 2, latencyMs: 180, originMs: 0 });
  r.noteOn(72, 0.8, BEAT + 180);
  r.noteOff(72, 2 * BEAT + 180);
  const { notes } = collectTakes([r.snapshot()], PIANO);
  assert.deepEqual([notes[0].on, notes[0].off], [9 * BEAT, 10 * BEAT]);
});

test('theo nhịp tay: tempo co giãn vẫn ra đúng phách, tempo lấy theo trung vị', () => {
  const r = new TakeRecorder({ startMeasure: 0, latencyMs: 200, originMs: 0, tapped: true });
  const taps = [3000, 3600, 4250, 4800, 5450]; // quanh 600 ms: 100 BPM
  r.noteOn(60, 0.8, 2990);
  taps.forEach((t) => r.tap(t));
  r.tap(5500); // rung phím: không phải phách mới
  r.noteOff(60, 3590);
  r.noteOn(62, 0.8, 3605);
  r.noteOff(62, 3920);
  r.noteOn(64, 0.8, 3930); // giữa phách 2 và 3
  r.noteOff(64, 4240);
  r.noteOn(65, 0.8, 4255);
  r.stop(6000);
  const take = r.snapshot();
  assert.equal(take.taps.length, 5);
  assert.equal(tempoFromTaps(take.taps, PIANO), 96);
  const all = collectTakes([take], PIANO);
  assert.deepEqual(
    quantize(all.notes, PIANO, 'sixteenth', takesEnd(all))[0].map((c) => [c.start, c.length]),
    [
      [0, 24],
      [24, 12],
      [36, 12],
      [48, 72],
    ],
  );
  assert.equal(warpByTaps(-300, [0, 600, 1200], 500), -250);
  assert.equal(tempoFromTaps([0], PIANO), null);
});

// ------------------------------------------------------------------------------------------------ lượng tử tăng dần

test('LiveQuantizer: mỗi lần cập nhật giống hệt quantize cả bản (ngẫu nhiên, có pedal)', () => {
  PIECES.forEach((piece, p) => {
    for (let run = 0; run < 24; run++) {
      const random = seeded(77 * p + run);
      const settings = { ...PIANO, beats: piece.beats };
      const played = perform(piece, PROFILES[run % 2 ? 'beginner' : 'good'], 120, random);
      const pedal = [];
      if (run % 3 === 0) {
        for (let t = 0; t < 16000; t += 2000)
          pedal.push({ at: t + 100 * random(), down: true }, { at: t + 1700, down: false });
      }
      const grid = run % 4 === 0 ? 'triplet' : run % 4 === 1 ? 'eighth' : piece.grid;
      const live = new LiveQuantizer(settings, grid);
      const end = Math.max(...played.map((n) => n.off)) + 4000;
      for (let now = 100; now < end; now += 430) {
        const notes = played
          .filter((n) => n.on <= now)
          .map((n) => ({ midi: n.midi, on: n.on, off: n.off <= now ? n.off : null }));
        const down = pedal.filter((e) => e.at <= now);
        assert.deepEqual(
          live.update(notes, down, now),
          quantize(notes, settings, grid, now, down),
          `${piece.name} ${run} ${now}`,
        );
      }
    }
  });
});

test('LiveQuantizer: ở ô 200 mỗi lần cập nhật vẫn nhẹ, kể cả dựng phần xem trước', () => {
  const notes = [];
  for (let i = 0; i < 4000; i++) notes.push({ midi: 48 + (i % 37), on: i * 100, off: i * 100 + 90 });
  const live = new LiveQuantizer(PIANO, 'sixteenth');
  let last = 0;
  for (let m = 1; m <= 200; m++) {
    const now = m * 2000;
    const part = notes.filter((n) => n.off <= now);
    const at = performance.now();
    buildMusicXml(live.update(part, [], now), PIANO, META, 1, 6);
    last = m > 190 ? Math.min(last || Infinity, performance.now() - at) : 0;
  }
  console.log(`cập nhật ở ô 190–200: ${last.toFixed(2)} ms`);
  assert.ok(last < 5, `${last} ms`);
});

// ------------------------------------------------------------------------------------------------ từng nốt hai tay

/** Chạy kịch bản: ['on', midi, t], ['off', midi], ['rest'], ['tie']; trả về [start, length, pitches] của từng khuông. */
function steps(script, { lengths = Q, shift = false, entries = [], settings = PIANO } = {}) {
  const input = new StepInput();
  let list = entries;
  for (const [kind, midi, at] of script) {
    if (kind === 'on') list = input.press(list, midi, at, { length: lengths, shift, settings });
    else if (kind === 'off') input.release(midi);
    else if (kind === 'rest') list = input.rest(list, lengths, settings);
    else if (kind === 'tie') list = input.tie(list, lengths);
    else if (kind === 'undo') list = input.undo(list);
  }
  const tracks = stepTracks(list, settings);
  assert.deepEqual(checkMeasures(ScoreDocument.parse(buildMusicXml(tracks, settings, META))), []);
  return { list, tracks, staves: tracks.map((t) => t.map((c) => [c.start, c.length, c.pitches])) };
}

test('từng nốt, ca 1–3: hai tay cùng lúc, lệch 40 ms, hợp âm vắt qua Đô giữa', () => {
  assert.deepEqual(
    steps([
      ['on', 48, 0],
      ['on', 64, 5],
    ]).staves,
    [[[0, Q, [64]]], [[0, Q, [48]]]],
  );
  assert.deepEqual(
    steps([
      ['on', 48, 0],
      ['on', 52, 4],
      ['on', 55, 8],
      ['on', 72, 40],
    ]).staves,
    [[[0, Q, [72]]], [[0, Q, [48, 52, 55]]]],
  );
  assert.deepEqual(
    steps([
      ['on', 55, 0],
      ['on', 59, 3],
      ['on', 62, 6],
    ]).staves,
    [[[0, Q, [62]]], [[0, Q, [55, 59]]]],
  );
});

test('từng nốt, ca 4–5: giữ một tay, tay kia đánh tiếp', () => {
  const melody = [64, 65, 67, 69].flatMap((m, i) => [
    ['on', m, i * 500 + (i ? 0 : 10)],
    ['off', m],
  ]);
  assert.deepEqual(steps([['on', 48, 0], ...melody]).staves, [
    [
      [0, Q, [64]],
      [24, Q, [65]],
      [48, Q, [67]],
      [72, Q, [69]],
    ],
    [[0, 4 * Q, [48]]],
  ]);
  assert.deepEqual(
    steps([
      ['on', 64, 0],
      ['on', 48, 10],
      ['off', 48],
      ['on', 55, 600],
    ]).staves,
    [
      [[0, 2 * Q, [64]]],
      [
        [0, Q, [48]],
        [24, Q, [55]],
      ],
    ],
  );
});

test('từng nốt, ca 6–7: dấu lặng khi đang giữ phím; phím cùng bên sau 200 ms vào hợp âm', () => {
  assert.deepEqual(steps([['on', 48, 0], ['rest']]).staves, [[], [[0, 2 * Q, [48]]]]);
  assert.deepEqual(
    steps([
      ['on', 64, 0],
      ['on', 67, 200],
    ]).staves,
    [[[0, Q, [64, 67]]], []],
  );
  // Nhả rồi mà giữ Shift: vẫn vào hợp âm vừa ghi
  assert.deepEqual(
    steps(
      [
        ['on', 64, 0],
        ['off', 64],
        ['on', 67, 900],
      ],
      { shift: true },
    ).staves[0],
    [[0, Q, [64, 67]]],
  );
});

test('từng nốt, ca 8: nốt giữ qua vạch nhịp tách đen + trắng có dấu nối', () => {
  const entries = [{ length: 3 * Q, staves: ['rest', 'rest'] }];
  const { tracks, staves } = steps(
    [
      ['on', 48, 0],
      ['on', 64, 5],
      ['off', 64],
      ['on', 65, 500],
      ['off', 65],
      ['on', 67, 1000],
    ],
    { entries },
  );
  assert.deepEqual(staves[1], [[72, 3 * Q, [48]]]);
  const doc = ScoreDocument.parse(buildMusicXml(tracks, PIANO, META));
  const bass = doc.notes.filter((n) => n.staff === 2 && n.midi === 48);
  assert.deepEqual(
    bass.map((n) => [n.measureIndex, n.element.getElementsByTagName('type')[0].textContent]),
    [
      [0, 'quarter'],
      [1, 'half'],
    ],
  );
});

test('từng nốt: nối nốt, hoàn tác quên phím đang giữ, đủ chỗ thì dừng, chùm ba ở đầu phách', () => {
  assert.deepEqual(steps([['on', 64, 0], ['off', 64], ['tie'], ['rest'], ['tie']]).staves[0], [[0, 2 * Q, [64]]]);
  assert.deepEqual(steps([['on', 48, 0], ['undo'], ['on', 64, 500]]).staves, [[[0, Q, [64]]], []]);
  const full = new StepInput().press([{ length: 96, staves: ['rest', 'rest'] }], 60, 0, {
    length: Q,
    shift: false,
    settings: PIANO,
    maxUnits: 96,
  });
  assert.equal(full, null);
  const triplet = steps(
    [
      ['on', 48, 0],
      ['on', 64, 5],
      ['off', 64],
      ['on', 65, 300],
      ['off', 65],
      ['on', 67, 600],
    ],
    { lengths: 8 },
  );
  assert.deepEqual(triplet.staves, [
    [
      [0, 8, [64]],
      [8, 8, [65]],
      [16, 8, [67]],
    ],
    [[0, 24, [48]]],
  ]);
  assert.equal(insideTriplet(triplet.list), false);
  assert.equal(insideTriplet(triplet.list.slice(0, 2)), true);
  assert.equal(canStartTriplet(triplet.list, PIANO), true);
  assert.equal(canStartTriplet([], { beats: 6, beatType: 8 }), false);
});

// ------------------------------------------------------------------------------------------------ bản ghi thô

test('bản ghi thô: JSON và .mid đọc lại ra cùng bản nhạc, có ô lấy đà và pedal', () => {
  const r = new TakeRecorder({ startMeasure: 0, latencyMs: 25, originMs: 0 });
  r.noteOn(67, 0.4, -BEAT + 25);
  r.noteOff(67, 20);
  perform(PIECES[0], PROFILES.good, 120, seeded(5))
    .flatMap((n) => [
      [n.on, () => r.noteOn(n.midi, 0.8, n.on + 25)],
      [n.off, () => r.noteOff(n.midi, n.off + 25)],
    ])
    .sort((a, b) => a[0] - b[0])
    .forEach(([, run]) => run());
  r.sustain(true, 300);
  r.sustain(false, 900);
  r.stop(20_000);
  const settings = { ...PIANO, keyFifths: -2, mode: 'MINOR', pickup: true, splitMidi: 64 };
  const raw = { settings, grid: 'triplet', takes: [r.snapshot()] };
  const score = ({ settings: s, grid, takes }) => {
    assert.equal(s.splitMidi, 64);
    const all = collectTakes(takes, s);
    return buildMusicXml(quantize(all.notes, s, grid, takesEnd(all), all.pedal), s, META);
  };
  const expected = score(raw);
  assert.match(expected, /implicit="yes"/);
  assert.equal(score(readRawRecording(new TextEncoder().encode(toJson(raw)))), expected);
  const midi = readRawRecording(toMidiFile(raw));
  assert.equal(midi.grid, 'triplet');
  assert.equal(midi.settings.keyFifths, -2);
  assert.equal(score(midi), expected);
});

test('bản ghi thô: file hỏng bị từ chối, không treo', () => {
  const bytes = (text) => new TextEncoder().encode(text);
  for (const bad of [
    '',
    '{',
    '{"format":"khác"}',
    'MThd',
    '{"format":"scorewise-recording","takes":[{"notes":[{"midi":999}]}]}',
  ]) {
    assert.throws(() => readRawRecording(bytes(bad)), RawRecordingError, bad);
  }
  const good = toMidiFile({
    settings: PIANO,
    grid: 'eighth',
    takes: [{ startMeasure: 0, latencyMs: 0, pedal: [], notes: [{ midi: 60, on: 0, off: 400 }] }],
  });
  for (let cut = 4; cut < good.length; cut++) {
    try {
      fromMidiFile(good.subarray(0, cut));
    } catch (e) {
      assert.ok(e instanceof RawRecordingError, `${cut}: ${e}`);
    }
  }
});

// ------------------------------------------------------------------------------------------------ đồng hồ và hiệu chỉnh

test('performanceTimeAt: theo lúc tiếng ra loa, không cộng trễ hai lần; không có timestamp thì cộng outputLatency', () => {
  const stamp = { contextTime: 9.96, performanceTime: 5000 };
  const ctx = { currentTime: 10, outputLatency: 0.04, getOutputTimestamp: () => stamp };
  assert.ok(Math.abs(performanceTimeAt(ctx, 11, 5000) - 6040) < 1e-6);
  assert.ok(Math.abs(performanceTimeAt({ currentTime: 10, outputLatency: 0.04 }, 11, 5000) - 6040) < 1e-6);
  const zero = { currentTime: 10, getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 }) };
  assert.equal(performanceTimeAt(zero, 11, 5000), 6000);
});

test('hiệu chỉnh: trung vị độ lệch, bỏ qua lần gõ lạc; gõ ít hoặc loạn thì không nhận', () => {
  const clicks = Array.from({ length: 8 }, (_, i) => 1000 + i * CALIBRATION_GAP_MS);
  const random = seeded(3);
  const taps = clicks.map((c) => c + 180 + (random() - 0.5) * 40);
  taps[2] += 250;
  const offset = measureOffset(clicks, taps);
  assert.ok(Math.abs(offset - 180) <= 12, String(offset));
  assert.equal(measureOffset(clicks, taps.slice(0, 4)), null);
  assert.equal(
    measureOffset(
      clicks,
      clicks.map((c, i) => c + (i % 2 ? 350 : -150)),
    ),
    null,
  );
  assert.ok(
    measureOffset(
      clicks,
      clicks.map((c) => c - 30),
    ) === -30,
  );

  // Loa 180 ms chưa bù thì hỏng hẳn, bù bằng số vừa đo thì đúng phách ≥ 95%
  const total = emptyScore();
  PIECES.forEach((piece, p) => {
    const notes = perform(piece, PROFILES.bluetooth, 80, seeded(p + 1));
    const settings = { ...PIANO, beats: piece.beats, tempoBpm: 80 };
    const all = collectTakes([{ startMeasure: 0, latencyMs: offset, notes, pedal: [] }], settings);
    addScore(total, answerOf(piece), notesOfTracks(quantize(all.notes, settings, piece.grid, takesEnd(all))));
  });
  assert.ok(percentages(total).onset >= 95);
});

test('bản ghi thô cũ không có điểm chia, hoặc điểm chia lạ: dùng Đô giữa', () => {
  const raw = { settings: PIANO, grid: 'eighth', takes: [{ startMeasure: 0, latencyMs: 0, pedal: [], notes: [] }] };
  for (const splitMidi of [undefined, 61, 'x']) {
    const json = toJson({ ...raw, settings: { ...PIANO, splitMidi } });
    assert.equal(readRawRecording(new TextEncoder().encode(json)).settings.splitMidi, 60);
  }
});

// ------------------------------------------------------------------------------------------------ nhập riêng từng khuông

/** Dãy một khuông: [trường độ, cao độ | null | 'hold']. */
const lane = (...items) =>
  items.map(([length, p]) => ({
    length,
    staves: [p === null ? 'rest' : p === 'hold' ? 'hold' : { pitches: [p].flat() }],
  }));
const laneTrack = (entries) => stepTracks(entries, { layout: 'TREBLE' })[0];

test('nhập riêng: gộp hai khuông khác nhịp rồi tách lại vẫn cùng bản nhạc', () => {
  const upper = lane([8, 72], [8, 74], [8, 76], [36, 77], [12, null], [24, [76, 79]], [24, 'hold']);
  const lower = lane([12, 48], [12, 55], [48, 52]);
  const joined = joinLanes([upper, lower]);
  assert.deepEqual(stepTracks(joined, PIANO), [laneTrack(upper), laneTrack(lower)]);
  assert.equal(hasTriplets(joined), true);
  const lanes = splitLanes(joined, 2);
  assert.deepEqual(lanes.map(laneTrack), [laneTrack(upper), laneTrack(lower)]);
  assert.deepEqual(
    lanes.map((l) => l.reduce((sum, e) => sum + e.length, 0)),
    [120, 72], // con trỏ khuông dưới đứng ngay sau nốt cuối của nó
  );
  assert.deepEqual(checkMeasures(ScoreDocument.parse(buildMusicXml(lanes.map(laneTrack), PIANO, META))), []);
  assert.deepEqual(joinLanes([[], []]), []);
  assert.deepEqual(splitLanes([], 2), [[], []]);
});

test('nhập riêng: khuông chưa nhập thì con trỏ ở đầu bản; dấu lặng cuối của khuông dài nhất được giữ', () => {
  const right = [
    { length: 24, staves: [{ pitches: [72] }, 'rest'] },
    { length: 24, staves: ['rest', 'rest'] },
  ];
  const [upper, lower] = splitLanes(right, 2);
  assert.equal(upper.length, 2);
  assert.deepEqual(lower, []);
});

test('Ctrl+Shift+↑ / ↓: nốt vừa ghi sang khuông kia, giữ phách và độ dài', () => {
  const both = (...entries) => ({
    separate: false,
    active: 0,
    lanes: [entries.map(([length, ...staves]) => ({ length, staves }))],
  });
  const p = (...pitches) => ({ pitches });
  const chord = (start, length, ...pitches) => ({ start, length, pitches });

  // BUG-015, ca 7: Đô 3 rơi vào khuông dưới được chuyển lên
  const c3 = both([Q, 'rest', p(48)]);
  assert.equal(canMoveToStaff(c3, 0), true);
  assert.equal(canMoveToStaff(c3, 1), false);
  assert.equal(moveToStaff(c3, 1), c3);
  const up = moveToStaff(c3, 0);
  assert.deepEqual(bookTracks(up, PIANO), [[chord(0, Q, 48)], []]);
  assert.deepEqual(bookTracks(moveToStaff(up, 1), PIANO), [[], [chord(0, Q, 48)]]);

  // Cùng phách thì thành hợp âm; nốt đã nối đi cả phần ngân; nốt trước đó ở khuông dưới không bị động tới
  const tied = both([Q, p(72), p(48)], [Q, p(76), p(55)], [Q, 'rest', 'hold']);
  assert.deepEqual(bookTracks(moveToStaff(tied, 0), PIANO), [
    [chord(0, Q, 72), chord(Q, 2 * Q, 55, 76)],
    [chord(0, Q, 48)],
  ]);
  // Khuông trên đã đánh nốt mới thì nốt chuyển lên dừng ở đó
  const under = both([Q, 'rest', p(48)], [Q, p(72), 'hold']);
  assert.deepEqual(bookTracks(moveToStaff(under, 0), PIANO), [[chord(0, Q, 48), chord(Q, Q, 72)], []]);

  // Nhập riêng: chỉ chuyển nốt của khuông đang nhập, con trỏ khuông đó lùi về trước nốt
  const separate = { separate: true, active: 1, lanes: [lane([Q, 72]), lane([Q, 48], [Q, 59])] };
  assert.equal(canMoveToStaff(separate, 1), false);
  const moved = moveToStaff(separate, 0);
  assert.deepEqual(bookTracks(moved, PIANO), [[chord(0, Q, 72), chord(Q, Q, 59)], [chord(0, Q, 48)]]);
  assert.deepEqual([moved.active, moved.lanes[1].length], [1, 1]);

  assert.equal(canMoveToStaff(both(), 0), false);
  assert.equal(canMoveToStaff(both([Q, p(72)]), 1), false); // bản một khuông
});

// ------------------------------------------------------------------------------------------------ khóa nhạc, tên nốt

/** Giai điệu đen đều + hợp âm tròn. */
const song = (melody, chords) => [
  melody.map((p, i) => ({ start: i * 24, length: 24, pitches: [p] })),
  chords.map((pitches, i) => ({ start: i * 96, length: 96, pitches })),
];
const C_SONG = song(
  [64, 65, 67, 64, 62, 64, 65, 62, 59, 62, 67, 65, 64, 62, 60, 60],
  [
    [48, 52, 55],
    [50, 53, 57],
    [43, 47, 50],
    [48, 52, 55],
  ],
);
const A_MINOR_SONG = song(
  [69, 71, 72, 76, 74, 72, 71, 69, 68, 71, 76, 74, 72, 71, 69, 69],
  [
    [45, 48, 52],
    [50, 53, 57],
    [40, 44, 47],
    [45, 48, 52],
  ],
);
const transpose = (tracks, by) => tracks.map((t) => t.map((c) => ({ ...c, pitches: c.pitches.map((p) => p + by) })));

test('gợi ý khóa nhạc: nhận đúng giọng ở cả 12 độ cao, trưởng và thứ', () => {
  const far = { fifths: 7, mode: 'MAJOR' };
  for (let by = -5; by <= 6; by++) {
    for (const [tracks, mode] of [
      [C_SONG, 'MAJOR'],
      [A_MINOR_SONG, 'MINOR'],
    ]) {
      const guess = suggestKey(transpose(tracks, by), by === 1 ? { fifths: 0, mode: 'MAJOR' } : far);
      assert.ok(guess, `${mode} ${by}`);
      assert.equal(guess.mode, mode);
      assert.equal((((guess.fifths * 7 - by) % 12) + 12) % 12, 0, `${mode} ${by}: ${guess.fifths}`);
    }
  }
});

test('gợi ý khóa nhạc: giọng đang chọn đã đúng (kể cả viết trùng âm) hoặc mới vài nốt thì không gợi ý', () => {
  assert.equal(suggestKey(C_SONG, { fifths: 0, mode: 'MAJOR' }), null);
  assert.equal(suggestKey(A_MINOR_SONG, { fifths: 0, mode: 'MINOR' }), null);
  assert.equal(suggestKey(transpose(C_SONG, 1), { fifths: 7, mode: 'MAJOR' }), null); // Đô♯ = Rê♭
  assert.equal(suggestKey([C_SONG[0].slice(0, 5), []], { fifths: 5, mode: 'MAJOR' }), null);
  assert.equal(suggestKey([[], []], { fifths: 0, mode: 'MAJOR' }), null);
});

/** Tên các nốt khuông trên, theo thứ tự. */
const names = (chords, settings = {}) => {
  const track = chords.map((p, i) => ({ start: i * 24, length: 24, pitches: [p].flat() }));
  const xml = buildMusicXml([track], { ...PIANO, layout: 'TREBLE', ...settings }, META);
  return [...xml.matchAll(/<step>(.)<\/step>(?:<alter>(-?1)<\/alter>)?/g)]
    .map(([, step, alter]) => step + (alter === '1' ? '#' : alter === '-1' ? 'b' : ''))
    .join(' ');
};

test('dấu hóa theo hướng đi: đi lên dùng thăng, đi xuống dùng giáng', () => {
  assert.equal(names([60, 61, 62, 63, 64]), 'C C# D D# E');
  assert.equal(names([64, 63, 62, 61, 60]), 'E Eb D Db C');
  assert.equal(names([76, 75, 76, 75, 76]), 'E D# E D# E');
  assert.equal(names([67, 66, 65], { keyFifths: 1 }), 'G F# F'); // nốt trong khóa giữ theo khóa
});

test('dấu hóa trong hợp âm viết thành quãng ba; âm dẫn giọng thứ luôn viết nâng', () => {
  assert.equal(names([[60, 63, 67], 72]), 'C Eb G C');
  assert.equal(names([[64, 68, 71], 60]), 'E G# B C');
  assert.equal(names([69, 68, 67], { mode: 'MINOR' }), 'A G# G');
  assert.equal(names([66, 65, 66], { keyFifths: 3, mode: 'MINOR' }), 'F# E# F#');
});

// ------------------------------------------------------------------------------------------------ điểm chia, lưới mịn

test('đổi điểm chia: cùng phần đã đánh, nốt đổi khuông theo điểm mới', () => {
  const notes = [59, 60, 62].map((midi, i) => ({ midi, on: i * BEAT, off: (i + 1) * BEAT - 10 }));
  const staves = (splitMidi) =>
    quantize(notes, { ...PIANO, splitMidi }, 'sixteenth', 3 * BEAT).map((t) => t.flatMap((c) => c.pitches));
  assert.deepEqual(staves(59), [[59, 60, 62], []]);
  assert.deepEqual(staves(62), [[62], [59, 60]]);
});

test('lưới thô: đoạn nốt ngắn tự mịn hơn, hai nốt liền nhau không dồn thành hợp âm; chỗ khác vẫn theo lưới', () => {
  const unit = BEAT / 24;
  const played = [0, 6, 12, 18, 24, 34, 48].map((at, i, all) => ({
    midi: 72 + i,
    on: at * unit,
    off: (all[i + 1] ?? 72) * unit - 5,
  }));
  const tracks = quantize(played, PIANO, 'eighth', 3 * BEAT);
  assert.deepEqual(
    tracks[0].map((c) => [c.start, c.pitches.length]),
    [0, 6, 12, 18, 24, 36, 48].map((at) => [at, 1]),
  );
  // Hợp âm rải 90 ms mà các phím cùng giữ vẫn là một hợp âm
  const rolled = [60, 64, 67].map((midi, i) => ({ midi, on: 1000 + i * 45, off: 1900 }));
  assert.deepEqual(
    quantize(rolled, PIANO, 'sixteenth', 2000)[0].map((c) => [c.start, c.pitches]),
    [[48, [60, 64, 67]]],
  );
});
