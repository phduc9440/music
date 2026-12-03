/**
 * Lượng tử tăng dần khi đang ghi theo nhịp. Gọi {@link quantize} cho cả bản ở mỗi nhịp vẽ thì bản càng dài main thread
 * càng nghẽn; ở đây các ô đã đánh xong được chốt lại, mỗi lần chỉ tính lại phần đuôi. Kết quả luôn giống hệt quantize
 * trên toàn bộ các nốt (có test so sánh).
 */
import {
  beatUnits,
  CHORD_WINDOW_MS,
  measureUnits,
  quantizeWithOnsets,
  staffCount,
  unitMs,
  UNITS_PER_QUARTER,
} from './recording';
import type { OnsetInfo, PedalEvent, PlayedNote, QuantizeGrid, RecordSettings, TimedChord, Tracks } from './recording';

/** Phần chốt của một khuông: bè chính và bè 2 để riêng để nối với phần đuôi theo đúng thứ tự của quantize. */
interface Lanes {
  main: TimedChord[];
  second: TimedChord[];
}

export class LiveQuantizer {
  private readonly settings: RecordSettings;
  private readonly grid: QuantizeGrid;
  private readonly frozen: Lanes[];
  /** Mọi hợp âm bắt đầu trước ô này đã chốt. */
  private frozenMeasures = 0;
  /** Tính lại từ các nốt nhấn sau mốc này (ms) là đủ để phần chưa chốt ra đúng. */
  private contextMs = 0;

  constructor(settings: RecordSettings, grid: QuantizeGrid) {
    this.settings = settings;
    this.grid = grid;
    this.frozen = Array.from({ length: staffCount(settings) }, () => ({ main: [], second: [] }));
  }

  /**
   * Bản nhạc tới lúc này.
   * @param notes mọi nốt đã đánh, xếp theo thời điểm nhấn; nốt đã chốt không được đổi nữa
   * @param stableUntilMs trước mốc này mọi nốt đã đến đủ (mặc định một ô trước `nowMs`)
   */
  update(
    notes: readonly PlayedNote[],
    pedal: readonly PedalEvent[],
    nowMs: number,
    stableUntilMs = nowMs - this.measureMs(),
  ): Tracks {
    const start = this.contextStart(notes);
    const { tracks: tail, onsets } = quantizeWithOnsets(
      start > 0 ? notes.slice(start) : notes,
      this.settings,
      this.grid,
      nowMs,
      pedal,
    );
    const frozenUnits = this.frozenMeasures * measureUnits(this.settings.beats, this.settings.beatType);
    const rest = tail.map((track) => track.filter((c) => c.start >= frozenUnits));
    const tracks = this.frozen.map((lanes, s) => [
      ...lanes.main,
      ...rest[s].filter((c) => !c.voice),
      ...lanes.second,
      ...rest[s].filter((c) => c.voice === 2),
    ]);
    this.freeze(notes, pedal, start, rest, onsets, stableUntilMs);
    return tracks;
  }

  private measureMs(): number {
    return measureUnits(this.settings.beats, this.settings.beatType) * unitMs(this.settings.tempoBpm);
  }

  /**
   * Nốt đầu tiên phải tính lại: từ {@link contextMs}, lùi tiếp tới chỗ chắc chắn là đầu một hợp âm (cách nốt trước hơn
   * khoảng gom hợp âm).
   */
  private contextStart(notes: readonly PlayedNote[]): number {
    if (this.frozenMeasures === 0) return 0;
    const target = this.contextMs;
    let low = 0;
    let high = notes.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (notes[mid].on < target) low = mid + 1;
      else high = mid;
    }
    while (low > 0 && low < notes.length && notes[low].on - notes[low - 1].on <= CHORD_WINDOW_MS) low -= 1;
    return low;
  }

  /** Chốt thêm các ô mà mọi nốt của nó (kể cả phần ngân) đã kết thúc trước mốc ổn định. */
  private freeze(
    notes: readonly PlayedNote[],
    pedal: readonly PedalEvent[],
    contextStart: number,
    rest: Tracks,
    onsets: OnsetInfo[][],
    stableUntilMs: number,
  ): void {
    const perMeasure = measureUnits(this.settings.beats, this.settings.beatType);
    const ms = unitMs(this.settings.tempoBpm);
    let limit = stableUntilMs;
    // Phím còn giữ, hoặc pedal còn giữ: độ dài các nốt từ đó trở đi chưa biết
    for (let i = contextStart; i < notes.length; i++) {
      if (notes[i].off === null) {
        limit = Math.min(limit, notes[i].on);
        break;
      }
    }
    const lastPedal = pedal[pedal.length - 1];
    if (lastPedal?.down) {
      for (let i = contextStart; i < notes.length; i++) {
        if (notes[i].off! >= lastPedal.at) limit = Math.min(limit, notes[i].on);
      }
    }
    // Làm tròn điểm bắt đầu là bài toán nối các nốt kề nhau: nốt sắp đến còn đổi được các nốt trước nó, ngược tới chỗ cắt
    for (const staff of onsets) limit = Math.min(limit, unsettledFrom(staff, limit - UNITS_PER_QUARTER * ms));
    const beat = beatUnits(this.settings.beats, this.settings.beatType);
    let measures = Math.floor((limit / ms - beat) / perMeasure);
    // Nốt của ô được chốt còn ngân quá mốc ổn định thì chờ: nốt kế chưa đến có thể cắt nó
    for (const chord of rest.flat()) {
      if (chord.start + chord.length + beat > limit / ms) {
        measures = Math.min(measures, Math.floor(chord.start / perMeasure));
      }
    }
    if (measures <= this.frozenMeasures) return;
    const until = measures * perMeasure;
    rest.forEach((track, s) => {
      for (const chord of track) {
        if (chord.start >= until) continue;
        (chord.voice === 2 ? this.frozen[s].second : this.frozen[s].main).push(chord);
      }
    });
    this.frozenMeasures = measures;

    // Lần sau bắt đầu từ trước một chỗ cắt của mỗi khuông, trọn phách (lưới liên ba xét cả phách), cách phần chưa chốt hai
    // phách. Khuông chưa có chỗ cắt mới thì giữ mốc cũ
    const quarterMs = UNITS_PER_QUARTER * ms;
    const target = until * ms - 2 * quarterMs;
    let context = target;
    for (const staff of onsets) {
      let i = staff.length - 1;
      while (i >= 0 && !(staff[i].on <= target && staff[i].cut && (i > 1 || contextStart === 0))) i -= 1;
      if (i >= 0) context = Math.min(context, staff[Math.max(0, i - 2)].on);
      else if (staff.some((o) => o.on <= target)) context = Math.min(context, this.contextMs);
    }
    this.contextMs = Math.max(this.contextMs, Math.floor(context / quarterMs) * quarterMs);
  }
}

/** Thời điểm (ms) của lần nhấn đầu tiên còn có thể đổi vị trí khi có thêm nốt sau `stableMs`. */
function unsettledFrom(staff: readonly OnsetInfo[], stableMs: number): number {
  let i = staff.length - 1;
  while (i >= 0 && staff[i].on >= stableMs) i -= 1;
  if (i < 0) return staff[0]?.on ?? Infinity;
  while (i > 0 && !staff[i].cut) i -= 1;
  return staff[i].on;
}
