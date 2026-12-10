import { DEFAULT_ACCOMPANIMENT, isAccompanimentStyle } from '../../editor/audio/accompaniment';
import type { AccompanimentStyle } from '../../editor/audio/accompaniment';
import { NO_LOOP, sanitizeLoop } from './loop';
import type { LoopSettings } from './loop';
import { EMPTY_MIXER, sanitizeMixer } from './mixer';
import { clampTranspose } from './transposeRange';
import type { MixerState } from './mixer';

/** Cài đặt của Player lưu trong localStorage của trình duyệt; mọi thao tác đều bỏ qua lỗi khi trình duyệt chặn lưu trữ. */

export type SoundQuality = 'high' | 'light';

export interface PlayerSettings {
  /** Chất lượng mẫu âm piano: "high" (2 lớp lực, đủ nốt) hoặc "light" (cho mạng chậm). */
  quality: SoundQuality;
  /** Kiểu đệm hợp âm người nghe chọn; dùng cho mọi bản nhạc (không phụ thuộc bản nhạc). */
  chordStyle: AccompanimentStyle;
  /** Gõ metronome theo phách khi phát; là thói quen của người nghe nên nhớ chung cho mọi bản nhạc. */
  metronome: boolean;
}

const KEY = 'player:settings';
const DEFAULTS: PlayerSettings = { quality: 'high', chordStyle: DEFAULT_ACCOMPANIMENT, metronome: false };

export function loadPlayerSettings(): PlayerSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<PlayerSettings>;
    return {
      quality: parsed.quality === 'light' ? 'light' : 'high',
      chordStyle: isAccompanimentStyle(parsed.chordStyle) ? parsed.chordStyle : DEFAULT_ACCOMPANIMENT,
      metronome: parsed.metronome === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Ghi đè các trường trong `patch` của cài đặt chung, giữ nguyên các trường khác. */
export function savePlayerSettings(patch: Partial<PlayerSettings>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...loadPlayerSettings(), ...patch }));
  } catch {
    // không lưu được thì lần sau dùng mặc định
  }
}

export const MIN_TEMPO_PERCENT = 20;
export const MAX_TEMPO_PERCENT = 200;
export const DEFAULT_TEMPO_PERCENT = 100;

/** Làm tròn và kẹp tempo vào 20–200%; giá trị không hợp lệ thì về 100%. */
export function clampTempoPercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TEMPO_PERCENT;
  return Math.min(MAX_TEMPO_PERCENT, Math.max(MIN_TEMPO_PERCENT, Math.round(value)));
}

/** BPM nghe được khi phát bản nhạc có tempo gốc `baseBpm` ở mức `percent`. */
export const bpmOfPercent = (percent: number, baseBpm: number): number => Math.round((baseBpm * percent) / 100);

/**
 * Người dùng chọn tốc độ theo BPM, bên trong vẫn lưu % nguyên. Bản nhạc nhanh hơn 100 BPM thì 1% lớn hơn 1 BPM: nếu làm
 * tròn ra đúng mức đang đứng (`current`) mà BPM đã đổi thì vẫn nhích 1%, để bấm tăng / giảm không bị kẹt.
 */
export function percentForBpm(bpm: number, baseBpm: number, current: number): number {
  let percent = Math.round((bpm * 100) / baseBpm);
  const shown = bpmOfPercent(current, baseBpm);
  if (percent === current && bpm !== shown) percent += Math.sign(bpm - shown);
  return clampTempoPercent(percent);
}

/** Cài đặt riêng từng bản nhạc, lưu ở khóa `player:{scoreId}` (các nhóm loop, mixer sẽ thêm vào cùng đối tượng). */
export interface ScorePlayerSettings {
  /** Tempo (% so với tempo gốc). */
  tempoPercent: number;
  /** Mute / Solo / âm lượng theo track (chỉ gồm track khác mặc định). */
  mixer: MixerState;
  /** Đoạn lặp A-B (chỉ số ô từ 0). */
  loop: LoopSettings;
  /** Chuyển giọng khi nghe (nửa cung, −12…+12). */
  transpose: number;
  /** Ô không ghi hợp âm có đánh lại hợp âm đang hiệu lực không (mặc định có). */
  chordCarry: boolean;
}

const scoreKey = (scoreId: string | number): string => `player:${scoreId}`;

const readScoreRecord = (scoreId: string | number): Record<string, unknown> => {
  try {
    const raw = localStorage.getItem(scoreKey(scoreId));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export function loadScoreSettings(scoreId: string | number | null | undefined): ScorePlayerSettings {
  if (scoreId === null || scoreId === undefined)
    return {
      tempoPercent: DEFAULT_TEMPO_PERCENT,
      mixer: EMPTY_MIXER,
      loop: NO_LOOP,
      transpose: 0,
      chordCarry: true,
    };
  const record = readScoreRecord(scoreId);
  return {
    tempoPercent:
      typeof record.tempoPercent === 'number' ? clampTempoPercent(record.tempoPercent) : DEFAULT_TEMPO_PERCENT,
    mixer: sanitizeMixer(record.mixer),
    loop: sanitizeLoop(record.loop),
    transpose: typeof record.transpose === 'number' ? clampTranspose(record.transpose) : 0,
    chordCarry: record.chordCarry !== false,
  };
}

/** Ghi đè các trường trong `patch`, giữ nguyên các trường khác đã lưu. */
export function saveScoreSettings(
  scoreId: string | number | null | undefined,
  patch: Partial<ScorePlayerSettings>,
): void {
  if (scoreId === null || scoreId === undefined) return;
  try {
    localStorage.setItem(scoreKey(scoreId), JSON.stringify({ ...readScoreRecord(scoreId), ...patch }));
  } catch {
    // không lưu được thì lần sau dùng mặc định
  }
}
