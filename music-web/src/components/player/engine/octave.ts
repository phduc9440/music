/** Cùng tên nốt nhưng khác quãng tám (C4 và C5). */
export const isOctaveApart = (a: number, b: number): boolean => a !== b && (a - b) % 12 === 0;

/**
 * Nốt sai chỉ vì lệch quãng tám. Không có kết quả riêng trong DB: vẫn là WRONG_PITCH (trừ điểm như nốt sai), suy ra từ
 * nốt cần đánh và nốt đã đánh. BE đếm cùng cách cho báo cáo (StudioReportServiceImpl).
 */
export const isWrongOctave = (event: {
  result: string;
  expectedMidi: number | null;
  playedMidi: number | null;
}): boolean =>
  event.result === 'WRONG_PITCH' &&
  event.expectedMidi !== null &&
  event.playedMidi !== null &&
  isOctaveApart(event.expectedMidi, event.playedMidi);
