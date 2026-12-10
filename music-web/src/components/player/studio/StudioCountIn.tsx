import { t } from '../../../i18n/core';

interface StudioCountInProps {
  /** Tiếng gõ đang vang, đếm từ 0. */
  beat: number;
  beatsPerMeasure: number;
}

/**
 * Bảng đếm vào: số phách trong ô đổi đúng theo tiếng metronome, hàng chấm cho thấy đang ở đâu trong ô. Hai ô đầu là hai
 * ô đếm; phần sau (chỉ có khi bài mở đầu bằng ô lấy đà) là các phách dẫn vào nốt đầu.
 */
export default function StudioCountIn({ beat, beatsPerMeasure }: StudioCountInProps) {
  const bar = Math.floor(beat / beatsPerMeasure) + 1;
  const inBar = beat % beatsPerMeasure;
  return (
    <div className="studio-player__countdown" role="status" aria-live="off">
      <span>{bar <= 2 ? t('studioPlayer.session.countInBar', { bar }) : t('studioPlayer.session.getReady')}</span>
      <strong key={beat}>{inBar + 1}</strong>
      <i className="studio-player__countdown-dots" aria-hidden="true">
        {Array.from({ length: beatsPerMeasure }, (_, i) => (
          <b key={i} className={i <= inBar ? 'is-done' : undefined} />
        ))}
      </i>
    </div>
  );
}
