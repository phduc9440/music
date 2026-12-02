/**
 * Lõi của trang "Ghi từ đàn MIDI" (/scores/record): biến các nốt đánh trên đàn thành MusicXML để lưu thành bản nhạc mới.
 *
 * Hai cách ghi, giống MuseScore:
 * - **Theo nhịp** (real-time): đánh tự nhiên theo tiếng gõ nhịp; thời điểm nhấn / nhả phím được làm tròn về lưới
 *   (móc đơn hoặc móc kép) rồi thành trường độ ({@link quantize}).
 * - **Từng nốt** (step-time): chọn trường độ rồi bấm phím; các phím bấm cùng lúc là một hợp âm ({@link stepTracks}).
 *
 * Cả hai cùng ra {@link Tracks}: mỗi khuông một dãy hợp âm không chồng nhau, tính theo đơn vị nốt móc ba (1/32), rồi
 * {@link buildMusicXml} cắt theo ô nhịp, nối dấu luyến qua vạch nhịp và chèn dấu lặng. Cấu trúc file giống bản trống của
 * BE (BlankScoreBuilder): part P1, divisions 8, khuông 1 bè 1, khuông 2 bè 5, dấu tempo ở ô đầu.
 */
import { spellMidi } from '../../editor/notes/pitch';

/** Số đơn vị (nốt móc ba) trong một nốt đen; cũng là `divisions` của file. */
export const UNITS_PER_QUARTER = 8;

/** Giới hạn của BE (RECORDED_SCORE_TOO_LONG). */
export const MAX_MEASURES = 200;

/** Đô giữa: từ nốt này trở lên vào khuông khóa Sol (tay phải), thấp hơn vào khuông khóa Fa. */
export const DEFAULT_SPLIT_MIDI = 60;

export type RecordLayout = 'PIANO' | 'TREBLE';
export type KeyMode = 'MAJOR' | 'MINOR';
/** Lưới làm tròn của chế độ theo nhịp. */
export type QuantizeGrid = 'eighth' | 'sixteenth';

export interface RecordSettings {
  keyFifths: number;
  mode: KeyMode;
  beats: number;
  beatType: number;
  /** Nốt đen mỗi phút. */
  tempoBpm: number;
  /** PIANO: hai khuông Sol / Fa; TREBLE: một khuông khóa Sol. */
  layout: RecordLayout;
  splitMidi: number;
}

/** Một hợp âm (hoặc nốt đơn) trên một khuông: bắt đầu và kéo dài theo đơn vị 1/32. */
export interface TimedChord {
  start: number;
  length: number;
  /** Số MIDI, tăng dần, không trùng. */
  pitches: number[];
}

/** Mỗi khuông một dãy hợp âm xếp theo thời gian, không chồng lên nhau. */
export type Tracks = TimedChord[][];

/** Một bước của chế độ từng nốt; `pitches` rỗng là dấu lặng. */
export interface StepEntry {
  pitches: number[];
  length: number;
}

/** Một nốt đã đánh ở chế độ theo nhịp; thời gian (ms) tính từ phách đầu của ô 1, `off` null là phím còn đang giữ. */
export interface PlayedNote {
  midi: number;
  on: number;
  off: number | null;
}

export type DurationType = 'whole' | 'half' | 'quarter' | 'eighth' | '16th' | '32nd';

/** Trường độ chọn ở chế độ từng nốt. */
export interface DurationChoice {
  type: DurationType;
  dotted: boolean;
}

const TYPE_UNITS: Record<DurationType, number> = { whole: 32, half: 16, quarter: 8, eighth: 4, '16th': 2, '32nd': 1 };

export const DURATION_TYPES: DurationType[] = ['whole', 'half', 'quarter', 'eighth', '16th', '32nd'];

/** Độ dài (1/32) của một trường độ; nốt móc ba không có chấm dôi (không biểu diễn được bằng đơn vị 1/32). */
export const unitsOf = (choice: DurationChoice): number => {
  const base = TYPE_UNITS[choice.type];
  return choice.dotted && base > 1 ? (base * 3) / 2 : base;
};

/** Độ dài một ô nhịp theo đơn vị 1/32. */
export const measureUnits = (beats: number, beatType: number): number => (beats * 32) / beatType;

/** Bao nhiêu ms cho một đơn vị 1/32 ở tempo này. */
export const unitMs = (tempoBpm: number): number => 60000 / tempoBpm / UNITS_PER_QUARTER;

/** Khuông (0 = trên) của một nốt theo cách chia tay. */
export const staffOf = (midi: number, settings: Pick<RecordSettings, 'layout' | 'splitMidi'>): number =>
  settings.layout === 'PIANO' && midi < settings.splitMidi ? 1 : 0;

export const staffCount = (settings: Pick<RecordSettings, 'layout'>): number => (settings.layout === 'PIANO' ? 2 : 1);

const uniqueSorted = (values: number[]): number[] => [...new Set(values)].sort((a, b) => a - b);

/** Các bước của chế độ từng nốt → các khuông: bước có nốt ở cả hai tay thì hai khuông cùng có nốt, khuông kia nghỉ. */
export function stepTracks(entries: readonly StepEntry[], settings: RecordSettings): Tracks {
  const tracks: Tracks = Array.from({ length: staffCount(settings) }, () => []);
  let cursor = 0;
  for (const entry of entries) {
    tracks.forEach((track, staff) => {
      const pitches = uniqueSorted(entry.pitches.filter((m) => staffOf(m, settings) === staff));
      if (pitches.length > 0) track.push({ start: cursor, length: entry.length, pitches });
    });
    cursor += entry.length;
  }
  return tracks;
}

/** Tổng độ dài các bước (1/32). */
export const stepLength = (entries: readonly StepEntry[]): number => entries.reduce((sum, e) => sum + e.length, 0);

/**
 * Chế độ theo nhịp: làm tròn thời điểm nhấn và nhả về lưới, gom các nốt nhấn cùng ô lưới trên cùng khuông thành một hợp
 * âm, rồi cắt hợp âm trước khi hợp âm sau bắt đầu (đánh liền tay hơi chồng nhau vẫn ra các nốt nối tiếp).
 * @param nowMs thời điểm hiện tại, dùng cho phím còn đang giữ
 */
export function quantize(
  notes: readonly PlayedNote[],
  settings: RecordSettings,
  grid: QuantizeGrid,
  nowMs: number,
): Tracks {
  const step = grid === 'eighth' ? 4 : 2;
  const stepMs = unitMs(settings.tempoBpm) * step;
  const snap = (ms: number) => Math.max(0, Math.round(ms / stepMs)) * step;
  const tracks: Tracks = Array.from({ length: staffCount(settings) }, () => []);
  const byStaff = tracks.map(() => new Map<number, { end: number; pitches: number[] }>());

  for (const note of notes) {
    const start = snap(note.on);
    const end = Math.max(start + step, snap(note.off ?? nowMs));
    const groups = byStaff[staffOf(note.midi, settings)];
    const group = groups.get(start);
    if (group) {
      group.end = Math.max(group.end, end);
      group.pitches.push(note.midi);
    } else groups.set(start, { end, pitches: [note.midi] });
  }

  byStaff.forEach((groups, staff) => {
    const starts = [...groups.keys()].sort((a, b) => a - b);
    starts.forEach((start, i) => {
      const group = groups.get(start)!;
      const next = starts[i + 1];
      const end = next === undefined ? group.end : Math.min(group.end, next);
      tracks[staff].push({ start, length: end - start, pitches: uniqueSorted(group.pitches) });
    });
  });
  return tracks;
}

/** Điểm cuối xa nhất của các khuông (1/32). */
export const tracksEnd = (tracks: Tracks): number => Math.max(0, ...tracks.flat().map((c) => c.start + c.length));

/** Số ô cần để chứa hết phần đã ghi (ít nhất 1). */
export const measuresFor = (tracks: Tracks, settings: Pick<RecordSettings, 'beats' | 'beatType'>): number =>
  Math.max(1, Math.ceil(tracksEnd(tracks) / measureUnits(settings.beats, settings.beatType)));

// ------------------------------------------------------------------------------------------------ chia trường độ

interface Piece {
  units: number;
  type: DurationType;
  dots: number;
}

/** Các trường độ ghi được, dài trước ngắn sau. */
const VALUES: Piece[] = [
  { units: 32, type: 'whole', dots: 0 },
  { units: 24, type: 'half', dots: 1 },
  { units: 16, type: 'half', dots: 0 },
  { units: 12, type: 'quarter', dots: 1 },
  { units: 8, type: 'quarter', dots: 0 },
  { units: 6, type: 'eighth', dots: 1 },
  { units: 4, type: 'eighth', dots: 0 },
  { units: 3, type: '16th', dots: 1 },
  { units: 2, type: '16th', dots: 0 },
  { units: 1, type: '32nd', dots: 0 },
];

/** Nhịp ghép (6/8, 9/8, 12/8...): phách là nốt đen chấm dôi. */
const isCompound = (beats: number, beatType: number): boolean => beatType >= 8 && beats % 3 === 0 && beats > 3;

/** Độ dài một phách (1/32): nhịp đơn là nốt ở mẫu số, nhịp ghép là ba nốt đó. */
export const beatUnits = (beats: number, beatType: number): number =>
  (32 / beatType) * (isCompound(beats, beatType) ? 3 : 1);

/** Vị trí bắt đầu hợp lệ của một trường độ trong phách: nốt thường theo chính nó, nốt chấm dôi theo gấp đôi nốt gốc. */
const alignOf = (piece: Piece): number => (piece.dots ? (piece.units / 3) * 4 : piece.units);

/**
 * Chia một độ dài thành các trường độ ghi được, bắt đầu từ vị trí `pos` trong ô (đơn vị 1/32), theo cách viết thường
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

/** Bè của từng khuông, như bản trống của BE (khuông 2 dùng bè 5 giống MuseScore). */
const STAFF_VOICES = [1, 5];

interface NoteOptions {
  midi: number | null;
  piece: Piece;
  chord: boolean;
  tieStart: boolean;
  tieStop: boolean;
  staff: number;
  staves: number;
  fifths: number;
}

const pitchXml = (midi: number, fifths: number): string => {
  const p = spellMidi(midi, fifths, 1);
  return `<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>`;
};

/** Một thẻ <note> theo đúng thứ tự phần tử của MusicXML. */
const noteXml = (o: NoteOptions): string => {
  let xml = '<note>';
  if (o.chord) xml += '<chord/>';
  xml += o.midi === null ? '<rest/>' : pitchXml(o.midi, o.fifths);
  xml += `<duration>${o.piece.units}</duration>`;
  if (o.tieStop) xml += '<tie type="stop"/>';
  if (o.tieStart) xml += '<tie type="start"/>';
  xml += `<voice>${STAFF_VOICES[o.staff]}</voice>`;
  xml += `<type>${o.piece.type}</type>`;
  xml += '<dot/>'.repeat(o.piece.dots);
  if (o.staves > 1) xml += `<staff>${o.staff + 1}</staff>`;
  if (o.tieStart || o.tieStop) {
    xml += '<notations>';
    if (o.tieStop) xml += '<tied type="stop"/>';
    if (o.tieStart) xml += '<tied type="start"/>';
    xml += '</notations>';
  }
  return `${xml}</note>`;
};

/** Nội dung một khuông trong một ô: các nốt / hợp âm (cắt theo ô, nối qua vạch nhịp) và dấu lặng lấp chỗ trống. */
function staffMeasureXml(
  track: readonly TimedChord[],
  staff: number,
  measureStart: number,
  length: number,
  settings: RecordSettings,
): string {
  const staves = staffCount(settings);
  const measureEnd = measureStart + length;
  const inMeasure = track.filter((c) => c.start < measureEnd && c.start + c.length > measureStart);
  if (inMeasure.length === 0) {
    // Ô trống: một dấu lặng nguyên ô như bản trống
    return (
      `<note><rest measure="yes"/><duration>${length}</duration><voice>${STAFF_VOICES[staff]}</voice>` +
      `${staves > 1 ? `<staff>${staff + 1}</staff>` : ''}</note>`
    );
  }

  let xml = '';
  let cursor = measureStart;
  const rest = (until: number) => {
    for (const piece of splitDuration(until - cursor, cursor - measureStart, settings, true)) {
      xml += noteXml({ midi: null, piece, chord: false, tieStart: false, tieStop: false, staff, staves, fifths: 0 });
      cursor += piece.units;
    }
  };
  for (const chord of inMeasure) {
    const from = Math.max(chord.start, measureStart);
    const to = Math.min(chord.start + chord.length, measureEnd);
    if (from > cursor) rest(from);
    const pieces = splitDuration(to - from, from - measureStart, settings);
    pieces.forEach((piece, i) => {
      const tieStop = i > 0 || chord.start < measureStart;
      const tieStart = i < pieces.length - 1 || chord.start + chord.length > measureEnd;
      chord.pitches.forEach((midi, k) => {
        xml += noteXml({
          midi,
          piece,
          chord: k > 0,
          tieStart,
          tieStop,
          staff,
          staves,
          fifths: settings.keyFifths,
        });
      });
    });
    cursor = to;
  }
  if (cursor < measureEnd) rest(measureEnd);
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
 * ô không có nốt là dấu lặng nguyên ô.
 */
export function buildMusicXml(
  tracks: Tracks,
  settings: RecordSettings,
  meta: { title: string; composer?: string | null },
  minMeasures = 1,
): string {
  const length = measureUnits(settings.beats, settings.beatType);
  const count = Math.max(minMeasures, measuresFor(tracks, settings));
  const staves = staffCount(settings);
  let body = '';
  for (let m = 0; m < count; m++) {
    body += `<measure number="${m + 1}">`;
    if (m === 0) body += attributesXml(settings) + tempoXml(settings.tempoBpm);
    for (let s = 0; s < staves; s++) {
      if (s > 0) body += `<backup><duration>${length}</duration></backup>`;
      body += staffMeasureXml(tracks[s] ?? [], s, m * length, length, settings);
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
