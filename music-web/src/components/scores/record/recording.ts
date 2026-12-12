/**
 * Lõi của trang "Ghi từ đàn MIDI" (/scores/record): biến các nốt đánh trên đàn thành MusicXML để lưu thành bản nhạc mới.
 *
 * Hai cách ghi, giống MuseScore:
 * - **Theo nhịp** (real-time): đánh tự nhiên theo tiếng gõ nhịp; thời điểm nhấn / nhả phím được làm tròn về lưới
 *   (móc đơn hoặc móc kép) rồi thành trường độ ({@link quantize}); hợp âm rải nhẹ vẫn là một hợp âm, nhả phím sớm không
 *   sinh dấu lặng vụn, pedal vang (CC64) kéo dài nốt.
 * - **Từng nốt** (step-time): chọn trường độ rồi bấm phím; các phím bấm cùng lúc là một hợp âm ({@link stepTracks}).
 *
 * Chia tay ở một nốt cố định cho cả hai cách ({@link staffOf}; mặc định Đô giữa, người dùng đổi được), không đoán theo ngữ
 * cảnh: người chơi biết trước nốt nào ra khuông nào.
 *
 * Cả hai cùng ra {@link Tracks}: mỗi khuông một dãy hợp âm, tính theo đơn vị 1/24 nốt đen (đủ mịn cho cả móc ba lẫn
 * liên ba móc đơn); hợp âm cùng bè không chồng nhau, nốt giữ lâu dưới các nốt đang chạy nằm ở bè 2. Sau đó
 * {@link buildMusicXml} cắt theo ô nhịp, nối dấu luyến qua vạch nhịp, viết chùm ba và chèn dấu lặng. Cấu trúc file giống
 * bản trống của BE (BlankScoreBuilder): part P1, khuông 1 bè 1 (bè 2 là 2), khuông 2 bè 5 (bè 2 là 6), dấu tempo ở ô
 * đầu.
 */
import type { Pitch } from '../../editor/notes/pitch';
import { fitsTriplet, placeOnsets } from './onsetGrid';
import { spellTracks } from './spelling';

/** Số đơn vị trong một nốt đen; cũng là `divisions` của file. 24 chia hết cho cả 8 (móc ba) lẫn 3 (liên ba). */
export const UNITS_PER_QUARTER = 24;

/** Giới hạn của BE (RECORDED_SCORE_TOO_LONG). */
export const MAX_MEASURES = 200;

/** Đô giữa: từ nốt này trở lên vào khuông khóa Sol (tay phải), thấp hơn vào khuông khóa Fa. */
export const DEFAULT_SPLIT_MIDI = 60;
/** Các điểm chia chọn được: phím trắng từ Sol3 tới Sol4. */
export const SPLIT_CHOICES = [55, 57, 59, 60, 62, 64, 65, 67];

export type RecordLayout = 'PIANO' | 'TREBLE';
export type KeyMode = 'MAJOR' | 'MINOR';
/**
 * Lưới làm tròn của chế độ theo nhịp. `triplet`: móc kép, riêng phách nào (trên một khuông) đánh theo liên ba móc đơn
 * thì phách đó làm tròn về liên ba. Nhịp ghép (6/8...) hay ô không chia đều theo nốt đen thì `triplet` như móc kép.
 */
export type QuantizeGrid = 'eighth' | 'sixteenth' | 'triplet';

export interface RecordSettings {
  keyFifths: number;
  mode: KeyMode;
  beats: number;
  beatType: number;
  /** Nốt đen mỗi phút. */
  tempoBpm: number;
  /** PIANO: hai khuông Sol / Fa; TREBLE: một khuông khóa Sol. */
  layout: RecordLayout;
  /** Nốt thấp nhất của khuông trên ở bố cục PIANO. */
  splitMidi: number;
  /** Ô đầu của phần ghi là ô đếm vào, có thể có nốt lấy đà (xem {@link pickupSkip}). */
  pickup?: boolean;
}

/** Một hợp âm (hoặc nốt đơn) trên một khuông: bắt đầu và kéo dài theo đơn vị (1/24 nốt đen). */
export interface TimedChord {
  start: number;
  length: number;
  /** Số MIDI, tăng dần, không trùng. */
  pitches: number[];
  /** 2: bè thứ hai của khuông (nốt giữ lâu trong khi bè chính đánh tiếp, đuôi nốt quay xuống); không có là bè chính. */
  voice?: 2;
}

/** Mỗi khuông một dãy hợp âm xếp theo thời gian; các hợp âm cùng bè không chồng lên nhau. */
export type Tracks = TimedChord[][];

/** Một khuông trong một bước của chế độ từng nốt: nốt mới, kéo dài nốt trước của khuông ('hold'), hoặc dấu lặng. */
export type StepStaff = { pitches: number[] } | 'hold' | 'rest';

/** Một bước của chế độ từng nốt: trường độ và trạng thái từng khuông (khuông thiếu coi như dấu lặng). */
export interface StepEntry {
  length: number;
  staves: StepStaff[];
}

/** Một nốt đã đánh ở chế độ theo nhịp; thời gian (ms) tính từ phách đầu của ô 1, `off` null là phím còn đang giữ. */
export interface PlayedNote {
  midi: number;
  on: number;
  off: number | null;
  /** Lực đánh 0–1 (chỉ để lưu kèm bản ghi thô). */
  velocity?: number;
}

export type DurationType = 'whole' | 'half' | 'quarter' | 'eighth' | '16th' | '32nd';

/** Trường độ chọn ở chế độ từng nốt. */
export interface DurationChoice {
  type: DurationType;
  dotted: boolean;
}

const TYPE_UNITS: Record<DurationType, number> = { whole: 96, half: 48, quarter: 24, eighth: 12, '16th': 6, '32nd': 3 };

export const DURATION_TYPES: DurationType[] = ['whole', 'half', 'quarter', 'eighth', '16th', '32nd'];

/** Độ dài (đơn vị) của một trường độ; nốt móc ba không có chấm dôi (nhỏ hơn móc ba không có trên bảng chọn). */
export const unitsOf = (choice: DurationChoice): number => {
  const base = TYPE_UNITS[choice.type];
  return choice.dotted && choice.type !== '32nd' ? (base * 3) / 2 : base;
};

/** Độ dài một ô nhịp theo đơn vị. */
export const measureUnits = (beats: number, beatType: number): number => (beats * 4 * UNITS_PER_QUARTER) / beatType;

/** Bao nhiêu ms cho một đơn vị ở tempo này. */
export const unitMs = (tempoBpm: number): number => 60000 / tempoBpm / UNITS_PER_QUARTER;

/** Khuông (0 = trên) của một nốt theo cách chia tay. */
export const staffOf = (midi: number, settings: Pick<RecordSettings, 'layout' | 'splitMidi'>): number =>
  settings.layout === 'PIANO' && midi < settings.splitMidi ? 1 : 0;

export const staffCount = (settings: Pick<RecordSettings, 'layout'>): number => (settings.layout === 'PIANO' ? 2 : 1);

const uniqueSorted = (values: number[]): number[] => [...new Set(values)].sort((a, b) => a - b);

/** Các bước của chế độ từng nốt → các khuông; 'hold' cộng độ dài vào nốt ngay trước của khuông đó. */
export function stepTracks(entries: readonly StepEntry[], settings: Pick<RecordSettings, 'layout'>): Tracks {
  const tracks: Tracks = Array.from({ length: staffCount(settings) }, () => []);
  let cursor = 0;
  for (const entry of entries) {
    tracks.forEach((track, staff) => {
      const state = entry.staves[staff] ?? 'rest';
      if (state === 'rest') return;
      if (state === 'hold') {
        const last = track[track.length - 1];
        // Chỉ kéo dài được nốt kết thúc đúng chỗ này; trước đó là dấu lặng thì vẫn là dấu lặng
        if (last && last.start + last.length === cursor) last.length += entry.length;
        return;
      }
      if (state.pitches.length > 0) {
        track.push({ start: cursor, length: entry.length, pitches: uniqueSorted(state.pitches) });
      }
    });
    cursor += entry.length;
  }
  return tracks;
}

/** Tổng độ dài các bước (đơn vị). */
export const stepLength = (entries: readonly StepEntry[]): number => entries.reduce((sum, e) => sum + e.length, 0);

/** Các phím nhấn cách nhau không quá khoảng này (ms) là một hợp âm, kể cả khi rải nhẹ và vắt qua hai ô lưới. */
export const CHORD_WINDOW_MS = 50;

/**
 * Nốt đã giữ từ chừng này khoảng tới nốt kế (hoặc tới đầu phách kế) trở lên thì coi như đánh liền: người chơi luôn nhả
 * phím sớm hơn trường độ viết trên giấy, phần hụt không phải dấu lặng.
 */
export const LEGATO_RATIO = 0.6;

/** Một lần nhấn hoặc nhả pedal vang (CC64), thời gian cùng gốc với {@link PlayedNote}. */
export interface PedalEvent {
  at: number;
  down: boolean;
}

/**
 * Pedal vang: nốt nhả phím lúc đang giữ pedal thì vẫn ngân tới lúc nhả pedal, nhưng dừng khi chính phím đó được đánh lại.
 * Pedal còn giữ thì ngân tới {@code nowMs}.
 */
export function applySustain(notes: readonly PlayedNote[], pedal: readonly PedalEvent[], nowMs: number): PlayedNote[] {
  if (pedal.length === 0) return [...notes];
  const events = [...pedal].sort((a, b) => a.at - b.at);
  /** Số lần nhấn / nhả pedal xảy ra không muộn hơn t (tìm nhị phân). */
  const countUntil = (t: number) => {
    let low = 0;
    let high = events.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (events[mid].at <= t) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const strikes = new Map<number, number[]>();
  for (const n of notes) {
    const list = strikes.get(n.midi);
    if (list) list.push(n.on);
    else strikes.set(n.midi, [n.on]);
  }
  strikes.forEach((list) => list.sort((a, b) => a - b));
  return notes.map((note) => {
    if (note.off === null) return note;
    const i = countUntil(note.off);
    if (i === 0 || !events[i - 1].down) return note;
    let release = nowMs;
    for (let k = i; k < events.length; k++) {
      if (!events[k].down) {
        release = events[k].at;
        break;
      }
    }
    const restrike = strikes.get(note.midi)!.find((on) => on > note.on) ?? Infinity;
    return { ...note, off: Math.max(note.off, Math.min(release, restrike)) };
  });
}

/**
 * Chế độ theo nhịp:
 * 1. áp pedal vang; gom các phím nhấn cách nhau ≤ {@link CHORD_WINDOW_MS} thành một hợp âm (theo lần nhấn đầu, nên hợp
 *    âm rải nhẹ không bị tách sang ô lưới kế bên); chia tay ở điểm chia;
 * 2. làm tròn thời điểm nhấn / nhả về lưới; lưới `triplet` xét từng phách (nốt đen) trên từng khuông: các lần nhấn
 *    trong phách khớp liên ba móc đơn rõ hơn móc kép thì phách đó theo liên ba. Thời điểm nhấn chọn bằng quy hoạch động
 *    ({@link placeOnsets}): chỗ nốt dày hơn lưới tự mịn hơn, hai nốt liền nhau không bị dồn thành hợp âm;
 * 3. hợp âm bị cắt khi hợp âm sau bắt đầu (đánh liền tay hơi chồng nhau vẫn ra các nốt nối tiếp), trừ nốt còn giữ quá
 *    một phách sau đó: nốt ấy sang bè 2 với đủ độ dài (bass giữ dưới giai điệu, nốt ngân dưới các nốt chạy);
 * 4. nốt nhả sớm được kéo tới nốt kế hoặc tới đầu phách kế ({@link LEGATO_RATIO}), không kéo qua khoảng nghỉ từ một phách.
 * @param nowMs thời điểm hiện tại, dùng cho phím còn đang giữ
 * @param pedal các lần nhấn / nhả pedal vang (CC64)
 */
export function quantize(
  notes: readonly PlayedNote[],
  settings: RecordSettings,
  grid: QuantizeGrid,
  nowMs: number,
  pedal: readonly PedalEvent[] = [],
): Tracks {
  return quantizeWithOnsets(notes, settings, grid, nowMs, pedal).tracks;
}

/** Một lần nhấn trên khuông; `cut`: kết quả từ đây về sau không phụ thuộc các lần nhấn trước. */
export interface OnsetInfo {
  on: number;
  cut: boolean;
}

/** Như {@link quantize}, kèm các lần nhấn của từng khuông để bộ lượng tử tăng dần biết chỗ nào đã chắc chắn. */
export function quantizeWithOnsets(
  notes: readonly PlayedNote[],
  settings: RecordSettings,
  grid: QuantizeGrid,
  nowMs: number,
  pedal: readonly PedalEvent[] = [],
): { tracks: Tracks; onsets: OnsetInfo[][] } {
  const ms = unitMs(settings.tempoBpm);
  const baseStep = grid === 'eighth' ? 12 : 6;
  const triplets = grid === 'triplet' && tripletsAllowed(settings.beats, settings.beatType);
  const windowMs = UNITS_PER_QUARTER * ms;
  const staves = staffCount(settings);

  // 1. Hợp âm và tay
  const sustained = applySustain(notes, pedal, nowMs)
    .map((n, i) => ({ ...n, keyUp: notes[i].off ?? nowMs }))
    .sort((a, b) => a.on - b.on || a.midi - b.midi);
  const clusters: (typeof sustained)[] = [];
  for (const note of sustained) {
    const current = clusters[clusters.length - 1];
    if (current && note.on - current[0].on <= CHORD_WINDOW_MS) current.push(note);
    else clusters.push([note]);
  }
  const placed: { on: number; release: number; notes: { midi: number; off: number }[]; staff: number }[] = [];
  for (const cluster of clusters) {
    for (let staff = 0; staff < staves; staff++) {
      const mine = cluster.filter((n) => staffOf(n.midi, settings) === staff);
      if (mine.length === 0) continue;
      placed.push({
        on: cluster[0].on,
        release: Math.max(...mine.map((n) => n.keyUp)),
        staff,
        notes: mine.map((n) => ({ midi: n.midi, off: n.off ?? nowMs })),
      });
    }
  }

  // 2. Lưới của từng phách trên từng khuông
  const tripletWindows = Array.from({ length: staves }, () => new Set<number>());
  if (triplets) {
    const beats = tripletWindows.map(() => new Map<number, number[]>());
    for (const cluster of placed) {
      const pos = cluster.on / ms;
      const window = Math.floor(pos / UNITS_PER_QUARTER);
      const list = beats[cluster.staff].get(window) ?? [];
      list.push(pos - window * UNITS_PER_QUARTER);
      beats[cluster.staff].set(window, list);
    }
    beats.forEach((windows, staff) =>
      windows.forEach((positions, window) => {
        if (fitsTriplet(positions, baseStep, ms)) tripletWindows[staff].add(window);
      }),
    );
  }
  const stepAt = (t: number, staff: number) =>
    tripletWindows[staff].has(Math.floor(t / windowMs)) ? TRIPLET_STEP : baseStep;
  const snap = (t: number, staff: number) => {
    const step = stepAt(t, staff);
    return Math.max(0, Math.round(t / ms / step) * step);
  };

  // 3. Hợp âm theo điểm bắt đầu, rồi tách bè
  const beat = beatUnits(settings.beats, settings.beatType);
  const onsets: OnsetInfo[][] = [];
  const byStaff = Array.from({ length: staves }, (_, staff) => {
    const groups = new Map<number, SnappedNote[]>();
    const mine = placed.filter((c) => c.staff === staff);
    const { starts, cuts } = placeOnsets(
      mine.map((c) => ({ pos: c.on / ms, release: c.release / ms, step: stepAt(c.on, staff) })),
      beat,
      ms,
    );
    onsets.push(mine.map((c, i) => ({ on: c.on, cut: cuts[i] })));
    mine.forEach((cluster, i) => {
      const start = starts[i];
      // Bước của phách chứa điểm bắt đầu đã làm tròn (nhấn sát cuối phách thì điểm bắt đầu sang phách sau)
      let step = tripletWindows[staff].has(Math.floor(start / UNITS_PER_QUARTER)) ? TRIPLET_STEP : baseStep;
      while (step > 3 && step !== TRIPLET_STEP && start % step !== 0) step /= 2; // chỗ này đã dùng lưới mịn hơn
      const group = groups.get(start) ?? [];
      for (const n of cluster.notes) {
        group.push({ midi: n.midi, end: Math.max(start + step, snap(n.off, staff)), on: cluster.on, off: n.off });
      }
      groups.set(start, group);
    });
    return groups;
  });

  const beatMs = beat * ms;
  /** Điểm cuối của một hợp âm: cắt ở hợp âm kế, và nếu chỉ là nhả phím sớm thì kéo tới hợp âm kế / đầu phách kế. */
  const endOf = (chord: SnappedChord, next: SnappedChord | undefined): number => {
    const end = Math.max(...chord.notes.map((n) => n.end));
    if (next && end >= next.start) return next.start;
    const on = Math.min(...chord.notes.map((n) => n.on));
    const off = Math.max(...chord.notes.map((n) => n.off));
    if (next) {
      const nextOn = Math.min(...next.notes.map((n) => n.on));
      if (nextOn - off < beatMs && off - on >= LEGATO_RATIO * (nextOn - on)) return next.start;
    }
    // Tính từ điểm cuối đã làm tròn: nhả đúng phách mà trễ vài ms thì không bị kéo thêm một phách
    const nextBeat = Math.ceil(end / beat);
    const until = Math.min(nextBeat * beat, next?.start ?? Infinity);
    return until > end && off - on >= LEGATO_RATIO * (nextBeat * beatMs - on) ? until : end;
  };
  const tracks = byStaff.map((groups) => {
    const starts = [...groups.keys()].sort((a, b) => a - b);
    const main: SnappedChord[] = [];
    const held: SnappedChord[] = [];
    starts.forEach((start, i) => {
      const next = starts[i + 1];
      const notesHere = groups.get(start)!;
      const long = notesHere.filter((n) => next !== undefined && n.end - next > beat);
      const short = notesHere.filter((n) => !long.includes(n));
      if (short.length > 0) main.push({ start, notes: short });
      if (long.length > 0) held.push({ start, notes: long });
    });
    const lane = (list: SnappedChord[], voice?: 2): TimedChord[] =>
      list.map((chord, i) => {
        const timed: TimedChord = {
          start: chord.start,
          length: endOf(chord, list[i + 1]) - chord.start,
          pitches: uniqueSorted(chord.notes.map((n) => n.midi)),
        };
        return voice ? { ...timed, voice } : timed;
      });
    return [...lane(main), ...lane(held, 2)];
  });
  return { tracks, onsets };
}

/** Nốt đã làm tròn điểm cuối (đơn vị), kèm thời điểm thật (ms). */
interface SnappedNote {
  midi: number;
  end: number;
  on: number;
  off: number;
}

interface SnappedChord {
  start: number;
  notes: SnappedNote[];
}

/** Điểm cuối xa nhất của các khuông (đơn vị). */
export const tracksEnd = (tracks: Tracks): number => Math.max(0, ...tracks.flat().map((c) => c.start + c.length));

/**
 * Ô lấy đà: phần đầu ô 1 không viết ra (đơn vị). Không bật {@link RecordSettings.pickup} thì 0. Bật thì ô 1 là ô đếm
 * vào: viết từ phách có nốt đầu tiên; không đánh nốt nào trong ô đó thì bỏ cả ô.
 */
export function pickupSkip(tracks: Tracks, settings: RecordSettings): number {
  if (!settings.pickup) return 0;
  const length = measureUnits(settings.beats, settings.beatType);
  const first = Math.min(...tracks.flat().map((c) => c.start));
  if (first === Infinity) return 0;
  const beat = beatUnits(settings.beats, settings.beatType);
  return first >= length ? length : Math.floor(first / beat) * beat;
}

/** Số ô cần để chứa hết phần đã ghi (ít nhất 1), tính cả ô đếm vào nếu có lấy đà. */
export const measuresFor = (tracks: Tracks, settings: Pick<RecordSettings, 'beats' | 'beatType'>): number =>
  Math.max(1, Math.ceil(tracksEnd(tracks) / measureUnits(settings.beats, settings.beatType)));

// ------------------------------------------------------------------------------------------------ chia trường độ

interface Piece {
  units: number;
  type: DurationType;
  dots: number;
  /** Nốt trong chùm ba (3 nốt chiếm chỗ 2). */
  tuplet?: boolean;
}

/** Các trường độ ghi được, dài trước ngắn sau. */
const VALUES: Piece[] = [
  { units: 96, type: 'whole', dots: 0 },
  { units: 72, type: 'half', dots: 1 },
  { units: 48, type: 'half', dots: 0 },
  { units: 36, type: 'quarter', dots: 1 },
  { units: 24, type: 'quarter', dots: 0 },
  { units: 18, type: 'eighth', dots: 1 },
  { units: 12, type: 'eighth', dots: 0 },
  { units: 9, type: '16th', dots: 1 },
  { units: 6, type: '16th', dots: 0 },
  { units: 3, type: '32nd', dots: 0 },
];

/** Liên ba móc đơn: ba nốt chiếm chỗ một nốt đen, mỗi nốt 8 đơn vị. */
export const TRIPLET_STEP = UNITS_PER_QUARTER / 3;

/** Trường độ trong chùm ba móc đơn (độ dài thật đã rút ngắn): một móc đơn hoặc một nốt đen (= hai móc đơn của chùm). */
const TRIPLET_VALUES: Piece[] = [
  { units: TRIPLET_STEP * 2, type: 'quarter', dots: 0, tuplet: true },
  { units: TRIPLET_STEP, type: 'eighth', dots: 0, tuplet: true },
];

/** Nhịp ghép (6/8, 9/8, 12/8...): phách là nốt đen chấm dôi. */
const isCompound = (beats: number, beatType: number): boolean => beatType >= 8 && beats % 3 === 0 && beats > 3;

/** Độ dài một phách (đơn vị): nhịp đơn là nốt ở mẫu số, nhịp ghép là ba nốt đó. */
export const beatUnits = (beats: number, beatType: number): number =>
  ((4 * UNITS_PER_QUARTER) / beatType) * (isCompound(beats, beatType) ? 3 : 1);

/** Ô nhịp chia được thành chùm ba theo từng nốt đen: nhịp đơn có độ dài ô là bội của nốt đen (2/4, 3/4, 4/4, 2/2...). */
export const tripletsAllowed = (beats: number, beatType: number): boolean =>
  !isCompound(beats, beatType) && measureUnits(beats, beatType) % UNITS_PER_QUARTER === 0;

/** Vị trí bắt đầu hợp lệ của một trường độ trong phách: nốt thường theo chính nó, nốt chấm dôi theo gấp đôi nốt gốc. */
const alignOf = (piece: Piece): number => (piece.dots ? (piece.units / 3) * 4 : piece.units);

/**
 * Chia một độ dài thành các trường độ ghi được, bắt đầu từ vị trí `pos` trong ô (đơn vị), theo cách viết thường
 * gặp:
 * - Nốt bắt đầu ở đầu phách: được dài trọn số phách (nốt trắng, trắng chấm dôi, tròn), ngắn hơn một phách, hoặc là
 *   nốt chấm dôi bắt đầu đúng nhịp của nó (4/4: đen chấm dôi ở phách 1 hoặc 3, ở phách 2 thì tách đen + móc đơn).
 * - Nốt bắt đầu giữa phách: không vắt qua phách sau (nghịch phách thì tách ra và nối dấu luyến).
 * - Dấu lặng ở nhịp đơn không chấm dôi và bắt đầu đúng nhịp của nó (4/4: lặng đen rồi lặng trắng, không lặng trắng giữa
 *   ô).
 */
export function splitDuration(
  length: number,
  pos: number,
  meter: { beats: number; beatType: number } = { beats: 4, beatType: 4 },
  rest = false,
): Piece[] {
  const beat = beatUnits(meter.beats, meter.beatType);
  const strictRest = rest && !isCompound(meter.beats, meter.beatType);
  const fits = (v: Piece, at: number, remaining: number): boolean => {
    if (v.units > remaining) return false;
    if (strictRest) return v.dots === 0 && at % v.units === 0;
    // Đầu phách: trọn số phách, ngắn hơn một phách, hoặc nốt chấm dôi đặt đúng nhịp của nó (đen chấm dôi ở phách 1, 3)
    if (at % beat === 0) {
      return v.units % beat === 0 || ((v.units < beat || v.dots > 0) && at % alignOf(v) === 0);
    }
    const nextBeat = (Math.floor(at / beat) + 1) * beat;
    return at + v.units <= nextBeat && at % alignOf(v) === 0;
  };
  const pieces: Piece[] = [];
  let remaining = length;
  let at = pos;
  while (remaining > 0) {
    const value = VALUES.find((v) => fits(v, at, remaining)) ?? VALUES[VALUES.length - 1];
    pieces.push(value);
    remaining -= value.units;
    at += value.units;
  }
  return pieces;
}

// ------------------------------------------------------------------------------------------------ MusicXML

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Số bè (bè chính, bè 2) của từng khuông, như bản trống của BE và MuseScore: khuông 1 bè 1 / 2, khuông 2 bè 5 / 6. */
const STAFF_VOICES = [
  [1, 2],
  [5, 6],
];

interface NoteOptions {
  /** null là dấu lặng. */
  pitch: Pitch | null;
  piece: Piece;
  chord: boolean;
  tieStart: boolean;
  tieStop: boolean;
  /** Mở / đóng ngoặc chùm ba ở nốt này. */
  tuplet?: 'start' | 'stop';
  voice: number;
  /** Có hai bè trên khuông trong ô này: bè chính đuôi lên, bè 2 đuôi xuống. */
  stem?: 'up' | 'down';
  staff: number;
  staves: number;
}

const pitchXml = (p: Pitch): string =>
  `<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>`;

/** Một thẻ <note> theo đúng thứ tự phần tử của MusicXML. */
const noteXml = (o: NoteOptions): string => {
  let xml = '<note>';
  if (o.chord) xml += '<chord/>';
  xml += o.pitch === null ? '<rest/>' : pitchXml(o.pitch);
  xml += `<duration>${o.piece.units}</duration>`;
  if (o.tieStop) xml += '<tie type="stop"/>';
  if (o.tieStart) xml += '<tie type="start"/>';
  xml += `<voice>${o.voice}</voice>`;
  xml += `<type>${o.piece.type}</type>`;
  xml += '<dot/>'.repeat(o.piece.dots);
  if (o.piece.tuplet) {
    xml += '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  }
  if (o.stem && o.pitch !== null) xml += `<stem>${o.stem}</stem>`;
  if (o.staves > 1) xml += `<staff>${o.staff + 1}</staff>`;
  const tuplet = o.tuplet && !o.chord;
  if (o.tieStart || o.tieStop || tuplet) {
    xml += '<notations>';
    if (o.tieStop) xml += '<tied type="stop"/>';
    if (o.tieStart) xml += '<tied type="start"/>';
    if (tuplet) xml += o.tuplet === 'start' ? '<tuplet type="start" bracket="yes"/>' : '<tuplet type="stop"/>';
    xml += '</notations>';
  }
  return `${xml}</note>`;
};

/** Một trường độ đã chia, cùng hợp âm (null là dấu lặng) và dấu luyến của nó. */
interface Written {
  pitches: Pitch[] | null;
  piece: Piece;
  tieStart: boolean;
  tieStop: boolean;
  /** Phách (tính từ đầu ô) của chùm ba chứa nốt này. */
  window?: number;
}

/**
 * Các phách (nốt đen, tính từ đầu ô) viết thành chùm ba: có điểm đầu / cuối nốt rơi vào 1/3 hay 2/3 phách. Nốt thường
 * luôn bắt đầu và kết thúc ở bội của nốt móc ba (3 đơn vị), mà 8 và 16 không phải, nên không lẫn được.
 */
function tripletWindowsOf(chords: readonly TimedChord[], measureStart: number, length: number): Set<number> {
  const windows = new Set<number>();
  for (const c of chords) {
    for (const edge of [c.start, c.start + c.length]) {
      const pos = edge - measureStart;
      if (pos <= 0 || pos >= length) continue;
      const inBeat = pos % UNITS_PER_QUARTER;
      if (inBeat !== 0 && inBeat % TRIPLET_STEP === 0) windows.add(Math.floor(pos / UNITS_PER_QUARTER));
    }
  }
  return windows;
}

/** Nội dung một bè của một khuông trong một ô: các nốt / hợp âm (cắt theo ô, nối qua vạch nhịp) và dấu lặng lấp chỗ trống. */
function voiceMeasureXml(
  chords: readonly TimedChord[],
  measureStart: number,
  skip: number,
  length: number,
  settings: RecordSettings,
  spelled: ReadonlyMap<TimedChord, Pitch[]>,
  base: Omit<NoteOptions, 'pitch' | 'piece' | 'chord' | 'tieStart' | 'tieStop'>,
): string {
  const measureEnd = measureStart + length;
  const windows = tripletsAllowed(settings.beats, settings.beatType)
    ? tripletWindowsOf(chords, measureStart, length)
    : new Set<number>();
  const written: Written[] = [];

  /** Chia đoạn [from, to) (vị trí trong ô): phần trong phách chùm ba theo móc đơn chùm ba, phần còn lại như thường. */
  const split = (from: number, to: number, rest: boolean): { piece: Piece; window?: number }[] => {
    const out: { piece: Piece; window?: number }[] = [];
    let at = from;
    while (at < to) {
      const window = Math.floor(at / UNITS_PER_QUARTER);
      if (windows.has(window)) {
        const until = Math.min(to, (window + 1) * UNITS_PER_QUARTER);
        while (at < until) {
          const piece = at % TRIPLET_STEP === 0 ? TRIPLET_VALUES.find((v) => v.units <= until - at) : undefined;
          if (!piece) {
            // Không xảy ra với dữ liệu từ quantize; phòng hờ thì viết phần còn lại như nốt thường
            for (const p of splitDuration(until - at, at, settings, rest)) out.push({ piece: p });
            at = until;
            break;
          }
          out.push({ piece, window });
          at += piece.units;
        }
        continue;
      }
      // Đoạn thường kéo tới phách chùm ba kế tiếp (nếu có)
      let until = to;
      for (let w = window + 1; w * UNITS_PER_QUARTER < to; w++) {
        if (windows.has(w)) {
          until = w * UNITS_PER_QUARTER;
          break;
        }
      }
      for (const piece of splitDuration(until - at, at, settings, rest)) out.push({ piece });
      at = until;
    }
    return out;
  };

  let cursor = skip;
  const rest = (until: number) => {
    for (const { piece, window } of split(cursor, until, true)) {
      written.push({ pitches: null, piece, tieStart: false, tieStop: false, window });
    }
    cursor = until;
  };
  for (const chord of chords) {
    if (chord.start >= measureEnd || chord.start + chord.length <= measureStart) continue;
    const from = Math.max(chord.start, measureStart) - measureStart;
    const to = Math.min(chord.start + chord.length, measureEnd) - measureStart;
    if (from > cursor) rest(from);
    const pieces = split(from, to, false);
    pieces.forEach(({ piece, window }, i) => {
      written.push({
        pitches: spelled.get(chord) ?? [],
        piece,
        tieStop: i > 0 || chord.start < measureStart,
        tieStart: i < pieces.length - 1 || chord.start + chord.length > measureEnd,
        window,
      });
    });
    cursor = to;
  }
  if (cursor < length) rest(length);

  return written
    .map((w, i) => {
      const tuplet =
        w.window === undefined
          ? undefined
          : written[i - 1]?.window !== w.window
            ? 'start'
            : written[i + 1]?.window !== w.window
              ? 'stop'
              : undefined;
      const notes = w.pitches ?? [null];
      return notes
        .map((pitch, k) =>
          noteXml({
            ...base,
            pitch,
            piece: w.piece,
            chord: k > 0,
            tieStart: w.tieStart,
            tieStop: w.tieStop,
            tuplet,
          }),
        )
        .join('');
    })
    .join('');
}

/**
 * Nội dung một khuông trong một ô: bè chính (ô trống là một dấu lặng nguyên ô như bản trống), rồi lùi về đầu ô và viết
 * bè 2 nếu ô này có nốt của bè 2. `skip`: phần đầu ô không viết (ô lấy đà).
 */
function staffMeasureXml(
  track: readonly TimedChord[],
  staff: number,
  measureStart: number,
  skip: number,
  length: number,
  settings: RecordSettings,
  spelled: ReadonlyMap<TimedChord, Pitch[]>,
): string {
  const staves = staffCount(settings);
  const measureEnd = measureStart + length;
  const touches = (c: TimedChord) => c.start < measureEnd && c.start + c.length > measureStart;
  const main = track.filter((c) => !c.voice && touches(c));
  const second = track.filter((c) => c.voice === 2 && touches(c));
  const [mainVoice, secondVoice] = STAFF_VOICES[staff];
  const both = second.length > 0;

  let xml: string;
  if (main.length === 0 && !both) {
    xml =
      `<note><rest measure="yes"/><duration>${length - skip}</duration><voice>${mainVoice}</voice>` +
      `${staves > 1 ? `<staff>${staff + 1}</staff>` : ''}</note>`;
  } else {
    xml = voiceMeasureXml(main, measureStart, skip, length, settings, spelled, {
      voice: mainVoice,
      stem: both ? 'up' : undefined,
      staff,
      staves,
    });
  }
  if (both) {
    xml += `<backup><duration>${length - skip}</duration></backup>`;
    xml += voiceMeasureXml(second, measureStart, skip, length, settings, spelled, {
      voice: secondVoice,
      stem: 'down',
      staff,
      staves,
    });
  }
  return xml;
}

const attributesXml = (settings: RecordSettings): string => {
  const staves = staffCount(settings);
  const clefs =
    staves > 1
      ? '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>'
      : '<clef><sign>G</sign><line>2</line></clef>';
  return (
    `<attributes><divisions>${UNITS_PER_QUARTER}</divisions>` +
    `<key><fifths>${settings.keyFifths}</fifths><mode>${settings.mode.toLowerCase()}</mode></key>` +
    `<time><beats>${settings.beats}</beats><beat-type>${settings.beatType}</beat-type></time>` +
    `${staves > 1 ? `<staves>${staves}</staves>` : ''}${clefs}</attributes>`
  );
};

const tempoXml = (bpm: number): string =>
  '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>' +
  `<per-minute>${bpm}</per-minute></metronome></direction-type><sound tempo="${bpm}"/></direction>`;

/**
 * MusicXML `score-partwise` của phần đã ghi. Luôn có ít nhất `minMeasures` ô (để xem trước có chỗ cho nốt sắp đánh);
 * ô không có nốt là dấu lặng nguyên ô. Ô lấy đà viết `number="0" implicit="yes"` như MuseScore.
 * @param tailMeasures chỉ viết chừng này ô cuối (xem trước lúc đang ghi: không dựng lại cả bản dài)
 */
export function buildMusicXml(
  tracks: Tracks,
  settings: RecordSettings,
  meta: { title: string; composer?: string | null },
  minMeasures = 1,
  tailMeasures = Infinity,
): string {
  const length = measureUnits(settings.beats, settings.beatType);
  const count = Math.max(minMeasures, measuresFor(tracks, settings));
  const staves = staffCount(settings);
  const skip = pickupSkip(tracks, settings);
  const firstWritten = skip >= length ? 1 : 0;
  const first = Math.max(firstWritten, count - tailMeasures);
  const hasPickup = skip > 0 && skip < length;
  // Xếp nốt vào từng ô trước, để không phải dò cả bản cho mỗi ô
  const byMeasure = Array.from({ length: staves }, (_, s) => {
    const measures: TimedChord[][] = Array.from({ length: count }, () => []);
    for (const chord of tracks[s] ?? []) {
      const last = Math.min(count - 1, Math.ceil((chord.start + chord.length) / length) - 1);
      for (let m = Math.max(first, Math.floor(chord.start / length)); m <= last; m++) measures[m].push(chord);
    }
    return measures;
  });
  const spelled = spellTracks(tracks, settings, first * length);
  let body = '';
  for (let m = first; m < Math.max(count, first + 1); m++) {
    const from = m === 0 ? skip : 0;
    const number = m + 1 - (hasPickup ? 1 : firstWritten);
    body += m === 0 && hasPickup ? '<measure number="0" implicit="yes">' : `<measure number="${number}">`;
    if (m === first) body += attributesXml(settings) + tempoXml(settings.tempoBpm);
    for (let s = 0; s < staves; s++) {
      if (s > 0) body += `<backup><duration>${length - from}</duration></backup>`;
      body += staffMeasureXml(byMeasure[s][m] ?? [], s, m * length, from, length, settings, spelled);
    }
    body += '</measure>';
  }
  const title = meta.title.trim();
  const composer = meta.composer?.trim();
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<score-partwise version="4.0">' +
    `<work><work-title>${escapeXml(title)}</work-title></work>` +
    (composer ? `<identification><creator type="composer">${escapeXml(composer)}</creator></identification>` : '') +
    `<part-list><score-part id="P1"><part-name>${staves > 1 ? 'Piano' : 'Melody'}</part-name></score-part></part-list>` +
    `<part id="P1">${body}</part></score-partwise>`
  );
}
