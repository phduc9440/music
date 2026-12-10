import { useEffect, useRef, useState } from 'react';
import { studioApi } from '../../../services';
import { countInOf } from '../../../components/player/engine/studioSchedule';
import type { PracticeSessionRecord, StudioTimeline } from '../../../types';

/**
 * BPM của các phiên tập. Phiên chỉ lưu % so với tempo gốc, nên đọc timeline của bản nhạc (cùng nguồn với màn luyện tập) để
 * đổi ra BPM ở ô bắt đầu của phiên. Trả về hàm tra: null khi chưa tải xong hoặc không còn xem được bản nhạc.
 */
export function usePracticeTempo(sessions: PracticeSessionRecord[]) {
  const [timelines, setTimelines] = useState(() => new Map<string, StudioTimeline>());
  const asked = useRef(new Set<string>());

  useEffect(() => {
    for (const { scoreId, tempoPercent } of sessions) {
      if (tempoPercent == null || asked.current.has(scoreId)) continue;
      asked.current.add(scoreId);
      studioApi
        .timeline(scoreId)
        .then((res) => setTimelines((known) => new Map(known).set(scoreId, res.data)))
        .catch(() => undefined);
    }
  }, [sessions]);

  return (session: PracticeSessionRecord): number | null => {
    const timeline = timelines.get(session.scoreId);
    if (!timeline || session.tempoPercent == null) return null;
    return Math.round(countInOf(timeline, session.loopStartMeasure ?? 1, session.tempoPercent).bpm);
  };
}
