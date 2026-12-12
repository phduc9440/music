/**
 * Bộ xử lý phím của chế độ từng nốt, hai tay trong một lần bấm. "Tay" chỉ là bên của điểm chia ({@link staffOf}). Quy tắc:
 * - phím bấm trong {@link STEP_WINDOW_MS} tính từ phím đầu của bước thì cùng bước, dù ở bên nào;
 * - sau đó, phím mới cùng bên với một phím đang giữ (hoặc đang giữ Shift) thì vào hợp âm của bên đó;
 * - không thì mở bước mới: bên đang giữ phím được kéo dài nốt ('hold'), bên không giữ không bấm là dấu lặng.
 * Nhờ vậy nhập được nốt trắng tay trái dưới hai nốt đen tay phải. Mọi hàm trả về danh sách bước mới, không sửa danh sách cũ.
 *
 * Nhập riêng từng khuông (MuseScore: mỗi khuông một con trỏ) dùng lại đúng bộ xử lý này trên từng dãy một khuông
 * ({@link StepBook}); hai cách nhập đổi qua lại được bằng {@link splitLanes} và {@link joinLanes}.
 */
import {
  measureUnits,
  staffCount,
  staffOf,
  stepLength,
  stepTracks,
  TRIPLET_STEP,
  tripletsAllowed,
  UNITS_PER_QUARTER,
} from './recording';
import type { RecordSettings, StepEntry, StepStaff, Tracks } from './recording';

/** Hai tay bấm lệch nhau không quá khoảng này (ms) vẫn là một bước. */
export const STEP_WINDOW_MS = 80;

/** Đang ở giữa một chùm ba (1/3 hoặc 2/3 phách): nốt kế phải là móc đơn chùm ba cho tới khi đủ phách. */
export const insideTriplet = (entries: readonly StepEntry[]): boolean => {
  const inBeat = stepLength(entries) % UNITS_PER_QUARTER;
  return inBeat === TRIPLET_STEP || inBeat === TRIPLET_STEP * 2;
};

/** Bắt đầu được chùm ba móc đơn ở vị trí hiện tại: nhịp đơn và đang ở đầu một phách. */
export const canStartTriplet = (
  entries: readonly StepEntry[],
  settings: Pick<RecordSettings, 'beats' | 'beatType'>,
): boolean => tripletsAllowed(settings.beats, settings.beatType) && stepLength(entries) % UNITS_PER_QUARTER === 0;

/** Phần đã nhập có chùm ba (khi đó không đổi sang nhịp không chia được chùm ba). */
export const hasTriplets = (entries: readonly StepEntry[]): boolean => {
  let at = 0;
  return entries.some((e) => {
    at += e.length;
    const inBeat = at % UNITS_PER_QUARTER;
    return inBeat === TRIPLET_STEP || inBeat === TRIPLET_STEP * 2;
  });
};

/** Nội dung chế độ từng nốt. */
export interface StepBook {
  /** Nhập riêng từng khuông: `lanes` có mỗi khuông một dãy bước; không thì `lanes[0]` là dãy chung cho hai tay. */
  separate: boolean;
  /** Khuông đang nhập khi `separate`. */
  active: number;
  lanes: StepEntry[][];
}

export const EMPTY_BOOK: StepBook = { separate: false, active: 0, lanes: [[]] };

/** Dãy bước đang nhập. */
export const currentLane = (book: StepBook): StepEntry[] => book.lanes[book.separate ? book.active : 0];

/** Thiết lập cho bộ xử lý phím: nhập riêng thì mọi phím vào khuông đang chọn, không chia tay. */
export const laneSettings = (book: StepBook, settings: RecordSettings): RecordSettings =>
  book.separate ? { ...settings, layout: 'TREBLE' } : settings;

export const bookTracks = (book: StepBook, settings: RecordSettings): Tracks =>
  book.separate
    ? book.lanes.map((lane) => stepTracks(lane, { layout: 'TREBLE' })[0])
    : stepTracks(book.lanes[0], settings);

/** Độ dài phần đã nhập: khuông dài nhất. */
export const bookLength = (book: StepBook): number => Math.max(...book.lanes.map(stepLength));

/**
 * Tách dãy chung thành mỗi khuông một dãy. Dấu lặng ở cuối chỉ là chỗ trống bên dưới tay kia thì bỏ, để con trỏ của
 * khuông đó đứng ngay sau nốt cuối của nó; khuông có nốt cuối cùng giữ nguyên.
 */
export function splitLanes(entries: readonly StepEntry[], staves: number): StepEntry[][] {
  const lanes = Array.from({ length: staves }, (_, s) =>
    entries.map((e): StepEntry => ({ length: e.length, staves: [e.staves[s] ?? 'rest'] })),
  );
  const sounding = lanes.map((lane) => lane.reduce((last, e, i) => (e.staves[0] === 'rest' ? last : i + 1), 0));
  const longest = Math.max(...sounding);
  return lanes.map((lane, s) => (sounding[s] === longest ? lane : lane.slice(0, sounding[s])));
}

/** Gộp các khuông thành dãy chung: cắt bước ở mọi điểm đầu của các khuông, khuông ngắn hơn thêm dấu lặng. */
export function joinLanes(lanes: readonly StepEntry[][]): StepEntry[] {
  const edges = new Set<number>([0]);
  const starts = lanes.map((lane) => {
    const at = new Map<number, StepStaff>();
    let cursor = 0;
    for (const e of lane) {
      at.set(cursor, e.staves[0]);
      cursor += e.length;
      edges.add(cursor);
    }
    at.set(cursor, 'rest');
    return at;
  });
  const points = [...edges].sort((a, b) => a - b);
  const state = lanes.map((): StepStaff => 'rest');
  return points.slice(0, -1).map((point, i) => ({
    length: points[i + 1] - point,
    staves: lanes.map((_, s): StepStaff => {
      const started = starts[s].get(point);
      if (started !== undefined) {
        state[s] = started === 'rest' ? 'rest' : 'hold';
        return started;
      }
      return state[s];
    }),
  }));
}

/** Chỉ số bước chứa hợp âm cuối của khuông; -1 nếu khuông chưa có nốt. */
const lastChordIndex = (entries: readonly StepEntry[], staff: number): number =>
  entries.reduce((last, e, i) => (typeof e.staves[staff] === 'object' ? i : last), -1);

/**
 * Chuyển hợp âm cuối của khuông `from` sang khuông `to`, giữ nguyên phách và độ dài. Khuông kia có nốt ở cùng phách thì
 * thành một hợp âm; đang ngân nốt cũ thì nốt cũ dừng ở đó; có nốt mới trước khi hợp âm này hết thì hợp âm này dừng ở nốt mới.
 */
function moveLastChord(entries: readonly StepEntry[], from: number, to: number): StepEntry[] {
  const first = lastChordIndex(entries, from);
  let holding = true;
  return entries.map((e, i) => {
    const moved = e.staves[from];
    if (i < first || moved === 'rest') return e;
    const there = e.staves[to];
    if (i > first && typeof there === 'object') holding = false;
    let next: StepStaff = there;
    if (typeof moved === 'object') {
      next = { pitches: [...new Set([...(typeof there === 'object' ? there.pitches : []), ...moved.pitches])] };
    } else if (holding) next = 'hold';
    return { ...e, staves: e.staves.map((s, staff) => (staff === from ? 'rest' : staff === to ? next : s)) };
  });
}

/** Chuyển được nốt vừa ghi sang khuông `to`: nốt đó đang ở khuông kia. */
export function canMoveToStaff(book: StepBook, to: number): boolean {
  const from = 1 - to;
  const lane = currentLane(book);
  if (book.separate) return book.active === from && lastChordIndex(lane, 0) >= 0;
  const last = lane[lane.length - 1];
  return last?.staves[from] !== undefined && last.staves[from] !== 'rest' && last.staves[to] !== undefined;
}

/** Chuyển nốt vừa ghi sang khuông `to` (0 = trên), như Ctrl+Shift+↑ / ↓ của MuseScore; không chuyển được thì giữ nguyên. */
export function moveToStaff(book: StepBook, to: number): StepBook {
  if (!canMoveToStaff(book, to)) return book;
  if (!book.separate) return { ...book, lanes: [moveLastChord(book.lanes[0], 1 - to, to)] };
  return { ...book, lanes: splitLanes(moveLastChord(joinLanes(book.lanes), 1 - to, to), 2) };
}

export class StepInput {
  /** Phím đang giữ → bên của nó. */
  private readonly held = new Map<number, number>();
  /** Thời điểm phím đầu của bước hiện tại; null khi bước đã đóng (vừa thêm dấu lặng, hoàn tác, đổi thiết lập). */
  private stepAt: number | null = null;

  /** Quên các phím đang giữ: bước kế không kéo dài hay thêm vào hợp âm của chúng nữa. */
  reset(): void {
    this.held.clear();
    this.stepAt = null;
  }

  /**
   * Nhấn phím.
   * @param length độ dài của bước nếu phím này mở bước mới (đơn vị)
   * @returns danh sách bước mới; null nếu bước mới vượt quá `maxUnits`
   */
  press(
    entries: readonly StepEntry[],
    midi: number,
    at: number,
    options: { length: number; shift: boolean; settings: RecordSettings; maxUnits?: number },
  ): StepEntry[] | null {
    const { settings } = options;
    const staff = staffOf(midi, settings);
    const sameSideHeld = [...this.held.values()].includes(staff);
    const inWindow = this.stepAt !== null && at - this.stepAt <= STEP_WINDOW_MS;
    const last = entries[entries.length - 1];

    if (last && inWindow) {
      this.held.set(midi, staff);
      return addPitch(entries, entries.length - 1, staff, midi);
    }
    if (last && (options.shift || sameSideHeld)) {
      this.held.set(midi, staff);
      return addPitch(entries, chordIndex(entries, staff), staff, midi);
    }

    if (stepLength(entries) + options.length > (options.maxUnits ?? Infinity)) return null;
    const holding = new Set(this.held.values());
    this.held.set(midi, staff);
    this.stepAt = at;
    const staves = Array.from(
      { length: staffCount(settings) },
      (_, s): StepStaff => (s === staff ? { pitches: [midi] } : holding.has(s) ? 'hold' : 'rest'),
    );
    return [...entries, { length: options.length, staves }];
  }

  release(midi: number): void {
    this.held.delete(midi);
  }

  /** Thêm dấu lặng; khuông đang giữ phím thì nốt của nó kéo dài tiếp. */
  rest(entries: readonly StepEntry[], length: number, settings: RecordSettings): StepEntry[] {
    this.stepAt = null;
    const holding = new Set(this.held.values());
    const staves = Array.from(
      { length: staffCount(settings) },
      (_, s): StepStaff => (holding.has(s) ? 'hold' : 'rest'),
    );
    return [...entries, { length, staves }];
  }

  /** Nối: kéo dài mọi nốt của bước cuối thêm một trường độ (phím + của MuseScore). Bước cuối là dấu lặng thì không đổi. */
  tie(entries: readonly StepEntry[], length: number): StepEntry[] {
    const last = entries[entries.length - 1];
    if (!last || last.staves.every((s) => s === 'rest')) return [...entries];
    this.stepAt = null;
    return [...entries, { length, staves: last.staves.map((s): StepStaff => (s === 'rest' ? 'rest' : 'hold')) }];
  }

  /** Bỏ bước cuối. */
  undo(entries: readonly StepEntry[]): StepEntry[] {
    this.reset();
    return entries.slice(0, -1);
  }
}

/** Bước chứa hợp âm đang vang của khuông (lùi qua các bước 'hold'); khuông đang lặng thì là bước cuối. */
function chordIndex(entries: readonly StepEntry[], staff: number): number {
  let i = entries.length - 1;
  while (i > 0 && entries[i].staves[staff] === 'hold') i -= 1;
  return entries[i].staves[staff] === 'rest' ? entries.length - 1 : i;
}

function addPitch(entries: readonly StepEntry[], index: number, staff: number, midi: number): StepEntry[] {
  const entry = entries[index];
  const state = entry.staves[staff];
  const pitches = typeof state === 'object' ? state.pitches : [];
  if (pitches.includes(midi)) return [...entries];
  const staves = entry.staves.map((s, i): StepStaff => (i === staff ? { pitches: [...pitches, midi] } : s));
  return entries.map((e, i) => (i === index ? { ...e, staves } : e));
}

/** Số đơn vị tối đa của chế độ từng nốt. */
export const maxStepUnits = (maxMeasures: number, settings: Pick<RecordSettings, 'beats' | 'beatType'>): number =>
  maxMeasures * measureUnits(settings.beats, settings.beatType);
