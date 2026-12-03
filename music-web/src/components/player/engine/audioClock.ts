/**
 * Quy đổi đồng hồ âm thanh sang performance.now(): tiếng hẹn ở giây `contextTime` của AudioContext ra tới loa lúc nào.
 *
 * `getOutputTimestamp()` cho cặp (mẫu âm đang ra loa, performance.now() tương ứng), tức đã gồm độ trễ trình duyệt biết
 * nên KHÔNG cộng thêm outputLatency. `currentTime` thì chạy trước tiếng thật và nhảy theo từng khối 128 mẫu; chỉ dùng nó
 * (cộng outputLatency) khi trình duyệt chưa có timestamp. Phần độ trễ loa mà trình duyệt không biết (loa Bluetooth, tivi)
 * do người dùng hiệu chỉnh: studioSettings.midiOffsetMs.
 */
export type ClockContext = Pick<AudioContext, 'currentTime'> &
  Partial<Pick<AudioContext, 'getOutputTimestamp' | 'outputLatency'>>;

export function performanceTimeAt(ctx: ClockContext, contextTime: number, now = performance.now()): number {
  const stamp = ctx.getOutputTimestamp?.();
  if (stamp?.contextTime && stamp.performanceTime) {
    // Mẫu âm đang ra loa không thể mới hơn currentTime, và không trễ quá 1 giây: ngoài khoảng đó là số rác
    const lag = ctx.currentTime - stamp.contextTime - (now - stamp.performanceTime) / 1000;
    if (lag > -0.1 && lag < 1) return stamp.performanceTime + (contextTime - stamp.contextTime) * 1000;
  }
  const latency = ctx.outputLatency;
  const known = typeof latency === 'number' && Number.isFinite(latency) ? latency : 0;
  return now + (contextTime - ctx.currentTime + known) * 1000;
}
