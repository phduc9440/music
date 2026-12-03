/**
 * Làm tròn thời điểm nhấn của một khuông bằng quy hoạch động theo cấp phách, thay cho làm tròn từng nốt một:
 * - mỗi lần nhấn có vài vị trí ứng viên trên lưới; lệch càng xa và vị trí càng yếu trong phách thì càng tốn;
 * - hai lần nhấn khác nhau không được dồn vào cùng một vị trí, trừ khi chúng là một hợp âm rải (phím trước còn giữ);
 * - chỗ nốt dày hơn lưới đã chọn thì được dùng lưới mịn hơn (tới móc ba), chỗ khác vẫn theo lưới đã chọn.
 *
 * Chi phí chỉ nối hai lần nhấn kề nhau, nên dãy được cắt ở chỗ các ứng viên hai bên không chạm nhau và giải từng đoạn độc
 * lập. Bộ lượng tử tăng dần (LiveQuantizer) dựa vào các chỗ cắt này để biết phần nào không đổi nữa.
 */

/** Một lần nhấn (nốt hoặc hợp âm) trên khuông; vị trí theo đơn vị 1/24 nốt đen, tính từ đầu phần ghi. */
export interface Onset {
  pos: number;
  /** Lúc nhả phím cuối cùng của lần nhấn này (chưa kể pedal). */
  release: number;
  /** Bước lưới của phách chứa nó: 12, 6, hoặc 8 (liên ba). */
  step: number;
}

export interface PlacedOnsets {
  /** Vị trí đã làm tròn, không giảm. */
  starts: number[];
  /** cuts[i]: kết quả từ lần nhấn i trở đi không phụ thuộc các lần nhấn trước nó. */
  cuts: boolean[];
}

const QUARTER = 24;
const TRIPLET = QUARTER / 3;
/** Bước mịn nhất: nốt móc ba. */
const FINEST = 3;
/** Lệch tay thường gặp (ms): sai lệch tính theo phân phối chuẩn quanh vị trí đúng. */
const JITTER_MS = 35;
/** Ứng viên xa nhất, theo phần của bước lưới. */
const REACH = 0.75;
/** Hai lần nhấn gần hơn chừng này bước lưới là "dày": được xét lưới mịn gấp đôi. */
const CROWDED = 0.75;
/** Giá của một cấp phách yếu hơn (đầu phách 0, móc đơn 1, móc kép 2, móc ba 3). */
const LEVEL_COST = 0.15;
/** Giá mỗi lần mịn lưới gấp đôi. */
const FINER_COST = 1.5;
/** Giá dồn hai lần nhấn rời nhau vào một vị trí. */
const MERGE_COST = 8;
/** Giá tách hai lần nhấn của một hợp âm rải. */
const SPLIT_COST = 4;
/** Hai lần nhấn cách nhau không quá khoảng này (ms) mà phím trước còn giữ lâu thì có thể là một hợp âm rải. */
const ROLLED_MS = 120;

/** Vị trí yếu trong phách khi so lưới móc kép với liên ba: hai nốt móc kép lẻ loi hiếm hơn hẳn một chùm ba. */
const PATTERN_COST = 0.5;
/** Giá thêm của một phách liên ba: không rõ thì coi là nhịp thường. */
const TRIPLET_COST = 0.5;

interface Candidate {
  at: number;
  cost: number;
}

const levelOf = (at: number, beat: number): number => {
  if (at % beat === 0) return 0;
  if (at % 12 === 0 || at % TRIPLET === 0) return 1;
  return at % 6 === 0 ? 2 : 3;
};

/**
 * Phách (một nốt đen) này hợp liên ba móc đơn hơn lưới thường không.
 * @param positions các lần nhấn trong phách, tính từ đầu phách (đơn vị)
 */
export function fitsTriplet(positions: readonly number[], straightStep: number, unitMs: number): boolean {
  const cost = (step: number) =>
    positions.reduce((total, pos) => {
      let best = Infinity;
      for (const at of [Math.floor(pos / step) * step, Math.ceil(pos / step) * step]) {
        const off = ((at - pos) * unitMs) / JITTER_MS;
        best = Math.min(best, (off * off) / 2 + PATTERN_COST * levelOf(at, QUARTER));
      }
      return total + best;
    }, 0);
  return cost(TRIPLET) + TRIPLET_COST < cost(straightStep);
}

function candidatesOf(onset: Onset, gap: number, beat: number, unitMs: number): Candidate[] {
  const { pos, step } = onset;
  const window = Math.floor(pos / QUARTER) * QUARTER;
  const reach = step * REACH;
  const found = new Map<number, number>();
  const add = (size: number, extra: number) => {
    for (let k = Math.ceil((pos - reach) / size); k * size <= pos + reach; k++) {
      const at = k * size;
      // Không ra ngoài phách của nó: phách kề bên có thể theo lưới khác (liên ba)
      if (at < Math.max(0, window) || at > window + QUARTER || found.has(at)) continue;
      const off = ((at - pos) * unitMs) / JITTER_MS;
      found.set(at, (off * off) / 2 + extra + LEVEL_COST * levelOf(at, beat));
    }
  };
  add(step, 0);
  if (step !== TRIPLET) {
    let size = step;
    for (let extra = FINER_COST; size > FINEST && gap < size * CROWDED; extra += FINER_COST) {
      size /= 2;
      add(size, extra);
    }
  }
  if (found.size === 0) return [{ at: Math.max(0, Math.round(pos / step) * step), cost: 0 }];
  return [...found].map(([at, cost]) => ({ at, cost })).sort((a, b) => a.at - b.at);
}

/** Phím trước còn giữ lâu hơn hẳn khoảng cách hai lần nhấn: hợp âm rải, không phải chạy ngón. */
const isRolled = (a: Onset, b: Onset, unitMs: number): boolean => {
  const gap = b.pos - a.pos;
  return gap * unitMs <= ROLLED_MS && a.release - b.pos > gap * 1.5;
};

/**
 * @param onsets các lần nhấn của một khuông, xếp theo thời gian
 * @param beat độ dài một phách (đơn vị)
 */
export function placeOnsets(onsets: readonly Onset[], beat: number, unitMs: number): PlacedOnsets {
  const candidates = onsets.map((o, i) => {
    const before = i > 0 ? o.pos - onsets[i - 1].pos : Infinity;
    const after = i + 1 < onsets.length ? onsets[i + 1].pos - o.pos : Infinity;
    return candidatesOf(o, Math.min(before, after), beat, unitMs);
  });
  const cuts = candidates.map((list, i) => i === 0 || candidates[i - 1][candidates[i - 1].length - 1].at < list[0].at);
  const starts: number[] = new Array(onsets.length);

  for (let from = 0; from < onsets.length; ) {
    let to = from + 1;
    while (to < onsets.length && !cuts[to]) to += 1;
    // Viterbi trong đoạn [from, to)
    let costs = candidates[from].map((c) => c.cost);
    const back: number[][] = [];
    for (let i = from + 1; i < to; i++) {
      const previous = candidates[i - 1];
      const rolled = isRolled(onsets[i - 1], onsets[i], unitMs);
      const links: number[] = [];
      costs = candidates[i].map((c) => {
        let best = Infinity;
        let link = 0;
        previous.forEach((p, k) => {
          if (p.at > c.at) return;
          const pair = p.at === c.at ? (rolled ? 0 : MERGE_COST) : rolled ? SPLIT_COST : 0;
          if (costs[k] + pair < best) {
            best = costs[k] + pair;
            link = k;
          }
        });
        links.push(link);
        return best + c.cost;
      });
      back.push(links);
    }
    let pick = costs.indexOf(Math.min(...costs));
    for (let i = to - 1; i >= from; i--) {
      starts[i] = candidates[i][pick].at;
      if (i > from) pick = back[i - from - 1][pick];
    }
    from = to;
  }
  return { starts, cuts };
}
