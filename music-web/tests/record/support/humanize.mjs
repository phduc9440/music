/**
 * Bộ mô phỏng người chơi cho trang Ghi từ đàn MIDI: sáu bài có đáp án, mỗi "hồ sơ" là một kiểu người chơi / máy
 * (lệch tay, nhả sớm, loa trễ, main thread bận). Ngẫu nhiên có hạt giống nên chạy lại luôn ra cùng số liệu.
 */

/** Nốt đáp án: cao độ, điểm đầu và độ dài theo nốt đen. Khuông suy từ Đô giữa. */
const note = (midi, start, length) => ({ midi, start, length });

/** Dãy nốt nối tiếp: [cao độ | [hợp âm] | null (lặng), độ dài]. */
const line = (items, from = 0) => {
  let at = from;
  const out = [];
  for (const [pitch, length] of items) {
    for (const midi of pitch === null ? [] : [pitch].flat()) out.push(note(midi, at, length));
    at += length;
  }
  return out;
};
const repeat = (items, times) => Array.from({ length: times }, () => items).flat();

const C = [48, 52, 55];
const G = [47, 50, 55];

export const PIECES = [
  {
    name: 'Giai điệu + hợp âm chặn',
    beats: 4,
    grid: 'sixteenth',
    notes: [
      ...line([
        [64, 1],
        [64, 1],
        [65, 1],
        [67, 1],
        [67, 1],
        [65, 1],
        [64, 1],
        [62, 1],
        [60, 1],
        [60, 1],
        [62, 1],
        [64, 1],
        [64, 1.5],
        [62, 0.5],
        [62, 2],
        [64, 1],
        [64, 1],
        [65, 1],
        [67, 1],
        [67, 1],
        [65, 1],
        [64, 1],
        [62, 1],
        [60, 1],
        [60, 1],
        [62, 1],
        [64, 1],
        [62, 1.5],
        [60, 0.5],
        [60, 2],
      ]),
      ...line([
        [C, 4],
        [G, 4],
        [C, 4],
        [G, 4],
        [C, 4],
        [G, 4],
        [C, 4],
        [G, 2],
        [C, 2],
      ]),
    ],
  },
  {
    name: 'Alberti + chạy móc kép',
    beats: 4,
    grid: 'sixteenth',
    notes: [
      ...line([
        [72, 2],
        [76, 1],
        [79, 1],
        ...[71, 72, 74, 72, 71, 72, 74, 76].map((p) => [p, 0.25]),
        [72, 2],
        [81, 2],
        [79, 1],
        [84, 1],
        ...[79, 77, 76, 77, 79, 77, 76, 74].map((p) => [p, 0.25]),
        [76, 2],
      ]),
      ...line(
        repeat(
          [
            [48, 0.5],
            [55, 0.5],
            [52, 0.5],
            [55, 0.5],
          ],
          8,
        ),
      ),
    ],
  },
  {
    name: 'Bass giữ dưới móc đơn',
    beats: 4,
    grid: 'sixteenth',
    notes: [
      ...line(
        repeat(
          [72, 76, 79, 76, 74, 77, 79, 77].map((p) => [p, 0.5]),
          4,
        ),
      ),
      ...line([
        [48, 4],
        [43, 4],
        [45, 4],
        [48, 4],
      ]),
    ],
  },
  {
    name: 'Liên ba trên nốt đen',
    beats: 4,
    grid: 'triplet',
    notes: [
      ...line(
        repeat(
          [
            [60, 1 / 3],
            [64, 1 / 3],
            [67, 1 / 3],
            [72, 1 / 3],
            [67, 1 / 3],
            [64, 1 / 3],
          ],
          8,
        ),
      ),
      ...line([
        [48, 1],
        [52, 1],
        [55, 1],
        [52, 1],
        [43, 1],
        [47, 1],
        [50, 1],
        [47, 1],
        [45, 1],
        [48, 1],
        [52, 1],
        [48, 1],
        [48, 1],
        [43, 1],
        [48, 2],
      ]),
    ],
  },
  {
    name: 'Valse 3/4',
    beats: 3,
    grid: 'sixteenth',
    notes: [
      ...line([
        [67, 1],
        [72, 1],
        [76, 1],
        [74, 2],
        [72, 1],
        [71, 1],
        [74, 1],
        [79, 1],
        [76, 3],
        [77, 1.5],
        [76, 0.5],
        [74, 1],
        [72, 2],
        [71, 1],
        [69, 1],
        [71, 1],
        [74, 1],
        [72, 3],
      ]),
      ...line(
        [C, G, G, C, [45, 53, 57], C, G, C].flatMap((chord) => [
          [chord[0], 1],
          [chord.slice(1), 1],
          [chord.slice(1), 1],
        ]),
      ),
    ],
  },
  // Ngoài năm bài của plan: có dấu lặng thật, để kiểm việc kéo nốt nhả sớm không nuốt mất dấu lặng
  {
    name: 'Có dấu lặng',
    beats: 4,
    grid: 'sixteenth',
    notes: [
      ...line(
        repeat(
          [
            [67, 1],
            [null, 1],
            [69, 0.5],
            [null, 0.5],
            [71, 1],
            [72, 2],
            [null, 1],
            [71, 0.5],
            [null, 0.5],
          ],
          4,
        ),
      ),
      ...line(
        repeat(
          [
            [48, 0.5],
            [null, 0.5],
            [52, 0.5],
            [null, 0.5],
            [55, 1],
            [null, 1],
            [43, 2],
            [null, 2],
          ],
          4,
        ),
      ),
    ],
  },
];

/** Hồ sơ: lệch lúc nhấn (ms, độ lệch chuẩn), tỉ lệ giữ phím, độ trễ loa chưa bù, main thread bận (chỉ ảnh hưởng máy không có timestamp). */
export const PROFILES = {
  machine: { label: 'Máy, không lệch', jitter: 0, hold: [1, 1] },
  good: { label: 'Người tốt (±15 ms, giữ 90–100%)', jitter: 15, hold: [0.9, 1] },
  beginner: { label: 'Người mới (±30 ms, giữ 70–90%)', jitter: 30, hold: [0.7, 0.9] },
  speaker40: { label: 'Người tốt, loa trễ 40 ms chưa bù', jitter: 15, hold: [0.9, 1], latency: 40 },
  bluetooth: { label: 'Người tốt, loa Bluetooth 180 ms chưa bù', jitter: 15, hold: [0.9, 1], latency: 180 },
  calibrated: { label: 'Loa Bluetooth đã hiệu chỉnh (dư 10 ms)', jitter: 15, hold: [0.9, 1], latency: 10 },
  busy: { label: 'Người tốt, main thread bận', jitter: 15, hold: [0.9, 1], busy: 0.25 },
};

/** Bộ sinh số ngẫu nhiên có hạt giống (mulberry32). */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Một lượt chơi: các nốt đã đánh (ms từ phách 1). Lệch theo phân phối chuẩn, cắt ở 2 lần độ lệch chuẩn. `onDelay` là
 * callback chạy trễ hơn lúc nhấn bao nhiêu (main thread bận); ghi theo timestamp thì không ảnh hưởng.
 */
export function perform(piece, profile, bpm, random) {
  const beat = 60000 / bpm;
  const gauss = () => {
    const z = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    return Math.max(-2, Math.min(2, z));
  };
  const delay = () => (profile.busy && random() < profile.busy ? random() * 150 : 0);
  const played = piece.notes
    .map((n) => {
      const on = n.start * beat + gauss() * profile.jitter + (profile.latency ?? 0);
      const [lo, hi] = profile.hold;
      const off = Math.max(on + 30, on + n.length * beat * (lo + (hi - lo) * random()));
      return { midi: n.midi, on, off, onDelay: delay() };
    })
    .sort((a, b) => a.on - b.on);
  // Đàn thật phải nhả phím rồi mới nhấn lại được phím đó
  const last = new Map();
  for (const n of played) {
    const before = last.get(n.midi);
    if (before && before.off > n.on - 5) before.off = Math.max(before.on + 1, n.on - 5);
    last.set(n.midi, n);
  }
  return played;
}

/** Đáp án của bài theo đơn vị 1/24 nốt đen. */
export const answerOf = (piece) =>
  piece.notes.map((n) => ({
    midi: n.midi,
    start: Math.round(n.start * 24),
    length: Math.round(n.length * 24),
    staff: n.midi >= 60 ? 0 : 1,
  }));
