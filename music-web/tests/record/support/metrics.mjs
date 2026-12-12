/** So bản đã lượng tử với đáp án: F1 theo phách + cao độ, thêm đúng khuông, thêm đúng trường độ (dùng cho test và tools/eval_record.mjs). */

/** Các nốt của Tracks: { midi, start, length, staff } theo đơn vị 1/24 nốt đen. */
export const notesOfTracks = (tracks) =>
  tracks.flatMap((track, staff) =>
    track.flatMap((c) => c.pitches.map((midi) => ({ midi, start: c.start, length: c.length, staff }))),
  );

const matched = (expected, actual, key) => {
  const left = new Map();
  for (const n of actual) left.set(key(n), (left.get(key(n)) ?? 0) + 1);
  let hits = 0;
  for (const n of expected) {
    const k = key(n);
    const count = left.get(k) ?? 0;
    if (count > 0) {
      hits += 1;
      left.set(k, count - 1);
    }
  }
  return hits;
};

const KEYS = {
  onset: (n) => `${n.start}:${n.midi}`,
  staff: (n) => `${n.start}:${n.midi}:${n.staff}`,
  length: (n) => `${n.start}:${n.midi}:${n.staff}:${n.length}`,
};

export const emptyScore = () => ({ expected: 0, actual: 0, onset: 0, staff: 0, length: 0 });

/** Cộng kết quả một lượt vào `total`. */
export function addScore(total, expected, actual) {
  total.expected += expected.length;
  total.actual += actual.length;
  for (const k of Object.keys(KEYS)) total[k] += matched(expected, actual, KEYS[k]);
  return total;
}

/** F1 (%) của từng mức. */
export const percentages = (total) =>
  Object.fromEntries(Object.keys(KEYS).map((k) => [k, (200 * total[k]) / Math.max(1, total.expected + total.actual)]));
