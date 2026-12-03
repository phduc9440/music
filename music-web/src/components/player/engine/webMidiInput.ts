/** Một cổng vào MIDI (một cây đàn có thể mở nhiều cổng). */
export interface MidiDevice {
  id: string;
  name: string;
}

/** Trạng thái đàn MIDI nối với trình duyệt (ST-07). `devices`: tên các cổng đang nghe; `available`: mọi cổng đang cắm. */
export type MidiStatus =
  | { state: 'unsupported' }
  | { state: 'denied' }
  | { state: 'ready'; devices: string[]; available: MidiDevice[] };

/** `timeStamp`: lúc nhấn thật, cùng đồng hồ với performance.now() (không phải lúc callback chạy). */
type NoteHandler = (midi: number, velocity: number, timeStamp: number) => void;
type NoteOffHandler = (midi: number, timeStamp: number) => void;
type StatusHandler = (status: MidiStatus) => void;
/** Control change: số controller (64 = pedal vang) và giá trị 0–127. */
type ControlHandler = (controller: number, value: number, timeStamp: number) => void;

export interface MidiOptions {
  /** Chỉ nghe cổng này; không có hoặc đang không cắm thì nghe mọi cổng. */
  deviceId?: string | null;
}

interface MidiMessage {
  data: Uint8Array | null;
  timeStamp?: number;
}
interface MidiPort {
  id?: string;
  name?: string | null;
  state?: string;
  onmidimessage: ((event: MidiMessage) => void) | null;
}
interface MidiAccess {
  inputs: { forEach: (fn: (input: MidiPort) => void) => void };
  onstatechange: (() => void) | null;
}

/** Kênh 10 (đếm từ 0 là 9): trống và tiếng gõ nhịp của đàn, không phải nốt nhạc. */
const DRUM_CHANNEL = 9;
/** Cùng một nốt đến từ hai cổng trong khoảng này (ms) là một lần nhấn (đàn mở hai cổng cùng gửi). */
const DUPLICATE_MS = 30;
/** Timestamp cũ hơn mức này (ms) hoặc ở tương lai là driver hỏng: dùng giờ hiện tại. */
const MAX_AGE_MS = 10_000;

/** Timestamp của sự kiện; driver không cho (0) hoặc cho số vô lý thì lấy performance.now(). */
export function eventTime(timeStamp: number | undefined, now = performance.now()): number {
  return timeStamp && timeStamp <= now + 1 && now - timeStamp < MAX_AGE_MS ? timeStamp : now;
}

/** Các phím và pedal đang giữ của một cổng, để nhả hết khi rút đàn. */
interface PortState {
  port: MidiPort;
  handler: (event: MidiMessage) => void;
  held: Set<number>;
  pedal: boolean;
}

/**
 * Nhận nốt từ đàn MIDI qua Web MIDI API (Chrome, Edge, Opera; Firefox cần bật, Safari chưa có). Mỗi note-on (velocity
 * > 0) gọi onNote với số MIDI và lực đánh 0–1; nhả phím (note-off, hoặc note-on velocity 0) gọi onNoteOff nếu có;
 * control change (pedal vang CC64...) gọi onControl nếu có. Tham số cuối của mỗi hàm là thời điểm nhấn thật.
 * Cắm thêm/rút đàn giữa chừng thì tự nối lại và báo danh sách đàn. Rút đàn, hoặc đàn gửi "tắt hết nốt" (CC120, CC123), thì
 * các phím đang giữ của cổng đó được báo nhả. Trả về hàm ngắt kết nối.
 */
export async function connectMidi(
  onNote: NoteHandler,
  onStatus: StatusHandler,
  onNoteOff?: NoteOffHandler,
  onControl?: ControlHandler,
  options: MidiOptions = {},
): Promise<() => void> {
  const request = (navigator as Navigator & { requestMIDIAccess?: (o?: { sysex: boolean }) => Promise<MidiAccess> })
    .requestMIDIAccess;
  if (typeof request !== 'function') {
    onStatus({ state: 'unsupported' });
    return () => undefined;
  }
  let access: MidiAccess;
  try {
    access = await request.call(navigator, { sysex: false });
  } catch {
    onStatus({ state: 'denied' });
    return () => undefined;
  }

  const ports = new Map<MidiPort, PortState>();
  /** Nốt đang vang → cổng đã báo nốt đó và lúc nhấn, để bỏ bản sao đến từ cổng khác. */
  const sounding = new Map<number, { state: PortState; at: number }>();

  const release = (state: PortState, midi: number, at: number) => {
    state.held.delete(midi);
    if (sounding.get(midi)?.state !== state) return; // bản sao đã bỏ lúc nhấn, hoặc cổng khác vừa đánh lại phím này
    sounding.delete(midi);
    onNoteOff?.(midi, at);
  };
  const releaseAll = (state: PortState, at: number) => {
    for (const midi of [...state.held]) release(state, midi, at);
  };

  const listen = (port: MidiPort): PortState => {
    const state: PortState = {
      port,
      held: new Set(),
      pedal: false,
      handler: ({ data, timeStamp }) => {
        if (!data || data.length < 3 || (data[0] & 0x0f) === DRUM_CHANNEL) return;
        const at = eventTime(timeStamp);
        const command = data[0] & 0xf0;
        // note-on (0x9n) với velocity 0 là note-off theo chuẩn MIDI
        if (command === 0x90 && data[2] > 0) {
          const other = sounding.get(data[1]);
          if (other && other.state !== state && Math.abs(at - other.at) <= DUPLICATE_MS) return;
          state.held.add(data[1]);
          sounding.set(data[1], { state, at });
          onNote(data[1], data[2] / 127, at);
        } else if (command === 0x80 || command === 0x90) {
          // Không thấy lúc nhấn (nối giữa chừng): vẫn báo nhả, người nghe tự bỏ qua
          if (sounding.has(data[1])) release(state, data[1], at);
          else onNoteOff?.(data[1], at);
        } else if (command === 0xb0) {
          if (data[1] === 120 || data[1] === 123) releaseAll(state, at);
          if (data[1] === 64) state.pedal = data[2] >= 64;
          onControl?.(data[1], data[2], at);
        }
      },
    };
    port.onmidimessage = state.handler;
    return state;
  };
  const drop = (state: PortState) => {
    ports.delete(state.port);
    // Chỉ gỡ trình xử lý của chính lần nối này: các lần nối có thể dùng chung cổng (StrictMode chạy effect hai lần, lần
    // nối trước xong muộn hơn lần sau), gỡ bừa sẽ cắt luôn lần nối đang dùng
    if (state.port.onmidimessage === state.handler) state.port.onmidimessage = null;
    const now = performance.now();
    releaseAll(state, now);
    if (state.pedal) onControl?.(64, 0, now);
  };

  const attach = () => {
    const plugged: MidiPort[] = [];
    access.inputs.forEach((input) => {
      if (input.state !== 'disconnected') plugged.push(input);
    });
    const chosen = options.deviceId ? plugged.filter((p) => p.id === options.deviceId) : [];
    const wanted = chosen.length > 0 ? chosen : plugged;
    for (const state of [...ports.values()]) if (!wanted.includes(state.port)) drop(state);
    for (const port of wanted) if (!ports.has(port)) ports.set(port, listen(port));
    const nameOf = (p: MidiPort) => p.name?.trim() || 'MIDI';
    onStatus({
      state: 'ready',
      devices: wanted.map(nameOf),
      available: plugged.map((p) => ({ id: p.id ?? nameOf(p), name: nameOf(p) })),
    });
  };
  attach();
  access.onstatechange = attach;

  return () => {
    access.onstatechange = null;
    for (const state of [...ports.values()]) drop(state);
  };
}
