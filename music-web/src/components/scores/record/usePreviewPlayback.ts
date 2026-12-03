import { useCallback, useEffect, useRef, useState } from 'react';
import { ScoreDocument } from '../../editor/core/ScoreDocument';
import { getSharedAudioContext } from '../../editor/audio/previewTone';
import { PlayerEngine } from '../../player/engine/PlayerEngine';
import { getPianoSampler } from '../../player/engine/sampler';
import { buildTimeline, firstEventAtOrAfter, measureOrderAt } from '../../player/engine/timeline';
import { loadPlayerSettings } from '../../player/state/settings';

/** Vị trí đang phát cho MusicXmlViewer: ô (từ 1) và độ lệch theo nốt đen. */
interface Playhead {
  measure: number;
  beatOffset: number;
}

/**
 * Nghe lại bản nhạc đã làm tròn trước khi lưu, bằng đúng bộ máy phát của trình phát. Đổi nội dung (`xml`) thì tự dừng.
 * `playhead` null khi không phát.
 */
export function usePreviewPlayback(xml: string) {
  const engineRef = useRef<PlayerEngine | null>(null);
  const runRef = useRef(0);
  const [state, setState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [playhead, setPlayhead] = useState<Playhead | null>(null);

  const stop = useCallback(() => {
    runRef.current += 1;
    engineRef.current?.dispose();
    engineRef.current = null;
    setState('idle');
    setPlayhead(null);
  }, []);

  useEffect(() => stop, [xml, stop]);

  const play = useCallback(async () => {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    const run = ++runRef.current;
    setState('loading');
    const sampler = getPianoSampler();
    // Mẫu âm lỗi thì bộ máy phát tự dùng piano tổng hợp
    await sampler.load(ctx, loadPlayerSettings().quality).catch(() => undefined);
    if (run !== runRef.current) return;
    const timeline = buildTimeline(ScoreDocument.parse(xml), null);
    const engine = new PlayerEngine({ ctx, sampler });
    engineRef.current = engine;
    engine.setTimeline(timeline, () => 'piano');
    engine.onEnded(stop);
    if (!engine.play(0)) {
      stop();
      return;
    }
    setState('playing');
    let last = -1;
    const follow = () => {
      if (run !== runRef.current) return;
      const index = firstEventAtOrAfter(timeline, engine.position() + 0.001) - 1;
      const time = timeline.events[index]?.time;
      if (time !== undefined && time !== last) {
        last = time;
        const measure = timeline.measures[measureOrderAt(timeline, time)];
        setPlayhead({
          measure: measure.index + 1,
          beatOffset: ((time - measure.start) * timeline.baseBpm) / 60,
        });
      }
      requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
  }, [xml, stop]);

  return { state, playhead, play, stop };
}
