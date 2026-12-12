/**
 * Gợi ý khóa nhạc của phần đã ghi: đếm phần nốt (theo trường độ) nằm trong âm giai của từng giọng, rồi phân biệt các giọng
 * gần nhau (cùng hóa biểu, hay chỉ khác một nốt chưa xuất hiện) bằng hợp âm chủ và nốt trầm ở cuối / đầu bài.
 */
import type { KeyMode, Tracks } from './recording';

export interface KeyGuess {
  fifths: number;
  mode: KeyMode;
}

/** Ít nốt hơn mức này thì chưa đoán. */
export const MIN_KEY_NOTES = 12;
/** Giọng mới phải hơn giọng đang chọn chừng này mới gợi ý. */
const MARGIN = 0.06;
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const TRIAD_WEIGHT = 0.3;
const LAST_BASS_WEIGHT = 0.12;
const FIRST_BASS_WEIGHT = 0.04;
/** Âm dẫn (bậc 7 nâng) của giọng thứ hòa âm: gần như trong giọng. */
const LEADING_WEIGHT = 0.8;

const pitchClass = (n: number): number => ((n % 12) + 12) % 12;
/** Âm chủ (0–11) của khóa có `fifths` dấu hóa. */
export const tonicOf = (fifths: number, mode: KeyMode): number => pitchClass(fifths * 7 + (mode === 'MINOR' ? 9 : 0));

interface Evidence {
  share: number[];
  firstBass: number;
  lastBass: number;
}

const scoreOf = ({ fifths, mode }: KeyGuess, { share, firstBass, lastBass }: Evidence): number => {
  const tonic = tonicOf(fifths, mode);
  const sum = (degrees: number[]) => degrees.reduce((total, d) => total + share[pitchClass(tonic + d)], 0);
  return (
    sum(mode === 'MINOR' ? MINOR : MAJOR) +
    (mode === 'MINOR' ? LEADING_WEIGHT * sum([11]) : 0) +
    TRIAD_WEIGHT * sum(mode === 'MINOR' ? [0, 3, 7] : [0, 4, 7]) +
    (lastBass === tonic ? LAST_BASS_WEIGHT : 0) +
    (firstBass === tonic ? FIRST_BASS_WEIGHT : 0)
  );
};

/** Giọng hợp hơn hẳn giọng đang chọn; null khi ít nốt hoặc giọng đang chọn đã ổn. */
export function suggestKey(tracks: Tracks, current: KeyGuess): KeyGuess | null {
  const chords = tracks.flat();
  if (chords.reduce((count, c) => count + c.pitches.length, 0) < MIN_KEY_NOTES) return null;
  const share: number[] = new Array(12).fill(0);
  let total = 0;
  for (const c of chords) {
    // Nốt ngân dài không được lấn át cả giai điệu
    const weight = Math.min(c.length, 48);
    for (const midi of c.pitches) {
      share[pitchClass(midi)] += weight;
      total += weight;
    }
  }
  const bassAt = (start: number) =>
    pitchClass(Math.min(...chords.filter((c) => c.start === start).flatMap((c) => c.pitches)));
  const starts = chords.map((c) => c.start);
  const evidence: Evidence = {
    share: share.map((v) => v / total),
    firstBass: bassAt(starts.reduce((a, b) => Math.min(a, b))),
    lastBass: bassAt(starts.reduce((a, b) => Math.max(a, b))),
  };

  let best = current;
  let bestScore = scoreOf(current, evidence) + MARGIN;
  // Từ 5 giáng tới 6 thăng: đủ mười hai âm chủ, không gợi ý các khóa trùng âm nhiều dấu hơn
  for (let fifths = -5; fifths <= 6; fifths++) {
    for (const mode of ['MAJOR', 'MINOR'] as const) {
      const score = scoreOf({ fifths, mode }, evidence);
      if (score > bestScore) {
        best = { fifths, mode };
        bestScore = score;
      }
    }
  }
  return best === current ? null : best;
}
