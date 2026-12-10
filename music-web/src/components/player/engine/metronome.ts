/** Tiếng gõ đếm nhịp (tổng hợp, không dùng mẫu âm): phách đầu cao hơn các phách còn lại. */
import { getMaster } from '../../editor/audio/instruments';
import type { Voice } from '../../editor/audio/instruments';
import { GRID_STEP } from '../../editor/audio/playback';
import type { PlayMeasure } from '../../editor/audio/playback';

const CLICK_S = 0.06;

/** Hẹn một tiếng gõ tại thời điểm `start` (giây của context). Đi thẳng vào chuỗi chung nên không bị Mute / Solo của khuông. */
export function scheduleClick(ctx: BaseAudioContext, start: number, accent: boolean, volume = 1): Voice {
  const level = Math.min(1, Math.max(0, volume));
  if (level === 0) return { endsAt: start, kill: () => {} };
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = accent ? 1320 : 880;
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime((accent ? 0.6 : 0.4) * level, start + 0.002);
  env.gain.exponentialRampToValueAtTime(0.0001, start + CLICK_S);
  osc.connect(env).connect(getMaster(ctx));
  osc.start(start);
  osc.stop(start + CLICK_S + 0.01);
  return {
    endsAt: start + CLICK_S + 0.01,
    kill: () => {
      try {
        osc.stop(ctx.currentTime);
      } catch {
        // đã dừng
      }
    },
  };
}

/** Độ dài một ô đủ phách (đơn vị nốt đen) theo số chỉ nhịp; null khi nhịp tự do / không đọc được. */
export function measureQuarters(timeSignature: string): number | null {
  const match = /^(\d+)\/(\d+)$/.exec(timeSignature);
  const length = match ? (Number(match[1]) * 4) / Number(match[2]) : 0;
  return length > 0 && Number.isFinite(length) ? length : null;
}

/** Một tiếng gõ của metronome: `time` là giây trên đồng hồ bản nhạc (ở tempo gốc), `accent` = phách đầu ô nhịp. */
export interface MetronomeClick {
  time: number;
  accent: boolean;
}

const EPS = 1e-6;

/**
 * Độ dài một phách (đơn vị nốt đen) theo số chỉ nhịp: 4/4 → 1, 2/2 → 2, 3/8 → 0,5. Nhịp kép (6/8, 9/8, 12/8, 6/16...) gõ
 * theo nốt chấm dôi (gom 3 nốt) như cách người chơi đếm. Nhịp tự do / không đọc được thì gõ mỗi nốt đen.
 */
export function beatUnit(timeSignature: string): number {
  const match = /^(\d+)\/(\d+)$/.exec(timeSignature);
  if (!match) return 1;
  const top = Number(match[1]);
  const bottom = Number(match[2]);
  if (!(top > 0) || !(bottom > 0)) return 1;
  const note = 4 / bottom;
  return bottom >= 8 && top > 3 && top % 3 === 0 ? note * 3 : note;
}

/**
 * Các tiếng gõ của metronome theo thứ tự phát (có tính lặp lại; đổi tempo, chậm/nhanh dần và fermata theo `gridTimes`).
 * Ô đầu ngắn hơn bình thường là ô lấy đà: phách được đếm từ cuối ô (đúng phách đang chơi) và không gõ mạnh. Ô ngắn ở
 * chỗ khác (ô cuối bị cắt) đếm từ đầu ô như thường.
 */
export function buildClicks(measures: readonly PlayMeasure[], timeSignature: string): MetronomeClick[] {
  const longest = Math.max(0, ...measures.map((m) => m.lengthBeats));
  const clicks: MetronomeClick[] = [];
  for (const m of measures) {
    if (!(m.lengthBeats > EPS) || !(m.end > m.start)) continue;
    // mỗi ô gõ theo số chỉ nhịp của chính nó (bài có thể đổi nhịp giữa chừng)
    const signature = m.timeSignature ?? timeSignature;
    const unit = beatUnit(signature);
    const full = measureQuarters(signature) ?? Math.max(longest, unit);
    const seconds = m.end - m.start;
    const grid = m.gridTimes;
    // Tempo trong ô không đều (đổi tempo, chậm/nhanh dần, fermata): nội suy theo lưới thời điểm thật của ô
    const at = (beat: number): number => {
      if (!grid || grid.length < 2) return m.start + (seconds * beat) / m.lengthBeats;
      const pos = Math.min(beat / GRID_STEP, grid.length - 1);
      const lo = Math.min(Math.floor(pos), grid.length - 2);
      return grid[lo] + (grid[lo + 1] - grid[lo]) * (pos - lo);
    };
    const pickup = m.index === 0 && m.lengthBeats < full - EPS;
    const beats: number[] = [];
    if (pickup) {
      for (let b = m.lengthBeats - unit; b > -EPS; b -= unit) beats.unshift(Math.max(0, b));
    } else {
      for (let b = 0; b < m.lengthBeats - EPS; b += unit) beats.push(b);
    }
    beats.forEach((b, i) => clicks.push({ time: at(b), accent: !pickup && i === 0 }));
  }
  return clicks;
}

/** Chỉ số tiếng gõ đầu tiên có thời điểm >= `pos` (tìm nhị phân). */
export function firstClickAtOrAfter(clicks: readonly MetronomeClick[], pos: number): number {
  let lo = 0;
  let hi = clicks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (clicks[mid].time < pos - EPS) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
