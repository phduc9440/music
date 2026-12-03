/**
 * Hiệu chỉnh độ trễ đàn MIDI: người chơi gõ một phím theo từng tiếng click, độ lệch trung vị là độ trễ của loa (phần trình
 * duyệt không biết) cộng thói quen bấm sớm / muộn. Trừ số này khỏi thời điểm mọi nốt khi ghi theo tiếng gõ nhịp.
 */
export const CALIBRATION_CLICKS = 8;
export const CALIBRATION_GAP_MS = 750;
/** Nhấn sớm hơn tiếng click tối đa chừng này thì tính cho tiếng đó; muộn thì tới sát vùng của tiếng sau. */
const EARLY_MS = 200;
const MIN_TAPS = 5;
/** Các lần gõ tản ra quá mức này (trung vị độ lệch so với trung vị) thì số đo không đáng tin. */
const MAX_SPREAD_MS = 60;

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Độ lệch hợp lệ: −100 (người hay bấm sớm) tới 500 ms (loa không dây rất trễ), số lạ thì 0. */
export const clampMidiOffset = (value: number): number =>
  Number.isFinite(value) ? Math.max(-100, Math.min(500, Math.round(value))) : 0;

/**
 * @param clicks thời điểm tiếng click ra loa (performance.now()), cách đều {@link CALIBRATION_GAP_MS}
 * @param taps thời điểm nhấn phím
 * @returns số ms cần bù; null khi gõ quá ít hoặc quá không đều
 */
export function measureOffset(clicks: readonly number[], taps: readonly number[]): number | null {
  const diffs: number[] = [];
  for (const click of clicks) {
    const inWindow = taps.filter((t) => t >= click - EARLY_MS && t < click - EARLY_MS + CALIBRATION_GAP_MS);
    if (inWindow.length > 0) diffs.push(inWindow[0] - click);
  }
  if (diffs.length < MIN_TAPS) return null;
  const offset = median(diffs);
  if (median(diffs.map((d) => Math.abs(d - offset))) > MAX_SPREAD_MS) return null;
  return clampMidiOffset(offset);
}
