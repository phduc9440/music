/**
 * Lượt ghi theo nhịp: giữ nguyên các phím đã đánh (chưa làm tròn) để lượng tử lại được với lưới khác, đổi ô lấy đà, tải
 * bản ghi thô hay đo độ chính xác. {@link TakeRecorder} nhận sự kiện của đàn kèm timestamp lúc nhấn thật, nên callback
 * chạy trễ (main thread bận vẽ bản nhạc) không làm sai nhịp. {@link collectTakes} gộp các lượt thành dãy nốt cho quantize.
 */
import { beatUnits, measureUnits, unitMs, UNITS_PER_QUARTER } from './recording';
import type { PedalEvent, PlayedNote, RecordSettings } from './recording';

/** Nhấn trước phách 1 trong khoảng này (đơn vị, một nốt móc ba) vẫn được ghi vào phách 1. */
export const EARLY_TOLERANCE_UNITS = 3;
/** Hai lần gõ phách gần nhau hơn mức này (ms) là một lần (pedal rung, phím dội). */
const MIN_TAP_GAP_MS = 120;
const MIN_TEMPO = 20;
const MAX_TEMPO = 300;

/** Một lượt ghi; mọi thời gian (ms) tính từ phách 1 của ô ghi đầu tiên, nốt đánh lúc đếm vào có thời gian âm. */
export interface Take {
  /** Ô ghi đầu tiên của lượt (0 là ô đầu bản nhạc, không tính ô lấy đà). */
  startMeasure: number;
  /** Độ trễ đã hiệu chỉnh, trừ khỏi mọi thời điểm. */
  latencyMs: number;
  notes: PlayedNote[];
  pedal: PedalEvent[];
  /** Theo nhịp tay: thời điểm từng phách người chơi gõ (phần tử đầu là phách 1). Không có là theo tiếng gõ nhịp. */
  taps?: number[];
}

export interface TakeOptions {
  startMeasure: number;
  latencyMs: number;
  /** performance.now() ở phách 1 (theo nhịp tay thì gốc là lần gõ đầu tiên, không cần truyền). */
  originMs?: number;
  /** Theo nhịp tay. */
  tapped?: boolean;
}

/** Ghi một lượt. Mọi tham số thời gian là timestamp cùng đồng hồ với performance.now(). */
export class TakeRecorder {
  private readonly options: TakeOptions;
  private originMs: number;
  private readonly notes: PlayedNote[] = [];
  private readonly pedal: PedalEvent[] = [];
  private readonly taps: number[] = [];
  /** Phím đang giữ → vị trí trong `notes`. */
  private readonly open = new Map<number, number>();

  constructor(options: TakeOptions) {
    this.options = options;
    this.originMs = options.originMs ?? 0;
  }

  /** Chỉnh mốc phách 1 (đồng hồ âm thanh ổn định dần trong lúc đếm vào). */
  setOrigin(originMs: number): void {
    this.originMs = originMs;
  }

  get origin(): number {
    return this.options.tapped ? (this.taps[0] ?? this.originMs) : this.originMs;
  }

  get tapCount(): number {
    return this.taps.length;
  }

  noteOn(midi: number, velocity: number, at: number): void {
    // Đàn gửi note-on lặp hoặc mất note-off: nốt trước của phím này kết thúc ở đây, không kéo tới lúc Dừng
    this.noteOff(midi, at);
    this.open.set(midi, this.notes.length);
    this.notes.push({ midi, on: at, off: null, velocity });
  }

  noteOff(midi: number, at: number): void {
    const index = this.open.get(midi);
    if (index === undefined) return;
    this.open.delete(midi);
    this.notes[index] = { ...this.notes[index], off: Math.max(this.notes[index].on, at) };
  }

  /** Pedal vang: bỏ qua lần gửi lặp cùng trạng thái. */
  sustain(down: boolean, at: number): void {
    const wasDown = this.pedal.length > 0 && this.pedal[this.pedal.length - 1].down;
    if (wasDown !== down) this.pedal.push({ at, down });
  }

  /** Theo nhịp tay: người chơi gõ một phách. */
  tap(at: number): void {
    const last = this.taps[this.taps.length - 1];
    if (last === undefined || at - last >= MIN_TAP_GAP_MS) this.taps.push(at);
  }

  /** Dừng: phím và pedal còn giữ coi như nhả lúc này. */
  stop(at: number): void {
    for (const midi of [...this.open.keys()]) this.noteOff(midi, at);
    if (this.pedal.length > 0) this.sustain(false, at);
  }

  snapshot(): Take {
    const origin = this.origin;
    const take: Take = {
      startMeasure: this.options.startMeasure,
      latencyMs: this.options.latencyMs,
      notes: this.notes.map((n) => ({ ...n, on: n.on - origin, off: n.off === null ? null : n.off - origin })),
      pedal: this.pedal.map((e) => ({ ...e, at: e.at - origin })),
    };
    if (this.options.tapped) take.taps = this.taps.map((t) => t - origin);
    return take;
  }
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Tempo (nốt đen mỗi phút) theo các phách đã gõ; null khi chưa đủ hai phách. */
export function tempoFromTaps(
  taps: readonly number[],
  meter: Pick<RecordSettings, 'beats' | 'beatType'>,
): number | null {
  if (taps.length < 2) return null;
  const beatMs = median(taps.slice(1).map((t, i) => t - taps[i]));
  const bpm = Math.round((60000 / beatMs) * (beatUnits(meter.beats, meter.beatType) / UNITS_PER_QUARTER));
  return Math.max(MIN_TEMPO, Math.min(MAX_TEMPO, bpm));
}

/**
 * Nắn thời gian theo các phách đã gõ: phách thứ k rơi đúng k × `beatMs`, giữa hai phách chia đều; trước phách đầu và sau
 * phách cuối theo khoảng cách của hai phách kề bên.
 */
export function warpByTaps(t: number, taps: readonly number[], beatMs: number): number {
  if (taps.length === 0) return t;
  if (taps.length === 1) return t - taps[0];
  let low = 0;
  let high = taps.length - 2;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (taps[mid] <= t) low = mid;
    else high = mid - 1;
  }
  return (low + (t - taps[low]) / (taps[low + 1] - taps[low])) * beatMs;
}

export interface CollectedTakes {
  notes: PlayedNote[];
  pedal: PedalEvent[];
  /** Số nốt đánh trong lúc đếm vào không được ghi (chưa bật ô lấy đà, hoặc là lượt ghi tiếp). */
  ignored: number;
}

/** Vị trí (ms từ đầu phần ghi) của một thời điểm trong lượt ghi: bù độ trễ, nắn theo phách gõ tay, dời theo ô bắt đầu. */
export function takeTime(take: Take, t: number, settings: RecordSettings): number {
  const ms = unitMs(settings.tempoBpm);
  const measureMs = measureUnits(settings.beats, settings.beatType) * ms;
  // Theo nhịp tay thì phách và nốt cùng do người chơi đánh, không bám tiếng loa nên không có độ trễ để bù
  const local = take.taps
    ? warpByTaps(t, take.taps, beatUnits(settings.beats, settings.beatType) * ms)
    : t - take.latencyMs;
  return local + (take.startMeasure + (settings.pickup ? 1 : 0)) * measureMs;
}

/** Gộp các lượt ghi thành dãy nốt xếp theo thời gian cho quantize. Có ô lấy đà thì ô 1 là ô đếm vào của lượt đầu. */
export function collectTakes(takes: readonly Take[], settings: RecordSettings): CollectedTakes {
  const ms = unitMs(settings.tempoBpm);
  const measureMs = measureUnits(settings.beats, settings.beatType) * ms;
  const notes: PlayedNote[] = [];
  const pedal: PedalEvent[] = [];
  let ignored = 0;
  takes.forEach((take, index) => {
    if (take.taps?.length === 0) return; // chưa gõ phách nào: chưa biết nốt ở đâu
    const firstMeasureAt = (take.startMeasure + (settings.pickup ? 1 : 0)) * measureMs;
    const earliest = firstMeasureAt - EARLY_TOLERANCE_UNITS * ms - (settings.pickup && index === 0 ? measureMs : 0);
    for (const note of take.notes) {
      const on = takeTime(take, note.on, settings);
      if (on < earliest) {
        ignored += 1;
        continue;
      }
      notes.push({ ...note, on, off: note.off === null ? null : Math.max(on, takeTime(take, note.off, settings)) });
    }
    for (const event of take.pedal) pedal.push({ ...event, at: takeTime(take, event.at, settings) });
  });
  return { notes: notes.sort((a, b) => a.on - b.on), pedal: pedal.sort((a, b) => a.at - b.at), ignored };
}

/** Lần nhấn / nhả cuối cùng (ms từ đầu phần ghi): "hiện tại" khi đã dừng. */
export const takesEnd = ({ notes, pedal }: Pick<CollectedTakes, 'notes' | 'pedal'>): number =>
  Math.max(
    notes.reduce((max, n) => Math.max(max, n.off ?? n.on), 0),
    pedal.reduce((max, e) => Math.max(max, e.at), 0),
  );
