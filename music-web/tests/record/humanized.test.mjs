import assert from 'node:assert/strict';
import test from 'node:test';

import { quantize } from '../../src/components/scores/record/recording.ts';
import { collectTakes, TakeRecorder, takesEnd } from '../../src/components/scores/record/takes.ts';
import { answerOf, perform, PIECES, PROFILES, seeded } from './support/humanize.mjs';
import { addScore, emptyScore, notesOfTracks, percentages } from './support/metrics.mjs';

const RUNS = 20;
const ORIGIN = 5000;

/** Một lượt chơi đi qua đúng đường của trang: callback tới theo thứ tự (có thể trễ), thời điểm lấy từ timestamp. */
function record(piece, profile, bpm, seed, grid = piece.grid) {
  const recorder = new TakeRecorder({ startMeasure: 0, latencyMs: 0, originMs: ORIGIN });
  // Hàng đợi MIDI giữ đúng thứ tự nhấn / nhả dù callback chạy trễ; cùng lúc thì nhả trước
  const calls = perform(piece, profile, bpm, seeded(seed)).flatMap((n) => [
    { at: n.on, order: 1, run: () => recorder.noteOn(n.midi, 0.8, ORIGIN + n.on) },
    { at: n.off, order: 0, run: () => recorder.noteOff(n.midi, ORIGIN + n.off) },
  ]);
  calls.sort((a, b) => a.at - b.at || a.order - b.order).forEach((c) => c.run());
  const settings = {
    keyFifths: 0,
    mode: 'MAJOR',
    beats: piece.beats,
    beatType: 4,
    tempoBpm: bpm,
    layout: 'PIANO',
    splitMidi: 60,
  };
  const all = collectTakes([recorder.snapshot()], settings);
  return quantize(all.notes, settings, grid, takesEnd(all), all.pedal);
}

const results = {};
for (const bpm of [80, 120]) {
  for (const [name, profile] of Object.entries(PROFILES)) {
    const total = emptyScore();
    PIECES.forEach((piece, p) => {
      for (let run = 0; run < RUNS; run++) {
        addScore(total, answerOf(piece), notesOfTracks(record(piece, profile, bpm, 1000 * p + run + bpm)));
      }
    });
    results[`${name}@${bpm}`] = { profile: profile.label, bpm, ...percentages(total) };
  }
}

test('mô phỏng người chơi: in bảng độ chính xác', () => {
  const cell = (v) => v.toFixed(1).padStart(6);
  console.log('BPM | đúng phách + cao độ | + đúng khuông | + đúng trường độ | hồ sơ');
  for (const r of Object.values(results)) {
    console.log(
      `${String(r.bpm).padStart(3)} | ${cell(r.onset)} | ${cell(r.staff)} | ${cell(r.length)} | ${r.profile}`,
    );
  }
});

test('chia tay cố định: nốt đúng phách thì luôn đúng khuông', () => {
  for (const r of Object.values(results)) assert.equal(r.staff, r.onset, `${r.profile} @${r.bpm}`);
});

test('ngưỡng độ chính xác (hồi quy)', () => {
  const atLeast = (key, field, min) =>
    assert.ok(results[key][field] >= min, `${key} ${field} = ${results[key][field].toFixed(1)}, cần ≥ ${min}`);
  atLeast('machine@80', 'length', 99);
  atLeast('good@80', 'length', 98);
  atLeast('beginner@80', 'length', 93);
  atLeast('good@120', 'length', 97);
  atLeast('beginner@120', 'length', 88);
  // Loa trễ 180 ms đã hiệu chỉnh; main thread bận không còn ảnh hưởng vì dùng timestamp
  atLeast('calibrated@80', 'onset', 95);
  atLeast('busy@80', 'onset', 98);
  atLeast('busy@80', 'length', 95);
});

/** Trường độ đúng (%) của một bài trên lưới cho trước. */
const lengthScore = (piece, profile, bpm, grid) => {
  const total = emptyScore();
  for (let run = 0; run < RUNS; run++) {
    addScore(total, answerOf(piece), notesOfTracks(record(piece, PROFILES[profile], bpm, 50 + run, grid)));
  }
  return percentages(total).length;
};

test('quy hoạch động theo cấp phách: chọn lưới thô, liên ba của người mới, và lưới liên ba cho bài nhịp thường', () => {
  const [, alberti, , triplets, waltz] = PIECES;
  const atLeast = (min, ...args) => {
    const score = lengthScore(...args);
    assert.ok(score >= min, `${args[0].name} ${args.slice(1).join(' ')}: ${score.toFixed(1)}, cần ≥ ${min}`);
  };
  atLeast(97, alberti, 'good', 80, 'eighth'); // làm tròn từng nốt: 72
  atLeast(95, alberti, 'beginner', 120, 'eighth');
  atLeast(98, triplets, 'good', 120, 'triplet'); // trước: 90
  atLeast(92, triplets, 'beginner', 80, 'triplet'); // trước: 78
  atLeast(98, alberti, 'good', 120, 'triplet');
  atLeast(97, waltz, 'beginner', 120, 'triplet');
});
