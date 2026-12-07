/**
 * Bản ghi thô (chưa làm tròn): tải về / mở lại dưới dạng JSON hoặc .mid, để lượng tử lại với lưới khác, phát lại khi không
 * có đàn và đo độ chính xác (tools/eval_record.mjs). File .mid lưu kèm bản nhạc trên máy chủ (ORIGINAL_MIDI).
 */
import { DEFAULT_SPLIT_MIDI, measureUnits, SPLIT_CHOICES, unitMs, UNITS_PER_QUARTER } from './recording';
import type { KeyMode, PedalEvent, PlayedNote, QuantizeGrid, RecordLayout, RecordSettings } from './recording';
import { collectTakes } from './takes';
import type { Take } from './takes';

export interface RawRecording {
  settings: RecordSettings;
  grid: QuantizeGrid;
  takes: Take[];
}

const FORMAT = 'scorewise-recording';
/** 960 tick một nốt đen: ở 120 BPM mỗi tick khoảng 0,5 ms, không làm mất độ chính xác của đàn. */
const TICKS = 960;
const GRIDS: QuantizeGrid[] = ['eighth', 'sixteenth', 'triplet'];
const TIMES = ['2/4', '3/4', '4/4', '6/8'];
/** Tên sự kiện chữ trong file .mid giữ các thiết lập mà MIDI không có chỗ ghi. */
const META_PREFIX = 'scorewise:';

export class RawRecordingError extends Error {}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const tenth = (v: number): number => Math.round(v * 10) / 10;

// ------------------------------------------------------------------------------------------------ JSON

/** JSON của bản ghi thô: mỗi nốt { midi, on, off, velocity } (ms từ phách 1 của lượt ghi). */
export const toJson = ({ settings, grid, takes }: RawRecording): string =>
  JSON.stringify(
    {
      format: FORMAT,
      version: 1,
      settings: {
        keyFifths: settings.keyFifths,
        mode: settings.mode,
        beats: settings.beats,
        beatType: settings.beatType,
        tempoBpm: settings.tempoBpm,
        layout: settings.layout,
        splitMidi: settings.splitMidi,
        pickup: Boolean(settings.pickup),
      },
      grid,
      takes: takes.map((t) => ({
        ...t,
        notes: t.notes.map((n) => ({
          midi: n.midi,
          on: tenth(n.on),
          off: n.off === null ? null : tenth(n.off),
          velocity: Math.round((n.velocity ?? 0.8) * 127) / 127,
        })),
        pedal: t.pedal.map((e) => ({ at: tenth(e.at), down: e.down })),
        ...(t.taps ? { taps: t.taps.map(tenth) } : {}),
      })),
    },
    null,
    1,
  );

const readNotes = (value: unknown): PlayedNote[] => {
  if (!Array.isArray(value)) throw new RawRecordingError('notes');
  return value.map((n: Partial<PlayedNote> | null) => {
    const ok = n && Number.isInteger(n.midi) && n.midi! >= 0 && n.midi! <= 127 && isNumber(n.on) && isNumber(n.off);
    if (!ok) throw new RawRecordingError('note');
    return {
      midi: n.midi!,
      on: n.on!,
      off: Math.max(n.on!, n.off!),
      velocity: isNumber(n.velocity) ? Math.max(0, Math.min(1, n.velocity)) : 0.8,
    };
  });
};

const readPedal = (value: unknown): PedalEvent[] =>
  Array.isArray(value)
    ? value.filter((e) => e && isNumber(e.at)).map((e) => ({ at: e.at as number, down: Boolean(e.down) }))
    : [];

const readSettings = (value: unknown): RawRecording['settings'] => {
  const s = (value ?? {}) as Partial<RecordSettings>;
  const timeOk =
    TIMES.includes(`${s.beats}/${s.beatType}`) ||
    (Number.isInteger(s.beats) && s.beats! >= 1 && s.beats! <= 12 && [2, 4, 8, 16].includes(s.beatType ?? 0));
  return {
    keyFifths: Number.isInteger(s.keyFifths) && Math.abs(s.keyFifths!) <= 7 ? s.keyFifths! : 0,
    mode: s.mode === 'MINOR' ? 'MINOR' : 'MAJOR',
    beats: timeOk ? s.beats! : 4,
    beatType: timeOk ? s.beatType! : 4,
    tempoBpm: isNumber(s.tempoBpm) ? Math.max(20, Math.min(300, Math.round(s.tempoBpm))) : 90,
    layout: s.layout === 'TREBLE' ? 'TREBLE' : 'PIANO',
    // Bản ghi cũ chưa có điểm chia: Đô giữa
    splitMidi: SPLIT_CHOICES.includes(s.splitMidi!) ? s.splitMidi! : DEFAULT_SPLIT_MIDI,
    pickup: Boolean(s.pickup),
  };
};

/** Đọc JSON đã tải về; file lạ thì ném {@link RawRecordingError}. */
export function fromJson(text: string): RawRecording {
  let data: { format?: unknown; settings?: unknown; grid?: unknown; takes?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    throw new RawRecordingError('json');
  }
  if (data?.format !== FORMAT || !Array.isArray(data.takes) || data.takes.length === 0) {
    throw new RawRecordingError('format');
  }
  return {
    settings: readSettings(data.settings),
    grid: GRIDS.includes(data.grid as QuantizeGrid) ? (data.grid as QuantizeGrid) : 'sixteenth',
    takes: data.takes.map((t: Partial<Take> | null) => ({
      startMeasure: Number.isInteger(t?.startMeasure) && t!.startMeasure! >= 0 ? t!.startMeasure! : 0,
      latencyMs: isNumber(t?.latencyMs) ? t!.latencyMs! : 0,
      notes: readNotes(t?.notes),
      pedal: readPedal(t?.pedal),
      ...(Array.isArray(t?.taps) ? { taps: t.taps.filter(isNumber) } : {}),
    })),
  };
}

// ------------------------------------------------------------------------------------------------ MIDI

const varLength = (value: number): number[] => {
  const bytes = [value & 0x7f];
  for (let rest = value >>> 7; rest > 0; rest >>>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
};
const uint32 = (v: number): number[] => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

/**
 * File .mid (format 0) của phần đã đánh, đã bù độ trễ, chưa làm tròn về lưới. Nốt bắt đầu đúng chỗ người chơi nhấn; ô đếm
 * vào (nếu có lấy đà) là ô đầu của file.
 */
export function toMidiFile({ settings, grid, takes }: RawRecording): Uint8Array<ArrayBuffer> {
  const { notes, pedal } = collectTakes(takes, settings);
  const tickMs = (unitMs(settings.tempoBpm) * UNITS_PER_QUARTER) / TICKS;
  const tick = (ms: number) => Math.max(0, Math.round(ms / tickMs));
  /** order: cùng tick thì nhả phím trước, rồi pedal, rồi nhấn. */
  const events: { at: number; order: number; bytes: number[] }[] = [];
  for (const n of notes) {
    const on = tick(n.on);
    const off = Math.max(on + 1, tick(n.off ?? n.on));
    const velocity = Math.max(1, Math.min(127, Math.round((n.velocity ?? 0.8) * 127)));
    events.push({ at: on, order: 2, bytes: [0x90, n.midi, velocity] });
    events.push({ at: off, order: 0, bytes: [0x80, n.midi, 0] });
  }
  for (const e of pedal) events.push({ at: tick(e.at), order: 1, bytes: [0xb0, 64, e.down ? 127 : 0] });
  events.sort((a, b) => a.at - b.at || a.order - b.order);

  const { layout, splitMidi, pickup } = settings;
  const text = ascii(META_PREFIX + JSON.stringify({ grid, layout, splitMidi, pickup: Boolean(pickup) }));
  const usPerQuarter = Math.round(60000000 / settings.tempoBpm);
  const track: number[] = [
    ...[0, 0xff, 0x01, ...varLength(text.length), ...text],
    ...[0, 0xff, 0x51, 3, ...uint32(usPerQuarter).slice(1)],
    ...[0, 0xff, 0x58, 4, settings.beats, Math.log2(settings.beatType), 24, 8],
    ...[0, 0xff, 0x59, 2, settings.keyFifths & 0xff, settings.mode === 'MINOR' ? 1 : 0],
  ];
  let at = 0;
  for (const e of events) {
    for (const b of varLength(e.at - at)) track.push(b);
    for (const b of e.bytes) track.push(b);
    at = e.at;
  }
  track.push(0, 0xff, 0x2f, 0);
  return new Uint8Array([
    ...ascii('MThd'),
    ...uint32(6),
    ...[0, 0, 0, 1, TICKS >> 8, TICKS & 0xff],
    ...ascii('MTrk'),
    ...uint32(track.length),
    ...track,
  ]);
}

/**
 * Đọc .mid (của trang này hay phần mềm khác) thành một lượt ghi. Thời gian quy về tempo đầu file theo phách, nên file đổi
 * tempo giữa chừng vẫn đúng ô nhịp. Kênh 10 (trống) bị bỏ. Không đọc được thì ném {@link RawRecordingError}.
 */
export function fromMidiFile(bytes: Uint8Array): RawRecording {
  const fail = (): never => {
    throw new RawRecordingError('midi');
  };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 14 || tag(0) !== 'MThd') fail();
  const division = view.getUint16(12);
  if (division === 0 || division & 0x8000) fail(); // SMPTE: không có phách để làm tròn

  let usPerQuarter = 500000;
  let tempoAt = Infinity;
  const meta: Partial<RecordSettings> & { grid?: QuantizeGrid } = {};
  const raw: { midi: number; on: number; off: number; velocity: number }[] = [];
  const pedalTicks: { at: number; down: boolean }[] = [];

  let pos = 8 + view.getUint32(4);
  while (pos + 8 <= bytes.length) {
    const end = Math.min(bytes.length, pos + 8 + view.getUint32(pos + 4));
    const isTrack = tag(pos) === 'MTrk';
    let p = pos + 8;
    pos = end;
    if (!isTrack) continue;
    const readVar = (): number => {
      let value = 0;
      for (let i = 0; i < 4; i++) {
        if (p >= end) fail();
        const b = bytes[p++];
        value = (value << 7) | (b & 0x7f);
        if (!(b & 0x80)) return value;
      }
      return fail();
    };
    let at = 0;
    let status = 0;
    const open = new Map<number, number>();
    const close = (key: number) => {
      const index = open.get(key);
      if (index !== undefined) raw[index].off = at;
      open.delete(key);
    };
    while (p < end) {
      at += readVar();
      if (p >= end) fail();
      if (bytes[p] & 0x80) status = bytes[p++];
      if (status === 0xff) {
        const type = bytes[p++];
        const length = readVar();
        const data = bytes.subarray(p, p + length);
        p += length;
        if (type === 0x2f) break;
        if (type === 0x51 && length === 3 && at < tempoAt) {
          usPerQuarter = (data[0] << 16) | (data[1] << 8) | data[2];
          tempoAt = at;
        } else if (type === 0x58 && length >= 2 && meta.beats === undefined) {
          meta.beats = data[0];
          meta.beatType = 2 ** data[1];
        } else if (type === 0x59 && length >= 2 && meta.keyFifths === undefined) {
          meta.keyFifths = (data[0] << 24) >> 24;
          meta.mode = (data[1] ? 'MINOR' : 'MAJOR') as KeyMode;
        } else if (type === 0x01) {
          const text = String.fromCharCode(...data.subarray(0, 512));
          if (text.startsWith(META_PREFIX)) {
            try {
              const own = JSON.parse(text.slice(META_PREFIX.length)) as Record<string, unknown>;
              meta.grid = own.grid as QuantizeGrid;
              meta.layout = own.layout as RecordLayout;
              meta.splitMidi = own.splitMidi as number;
              meta.pickup = own.pickup === true;
            } catch {
              // chữ lạ: bỏ qua
            }
          }
        }
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        p += readVar();
        continue;
      }
      const command = status & 0xf0;
      if (command < 0x80 || command === 0xf0) fail();
      const a = bytes[p++];
      const b = command === 0xc0 || command === 0xd0 ? 0 : bytes[p++];
      const channel = status & 0x0f;
      if (channel === 9) continue;
      const key = channel * 128 + a;
      if (command === 0x90 && b > 0) {
        close(key);
        open.set(key, raw.length);
        raw.push({ midi: a, on: at, off: at, velocity: b / 127 });
      } else if (command === 0x80 || command === 0x90) close(key);
      else if (command === 0xb0 && a === 64) pedalTicks.push({ at, down: b >= 64 });
    }
    for (const key of [...open.keys()]) close(key);
  }
  if (raw.length === 0) fail();

  const settings = readSettings({ ...meta, tempoBpm: 60000000 / usPerQuarter });
  const tickMs = (unitMs(settings.tempoBpm) * UNITS_PER_QUARTER) / division;
  const measureMs = measureUnits(settings.beats, settings.beatType) * unitMs(settings.tempoBpm);
  const shift = settings.pickup ? measureMs : 0;
  return {
    settings,
    grid: GRIDS.includes(meta.grid!) ? meta.grid! : 'sixteenth',
    takes: [
      {
        startMeasure: 0,
        latencyMs: 0,
        notes: raw
          .map((n) => ({ ...n, on: n.on * tickMs - shift, off: n.off * tickMs - shift }))
          .sort((a, b) => a.on - b.on),
        pedal: pedalTicks.sort((a, b) => a.at - b.at).map((e) => ({ at: e.at * tickMs - shift, down: e.down })),
      },
    ],
  };
}

/** Đọc file người dùng chọn: JSON hoặc .mid, nhận theo nội dung. */
export const readRawRecording = (bytes: Uint8Array): RawRecording =>
  String.fromCharCode(...bytes.subarray(0, 4)) === 'MThd'
    ? fromMidiFile(bytes)
    : fromJson(new TextDecoder().decode(bytes));
