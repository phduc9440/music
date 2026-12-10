import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import type { ScoreDetail } from '../../../types';
import type {
  StudioEventResult,
  StudioHandMode,
  StudioInputSource,
  StudioNoteEvent,
  StudioSessionResponse,
  StudioTimeline,
} from '../../../types';
import { fetchMusicXml, scoreApi, studioApi } from '../../../services';
import { t, translateError } from '../../../i18n/core';
import { useNavigate } from '../../../routes/useTransitionNavigate';
import { playClick, playPianoNote } from '../../../utils/pianoSynth';
import { getSharedAudioContext } from '../../../components/editor/audio/previewTone';
import { scheduleVoice } from '../../../components/editor/audio/instruments';
import type { Voice } from '../../../components/editor/audio/instruments';
import { loadStudioSettings, saveStudioSettings } from '../../../components/player/studio/studioSettings';
import {
  DEFAULT_TOLERANCE_WINDOW_MS,
  FreeRunScorer,
  hasReachedFreeRunEnd,
} from '../../../components/player/engine/FreeRunScorer';
import type { PracticeNoteEvent } from '../../../components/player/engine/FreeRunScorer';
import { WaitModeScorer } from '../../../components/player/engine/WaitModeScorer';
import { scheduleClick } from '../../../components/player/engine/metronome';
import { getPianoSampler } from '../../../components/player/engine/sampler';
import { loadPlayerSettings } from '../../../components/player/state/settings';
import { isWrongOctave } from '../../../components/player/engine/octave';
import { isEarlyRelease } from '../../../components/player/engine/earlyRelease';
import { StudioMicError, StudioMicInput } from '../../../components/player/engine/StudioMicInput';
import type { RecognizedMicNote } from '../../../components/player/engine/StudioMicInput';
import { filterMicNotesForScore } from '../../../components/player/engine/micNoteScoring';
import { STUDIO_KEYBOARD_MAP } from '../../../components/player/engine/studioKeyboardMap';
import { connectMidi } from '../../../components/player/engine/webMidiInput';
import type { MidiStatus } from '../../../components/player/engine/webMidiInput';
import { buildStudioSchedule, countInOf } from '../../../components/player/engine/studioSchedule';
import type { StudioSchedule } from '../../../components/player/engine/studioSchedule';
import {
  STUDIO_PIANO_MAX_MIDI,
  STUDIO_PIANO_MIN_MIDI,
  STUDIO_WATERFALL_WINDOW_MS,
  StudioVirtualPiano,
  StudioWaterfall,
} from '../../../components/player/studio/StudioPracticeVisuals';
import type { StudioVisualFeedback } from '../../../components/player/studio/StudioPracticeVisuals';
import StudioSplitter from '../../../components/player/studio/StudioSplitter';
import { loadPanelSizes, savePanelSizes } from '../../../components/player/studio/studioPanelSizes';
import type { StudioPanelSizes } from '../../../components/player/studio/studioPanelSizes';
import { MidiDevicePicker } from '../../../components/player/studio/MidiDevicePicker';
import { StudioMicTester } from '../../../components/player/studio/StudioMicTester';
import { Icon } from '../../../components/ui';
import InfoHint from '../../../components/ui/InfoHint';
import Modal from '../../../components/scores/common/Modal';
import MusicXmlViewer from '../../../components/scores/viewer/MusicXmlViewer';
import '../../../components/scores/scores.css';
import './studio-player.css';
import './studio-theme.css';

const BATCH_SIZE = 200;
const FLUSH_INTERVAL_MS = 1500;
const METRONOME_LOOKAHEAD_SECONDS = 0.12;
/**
 * Chạy tự do: mốc 0 của bài đặt sau lúc bấm bắt đầu đúng bằng chiều cao khung nốt rơi, để nốt đầu tiên rơi từ mép trên
 * xuống rồi mới chạm vạch chơi. Không có đoạn này, nốt đầu nằm sẵn trên vạch lúc 0 và bị chấm "bỏ lỡ" sau 150 ms, cả
 * loạt nốt đầu bài bắn nhãn cùng lúc.
 */
const FREE_RUN_LEAD_IN_MS = STUDIO_WATERFALL_WINDOW_MS;

const COMPUTER_KEYBOARD_DEFAULT_BASE_MIDI = 60;
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

const noteName = (midi: number): string => `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;

type LoadState =
  | { phase: 'loading' }
  | { phase: 'ready'; score: ScoreDetail; xml: string; timeline: StudioTimeline }
  | { phase: 'error' };

const emptyCounts: Record<StudioEventResult, number> = {
  PERFECT: 0,
  EARLY: 0,
  LATE: 0,
  WRONG_PITCH: 0,
  MISSED: 0,
};

const toRequestEvent = (event: PracticeNoteEvent): StudioNoteEvent => ({
  ...event,
  measure: event.measure,
  hand: event.hand,
});

export default function StudioPlayer() {
  const { scoreId } = useParams<{ scoreId: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const autoStartRequested = searchParams.get('autostart') === '1';
  const autoStartRequestedRef = useRef(autoStartRequested);
  const [isAutoStarting, setIsAutoStarting] = useState(autoStartRequested);
  const [loadState, setLoadState] = useState<LoadState>({ phase: 'loading' });
  // Thiết lập lần trước (T41, ST-13); lần đầu: máy có chuột/bàn phím dùng phím máy tính, màn cảm ứng dùng phím trên màn hình
  const [savedSettings] = useState(loadStudioSettings);
  const [mode, setMode] = useState<'FREE_RUN' | 'WAIT'>(savedSettings.mode);
  const [inputSource, setInputSource] = useState<StudioInputSource>(savedSettings.inputSource);
  const [handMode, setHandMode] = useState<StudioHandMode>(savedSettings.handMode);
  const [tempoPercent, setTempoPercent] = useState(savedSettings.tempoPercent);
  const [metronomeVolume, setMetronomeVolume] = useState(savedSettings.metronomeVolume);
  useEffect(() => {
    saveStudioSettings({ mode, inputSource, handMode, tempoPercent, metronomeVolume });
  }, [mode, inputSource, handMode, tempoPercent, metronomeVolume]);
  const [startMeasure, setStartMeasure] = useState(1);
  const [endMeasure, setEndMeasure] = useState(1);
  const [isSectionPractice, setIsSectionPractice] = useState(false);
  const [rangeSelectionTarget, setRangeSelectionTarget] = useState<'start' | 'end'>('start');
  const [session, setSession] = useState<StudioSessionResponse | null>(null);
  const [activeSession, setActiveSession] = useState<StudioSessionResponse | null>(null);
  const [completedSessionId, setCompletedSessionId] = useState<string | null>(null);
  const [redirectCountdown, setRedirectCountdown] = useState(10);
  const computerKeyboardBaseRef = useRef(COMPUTER_KEYBOARD_DEFAULT_BASE_MIDI);
  /** Số quãng tám người chơi dời dải phím máy tính bằng Z / X (T39). */
  const [octaveShift, setOctaveShift] = useState(0);
  const handModeRef = useRef<StudioHandMode>(handMode);
  useEffect(() => {
    handModeRef.current = handMode;
  }, [handMode]);
  const [sessionSchedule, setSessionSchedule] = useState<StudioSchedule | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [waitVisualElapsedMs, setWaitVisualElapsedMs] = useState(0);
  const [scoreDuration, setScoreDuration] = useState(0);
  const [lastResult, setLastResult] = useState<StudioEventResult | null>(null);
  const [lastWrongOctave, setLastWrongOctave] = useState(false);
  const [counts, setCounts] = useState(emptyCounts);
  const [busy, setBusy] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [showWaterfall, setShowWaterfall] = useState(false);
  const [showScoreSheet, setShowScoreSheet] = useState(true);
  const [showSessionScore, setShowSessionScore] = useState(true);
  const [showKeyboard, setShowKeyboard] = useState(true);
  const [panelSizes, setPanelSizes] = useState(loadPanelSizes);
  const [visualFeedback, setVisualFeedback] = useState<StudioVisualFeedback[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [showKeyboardGuide, setShowKeyboardGuide] = useState(false);
  const [showActiveSessionDialog, setShowActiveSessionDialog] = useState(false);
  const [micLatencyMs, setMicLatencyMs] = useState<number | null>(null);
  // ST-14: mô hình nhận âm tải ngay khi chọn Micro (không đợi bấm Bắt đầu); ST-04: biết backend để báo máy chậm
  const [micModel, setMicModel] = useState<{ status: 'ready' | 'error'; backend?: string } | null>(null);
  // ST-07: đàn MIDI nối qua Web MIDI API (BE đã nhận nguồn MIDI)
  const [midiStatus, setMidiStatus] = useState<MidiStatus | null>(null);
  const [midiDeviceId, setMidiDeviceId] = useState(savedSettings.midiDeviceId);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const previewTimeoutRef = useRef<number[]>([]);
  useEffect(() => {
    if (inputSource !== 'MIC' || session) return;
    let alive = true;
    StudioMicInput.preload()
      .then((backend) => alive && setMicModel({ status: 'ready', backend }))
      .catch(() => alive && setMicModel({ status: 'error' }));
    return () => {
      alive = false;
    };
  }, [inputSource, session]);

  const sessionRef = useRef<StudioSessionResponse | null>(null);
  const micInputRef = useRef<StudioMicInput | null>(null);
  const micDurationRef = useRef<number | null>(null);
  /** Thời gian đếm nhịp trước nốt đầu khi tập bằng micro; thời điểm micro báo về trừ đi khoảng này (ST-02). */
  const micLeadInRef = useRef(0);
  const scorerRef = useRef<FreeRunScorer | null>(null);
  const waitScorerRef = useRef<WaitModeScorer | null>(null);
  const scheduleRef = useRef<StudioSchedule | null>(null);
  const pendingEventsRef = useRef<StudioNoteEvent[]>([]);
  const flushPromiseRef = useRef<Promise<void> | null>(null);
  const startedAtRef = useRef(0);
  const pauseStartedAtRef = useRef<number | null>(null);
  const lastScoredAtRef = useRef(0);
  const elapsedMsRef = useRef(0);
  const finalizedEventsRef = useRef<StudioNoteEvent[] | null>(null);
  const inputLockedRef = useRef(false);
  const isPausedRef = useRef(false);
  const practiceAudioContextRef = useRef<AudioContext | null>(null);
  const practiceAudioStartAtRef = useRef(0);
  const metronomeClickIndexRef = useRef(0);
  const metronomeVoicesRef = useRef<{ voice: Voice; start: number }[]>([]);
  const heldNoteDurationsRef = useRef(
    new Map<string, { midi: number; startedAt: number; expectedDurationMs: number }>(),
  );
  const [heldMidis, setHeldMidis] = useState<number[]>([]);
  const finishingRef = useRef(false);
  const startSessionRef = useRef<() => Promise<void>>(async () => {});

  const playPracticePianoNote = useCallback((midi: number, velocity = 0.8) => {
    const audioContext = practiceAudioContextRef.current;
    if (!audioContext) {
      playPianoNote(midi, velocity);
      return;
    }
    const start = audioContext.currentTime;
    const note = { midi, start, duration: 0.45, level: velocity };
    const sampledVoice = getPianoSampler().play(audioContext, note);
    if (!sampledVoice) {
      scheduleVoice(audioContext, { instrument: 'piano', ...note });
    }
  }, []);

  const cancelFutureMetronomeClicks = useCallback(() => {
    const audioContext = practiceAudioContextRef.current;
    if (!audioContext) return;
    const now = audioContext.currentTime;
    for (const scheduled of metronomeVoicesRef.current) {
      if (scheduled.start > now) scheduled.voice.kill();
    }
    metronomeVoicesRef.current = metronomeVoicesRef.current.filter((scheduled) => scheduled.start <= now);
  }, []);

  useEffect(() => {
    if (!scoreId) {
      return;
    }
    let cancelled = false;
    Promise.all([scoreApi.detail(scoreId), fetchMusicXml(scoreId), studioApi.timeline(scoreId), studioApi.active()])
      .then(([scoreResponse, xmlResponse, timelineResponse, activeSessionResponse]) => {
        if (cancelled) return;
        const score = scoreResponse.data.result;
        const timeline = timelineResponse.data;
        const activeSession = activeSessionResponse.status === 204 ? null : activeSessionResponse.data;
        setLoadState({ phase: 'ready', score, xml: xmlResponse, timeline });
        if (!timeline.notes.some((note) => note.hand !== null)) setHandMode('BOTH');
        setActiveSession(activeSession);
        setEndMeasure(timeline.measureCount);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError(true);
        setLoadState({ phase: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [scoreId]);

  useEffect(() => {
    if (!session) return;
    const body = document.body;
    const root = document.documentElement;
    const previousBodyOverflow = body.style.overflow;
    const previousRootOverflow = root.style.overflow;
    body.style.overflow = 'hidden';
    root.style.overflow = 'hidden';
    return () => {
      body.style.overflow = previousBodyOverflow;
      root.style.overflow = previousRootOverflow;
    };
  }, [session]);

  const queueEvents = useCallback((events: readonly PracticeNoteEvent[], feedbackAtMs?: number) => {
    if (events.length === 0) return;
    const mapped = events.map(toRequestEvent);
    pendingEventsRef.current.push(...mapped);
    setCounts((current) => {
      const next = { ...current };
      for (const event of mapped) next[event.result] += 1;
      return next;
    });
    setLastResult(mapped[mapped.length - 1].result);
    setLastWrongOctave(isWrongOctave(mapped[mapped.length - 1]));
    setVisualFeedback((current) => {
      const recent = current.filter((event) => event.atMs >= Math.max(0, elapsedMsRef.current - 1200));
      const additions = mapped.flatMap((event) => {
        const midi = event.playedMidi ?? event.expectedMidi;
        if (midi === null) return [];
        return [
          {
            midi,
            result: event.result,
            wrongOctave: isWrongOctave(event),
            atMs: feedbackAtMs ?? event.playedMs ?? elapsedMsRef.current,
            // nốt sai chỉ gắn với nốt chuẩn để báo cáo theo ô; trên màn hình không tô nốt rơi đó thành "sai"
            noteId: event.result === 'WRONG_PITCH' ? null : event.noteId,
            expectedMs: event.expectedMs,
          },
        ];
      });
      return [...recent, ...additions].slice(-80);
    });
  }, []);

  const warnIfEarlyRelease = useCallback((heldDurationMs: number, expectedDurationMs: number) => {
    if (isEarlyRelease(heldDurationMs, expectedDurationMs)) {
      toast.info(t('studioPlayer.session.earlyRelease'));
    }
  }, []);

  const releaseTrackedNote = useCallback(
    (releaseKey: string, midi: number, releasedAt: number) => {
      const held = heldNoteDurationsRef.current.get(releaseKey);
      if (!held || held.midi !== midi) return;
      heldNoteDurationsRef.current.delete(releaseKey);
      warnIfEarlyRelease(releasedAt - held.startedAt, held.expectedDurationMs);
    },
    [warnIfEarlyRelease],
  );

  const handleMicUpdate = useCallback(
    (notes: RecognizedMicNote[], micCoveredUntilMs: number) => {
      const currentSession = sessionRef.current;
      const scorer = scorerRef.current;
      const schedule = scheduleRef.current;
      if (
        !currentSession ||
        currentSession.inputSource !== 'MIC' ||
        !scorer ||
        !schedule ||
        finishingRef.current ||
        inputLockedRef.current ||
        isPausedRef.current
      ) {
        return;
      }
      // thời gian micro tính từ lúc bật; trừ phần đếm nhịp để khớp mốc 0 của bài, bỏ âm thanh trong lúc đếm (kể cả tiếng gõ)
      const leadIn = micLeadInRef.current;
      const coveredUntilMs = micCoveredUntilMs - leadIn;

      const feedbackAtMs = elapsedMsRef.current;
      const scoreNotes = notes
        .map((note) => ({ ...note, playedMs: note.playedMs - leadIn }))
        .filter((note) => note.playedMs >= 0);
      const scoredNotes = filterMicNotesForScore(scoreNotes, schedule.notes);
      for (const note of scoredNotes) {
        const events = scorer.play({ midi: note.midi, playedMs: note.playedMs });
        queueEvents(events, feedbackAtMs);
        const matched = events.find((event) => event.noteId !== null && event.playedMidi === note.midi);
        const expected = matched && schedule.notes.find((candidate) => candidate.noteId === matched.noteId);
        if (expected?.durationMs !== undefined && note.durationMs !== undefined) {
          warnIfEarlyRelease(note.durationMs, expected.durationMs);
        }
      }
      const safeCoverageMs = Math.max(0, coveredUntilMs - DEFAULT_TOLERANCE_WINDOW_MS);
      const latestNoteMs = scoredNotes.reduce((latest, note) => Math.max(latest, note.playedMs), 0);
      const scorerCoverageMs = Math.max(lastScoredAtRef.current, safeCoverageMs, latestNoteMs);
      if (scorerCoverageMs >= lastScoredAtRef.current) {
        queueEvents(scorer.advanceTo(scorerCoverageMs), feedbackAtMs);
        lastScoredAtRef.current = scorerCoverageMs;
      }
    },
    [queueEvents, warnIfEarlyRelease],
  );

  const flushEvents = useCallback(async () => {
    if (flushPromiseRef.current) return flushPromiseRef.current;
    const currentSession = sessionRef.current;
    if (!currentSession) return;

    const flush = async () => {
      while (pendingEventsRef.current.length > 0) {
        const batch = pendingEventsRef.current.slice(0, BATCH_SIZE);
        await studioApi.events(currentSession.sessionId, batch);
        pendingEventsRef.current.splice(0, batch.length);
      }
    };
    const pending = flush();
    flushPromiseRef.current = pending;
    try {
      await pending;
    } finally {
      flushPromiseRef.current = null;
    }
  }, []);

  const finishSession = useCallback(
    async (reachedEnd: boolean, requestedCoverage?: number) => {
      const currentSession = sessionRef.current;
      const scorer = currentSession?.mode === 'WAIT' ? waitScorerRef.current : scorerRef.current;
      const schedule = scheduleRef.current;
      if (!currentSession || !scorer || !schedule || finishingRef.current) return;
      finishingRef.current = true;
      inputLockedRef.current = true;
      cancelFutureMetronomeClicks();
      heldNoteDurationsRef.current.clear();
      setBusy(true);

      const elapsed = Math.max(
        0,
        Math.round(isPausedRef.current ? elapsedMsRef.current : performance.now() - startedAtRef.current),
      );
      let practiceDurationMs = elapsed;
      let coveredUntilMs =
        currentSession.mode === 'WAIT'
          ? 0
          : Math.max(lastScoredAtRef.current, Math.round(requestedCoverage ?? elapsed));
      let finishRequestStarted = false;

      try {
        if (currentSession.inputSource === 'MIC') {
          if (micDurationRef.current === null) {
            const micInput = micInputRef.current;
            if (!micInput) throw new Error('Microphone input is not available');
            micDurationRef.current = Math.max(0, (await micInput.stop()) - micLeadInRef.current);
          }
          practiceDurationMs = micDurationRef.current;
          coveredUntilMs = Math.max(lastScoredAtRef.current, Math.round(practiceDurationMs));
          micInputRef.current = null;
        }
        if (finalizedEventsRef.current === null) {
          const finalEvents = scorer.finish(coveredUntilMs);
          finalizedEventsRef.current = finalEvents.map(toRequestEvent);
          queueEvents(finalEvents);
        }
        await flushEvents();
        finishRequestStarted = true;
        await studioApi.finish(currentSession.sessionId, {
          durationSeconds: Math.min(86400, Math.ceil(practiceDurationMs / 1000)),
          reachedEnd:
            currentSession.inputSource === 'MIC'
              ? reachedEnd || practiceDurationMs >= schedule.durationMs - DEFAULT_TOLERANCE_WINDOW_MS
              : reachedEnd,
          coveredUntilMs,
        });
        await micInputRef.current?.dispose();
        micInputRef.current = null;
        micDurationRef.current = null;
        sessionRef.current = null;
        isPausedRef.current = false;
        setIsPaused(false);
        pauseStartedAtRef.current = null;
        scorerRef.current = null;
        waitScorerRef.current = null;
        scheduleRef.current = null;
        setSessionSchedule(null);
        setSession(null);
        setRedirectCountdown(10);
        setCompletedSessionId(currentSession.sessionId);
      } catch (error) {
        if (finishRequestStarted) {
          try {
            await studioApi.report(currentSession.sessionId);
            sessionRef.current = null;
            isPausedRef.current = false;
            setIsPaused(false);
            pauseStartedAtRef.current = null;
            scorerRef.current = null;
            waitScorerRef.current = null;
            scheduleRef.current = null;
            setSessionSchedule(null);
            setSession(null);
            setRedirectCountdown(10);
            setCompletedSessionId(currentSession.sessionId);
            return;
          } catch {
            // The finish may still be active; keep the original error visible and allow another attempt.
          }
        }
        toast.error(
          error instanceof StudioMicError
            ? t(`studioPlayer.errors.mic.${error.code}`)
            : translateError(error, t('studioPlayer.errors.finish')),
        );
        finishingRef.current = false;
      } finally {
        setBusy(false);
      }
    },
    [cancelFutureMetronomeClicks, flushEvents, queueEvents],
  );

  const finishRef = useRef(finishSession);
  useEffect(() => {
    finishRef.current = finishSession;
  }, [finishSession]);

  useEffect(() => {
    if (!completedSessionId) return;
    const countdownTimer = window.setInterval(() => {
      setRedirectCountdown((seconds) => Math.max(0, seconds - 1));
    }, 1000);
    const redirectTimer = window.setTimeout(() => {
      navigate(`/studio/sessions/${completedSessionId}/report`);
    }, 10_000);
    return () => {
      window.clearInterval(countdownTimer);
      window.clearTimeout(redirectTimer);
    };
  }, [completedSessionId, navigate]);

  useEffect(() => {
    if (!session) return;
    const flushTimer = window.setInterval(() => {
      void flushEvents().catch((error: unknown) =>
        toast.error(translateError(error, t('studioPlayer.errors.saveEvents'))),
      );
    }, FLUSH_INTERVAL_MS);
    return () => window.clearInterval(flushTimer);
  }, [session, flushEvents]);

  useEffect(() => {
    if (!session) return;
    const timer = window.setInterval(() => {
      if (isPausedRef.current) return;
      // âm trong đoạn dẫn nhập của chạy tự do (nốt đang rơi xuống, chưa tới nốt đầu)
      const elapsed = Math.round(performance.now() - startedAtRef.current);
      elapsedMsRef.current = elapsed;
      setElapsedMs(elapsed);

      const schedule = scheduleRef.current;
      if (!schedule || inputLockedRef.current) return;

      const audioContext = practiceAudioContextRef.current;
      if (audioContext) {
        const now = audioContext.currentTime;
        const lookaheadEnd = now + METRONOME_LOOKAHEAD_SECONDS;
        metronomeVoicesRef.current = metronomeVoicesRef.current.filter((item) => item.voice.endsAt > now);
        const clickCount = schedule.metronomeClicks.length;
        while (clickCount > 0) {
          const index = metronomeClickIndexRef.current;
          if (session.mode !== 'WAIT' && index >= clickCount) break;
          const cycle = session.mode === 'WAIT' ? Math.floor(index / clickCount) : 0;
          const click = schedule.metronomeClicks[index % clickCount];
          const expectedMs = click.expectedMs + cycle * schedule.durationMs;
          const start = practiceAudioStartAtRef.current + expectedMs / 1000;
          if (start > lookaheadEnd) break;
          metronomeClickIndexRef.current += 1;
          if (start < now || metronomeVolume === 0) continue;
          metronomeVoicesRef.current.push({
            voice: scheduleClick(audioContext, start, click.accent, metronomeVolume / 100),
            start,
          });
        }
      } else {
        const now = performance.now();
        const lookaheadEnd = now + METRONOME_LOOKAHEAD_SECONDS * 1000;
        const clickCount = schedule.metronomeClicks.length;
        while (clickCount > 0) {
          const index = metronomeClickIndexRef.current;
          if (session.mode !== 'WAIT' && index >= clickCount) break;
          const cycle = session.mode === 'WAIT' ? Math.floor(index / clickCount) : 0;
          const click = schedule.metronomeClicks[index % clickCount];
          const expectedMs = click.expectedMs + cycle * schedule.durationMs;
          const start = startedAtRef.current + expectedMs;
          if (start > lookaheadEnd) break;
          metronomeClickIndexRef.current += 1;
          if (start < now || metronomeVolume === 0) continue;
          playClick(click.accent, (start - now) / 1000, metronomeVolume / 100);
        }
      }

      if (session.mode === 'WAIT') {
        const waitScorer = waitScorerRef.current;
        if (!waitScorer) return;
        setWaitVisualElapsedMs(waitScorer.getCurrentExpectedMs());
        if (waitScorer.isComplete) {
          void finishRef.current(true, elapsed);
        }
        return;
      }

      const scorer = scorerRef.current;
      if (!scorer) return;

      if (session.inputSource === 'MIC') {
        if (hasReachedFreeRunEnd(elapsed, schedule.durationMs, false)) {
          void finishRef.current(true, elapsed);
        }
        return;
      }

      queueEvents(scorer.advanceTo(elapsed));
      lastScoredAtRef.current = elapsed;
      if (hasReachedFreeRunEnd(elapsed, schedule.durationMs, false)) {
        void finishRef.current(true, elapsed);
      }
    }, 40);
    return () => window.clearInterval(timer);
  }, [session, queueEvents, metronomeVolume]);

  const onPlayNote = useCallback(
    // velocity: lực đánh 0–1 (phím ảo tính theo chỗ bấm trên phím, như bàn phím ở trang đăng nhập)
    // at: lúc nhấn thật (timestamp của đàn MIDI), để main thread bận không làm nốt bị chấm trễ
    (midi: number, velocity = 0.8, at = performance.now(), releaseKey?: string) => {
      const currentSession = sessionRef.current;
      const scorer = currentSession?.mode === 'WAIT' ? waitScorerRef.current : scorerRef.current;
      // chỉ khóa khi phiên đang lưu / đang hủy; hết phiên rồi vẫn đàn thử được
      if (currentSession && (inputLockedRef.current || isPausedRef.current)) return;
      const playedMs = sessionRef.current ? Math.round(at - startedAtRef.current) : 0;
      try {
        // chưa có phiên, hoặc đang đếm ngược trước nốt đầu: chỉ phát tiếng, không chấm
        if (!currentSession || !scorer || playedMs < -DEFAULT_TOLERANCE_WINDOW_MS) {
          // tiếng piano ngân và tắt dần tự nhiên (cùng bộ tiếng với trang đăng nhập): kéo qua nhiều phím nghe liền mạch
          playPracticePianoNote(midi, velocity);
          return;
        }

        const waitScorer = currentSession.mode === 'WAIT' ? waitScorerRef.current : null;
        const currentStep = waitScorer?.getCurrentStep() ?? null;
        const stepTransitionCount = waitScorer?.getStepTransitionCount() ?? 0;
        elapsedMsRef.current = Math.max(elapsedMsRef.current, playedMs);
        const playedHand =
          handModeRef.current === 'LEFT_ONLY'
            ? ('LEFT' as const)
            : handModeRef.current === 'RIGHT_ONLY'
              ? ('RIGHT' as const)
              : undefined;
        const events = scorer.play({ midi, playedMs, hand: playedHand });
        if (releaseKey) {
          const matched = events.find((event) => event.noteId !== null && event.playedMidi === midi);
          const expected = matched && scheduleRef.current?.notes.find((note) => note.noteId === matched.noteId);
          if (expected?.durationMs !== undefined) {
            heldNoteDurationsRef.current.set(releaseKey, {
              midi,
              startedAt: at,
              expectedDurationMs: expected.durationMs,
            });
          }
        }
        playPracticePianoNote(midi, velocity);
        // chế độ chờ: qua bước thì đánh luôn phần đệm của bước đó, nhẹ hơn để không lấn nốt người chơi
        if (waitScorer && currentStep && waitScorer.getStepTransitionCount() > stepTransitionCount) {
          const accompaniment = scheduleRef.current?.accompanimentSteps.find(
            (step) => step.stepIndex === currentStep.stepIndex,
          );
          const extra = new Set((accompaniment?.notes ?? []).map((note) => note.midi));
          extra.delete(midi);
          extra.forEach((note) => playPracticePianoNote(note, 0.55));
        }
        queueEvents(events);
        if (currentSession.mode === 'WAIT') {
          if (!waitScorer) return;
          setWaitVisualElapsedMs(waitScorer.getCurrentExpectedMs());
          if (waitScorer.isComplete) {
            void finishRef.current(true, playedMs);
          }
        } else {
          lastScoredAtRef.current = Math.max(lastScoredAtRef.current, playedMs);
        }
      } catch (error) {
        toast.error(translateError(error, t('studioPlayer.errors.input')));
      }
    },
    [playPracticePianoNote, queueEvents],
  );

  // Đàn MIDI: nối ngay khi chọn (chưa có phiên thì chỉ phát tiếng để thử đàn), mỗi note-on đi đường như phím bấm
  useEffect(() => {
    if (inputSource !== 'MIDI') return;
    let disconnect: (() => void) | null = null;
    let alive = true;
    void connectMidi(
      (midi, velocity, at) => onPlayNote(midi, velocity, at, `midi:${midi}`),
      (status) => alive && setMidiStatus(status),
      (midi, at) => releaseTrackedNote(`midi:${midi}`, midi, at),
      undefined,
      { deviceId: midiDeviceId },
    ).then((stop) => {
      if (alive) disconnect = stop;
      else stop();
    });
    return () => {
      alive = false;
      disconnect?.();
    };
  }, [inputSource, onPlayNote, releaseTrackedNote, midiDeviceId]);

  // Bàn phím máy tính: chưa bắt đầu luyện cũng đàn được (chỉ phát tiếng), phím đang giữ thì sáng trên đàn
  useEffect(() => {
    if (inputSource !== 'KEYBOARD') return;
    // nhớ nốt theo phím đã bấm: đổi quãng tám khi đang giữ phím vẫn nhả đúng nốt
    const held = new Map<string, number>();
    const publish = () => setHeldMidis([...held.values()]);
    const onKeyUp = (event: KeyboardEvent) => {
      const midi = held.get(event.code);
      if (midi !== undefined) {
        held.delete(event.code);
        releaseTrackedNote(`keyboard:${event.code}`, midi, event.timeStamp || performance.now());
        publish();
      }
    };
    const releaseAll = () => {
      heldNoteDurationsRef.current.clear();
      held.clear();
      publish();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (sessionRef.current && isPausedRef.current) return;
      const target = event.target;
      // radio / checkbox / thanh trượt không nhận chữ: vừa chọn nguồn đàn xong (focus còn ở đó) vẫn đàn được
      const typing = 'input:not([type="radio"], [type="checkbox"], [type="range"]), select, textarea, [role="dialog"]';
      if (target instanceof HTMLElement && target.closest(typing)) return;
      const key = event.key.toLowerCase();
      // Z / X: dời dải phím máy tính xuống / lên một quãng tám (bài hai tay, nốt ngoài C4–C5)
      if (key === 'z' || key === 'x') {
        event.preventDefault();
        setOctaveShift((shift) => Math.max(-4, Math.min(4, shift + (key === 'z' ? -1 : 1))));
        return;
      }
      const semitone = STUDIO_KEYBOARD_MAP[key];
      if (semitone === undefined) return;
      event.preventDefault();
      const midi = computerKeyboardBaseRef.current + semitone;
      held.set(event.code, midi);
      publish();
      onPlayNote(midi, undefined, event.timeStamp || performance.now(), `keyboard:${event.code}`);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseAll);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseAll);
      releaseAll();
    };
  }, [inputSource, onPlayNote, releaseTrackedNote]);

  const stopPreview = useCallback(() => {
    previewTimeoutRef.current.forEach((id) => window.clearTimeout(id));
    previewTimeoutRef.current = [];
    setIsPlayingPreview(false);
  }, []);

  const startSession = useCallback(
    async (restarting = false) => {
      if (
        loadState.phase !== 'ready' ||
        !scoreId ||
        (busy && !restarting) ||
        (session && !restarting) ||
        activeSession
      ) {
        return;
      }
      heldNoteDurationsRef.current.clear();
      isPausedRef.current = false;
      setIsPaused(false);
      pauseStartedAtRef.current = null;
      setBusy(true);
      let micInput: StudioMicInput | null = null;
      let createdSession: StudioSessionResponse | null = null;
      try {
        const selectedStart = isSectionPractice ? startMeasure : 1;
        const selectedEnd = isSectionPractice ? endMeasure : loadState.timeline.measureCount;
        const schedule = buildStudioSchedule(loadState.timeline, {
          startMeasure: selectedStart,
          endMeasure: selectedEnd,
          tempoPercent,
          handMode,
        });
        if (schedule.notes.length === 0) {
          toast.error(t('studioPlayer.errors.noNotes'));
          return;
        }

        const audioContext = getSharedAudioContext();
        if (audioContext) {
          await audioContext.resume();
          await getPianoSampler().load(audioContext, loadPlayerSettings().quality);
          practiceAudioContextRef.current = audioContext;
        }

        const freeRunScorer = mode === 'FREE_RUN' ? new FreeRunScorer() : null;
        freeRunScorer?.scheduleExpectedNotes(schedule.notes);
        const waitScorer = mode === 'WAIT' ? new WaitModeScorer(schedule.waitSteps, schedule.durationMs) : null;

        if (inputSource === 'MIC') {
          micInput = await StudioMicInput.create(
            handleMicUpdate,
            setMicLatencyMs,
            (error) => {
              toast.error(t(`studioPlayer.errors.mic.${error.code}`));
            },
            // ST-05: độ trễ đo ở hộp thử micro (đọc lại lúc bắt đầu, vì có thể vừa hiệu chỉnh)
            { offsetMs: loadStudioSettings().micOffsetMs },
          );
        }
        const created = await studioApi.create({
          scoreId,
          mode,
          inputSource,
          handMode,
          tempoPercent,
          // The backend uses these legacy loop bounds to filter selected-passage report totals.
          loopStartMeasure: isSectionPractice ? selectedStart : null,
          loopEndMeasure: isSectionPractice ? selectedEnd : null,
        });
        createdSession = created.data;
        scheduleRef.current = schedule;
        scorerRef.current = freeRunScorer;
        waitScorerRef.current = waitScorer;
        pendingEventsRef.current = [];
        finalizedEventsRef.current = null;
        inputLockedRef.current = false;
        finishingRef.current = false;
        const countIn = countInOf(loadState.timeline, selectedStart, tempoPercent);
        const leadInMs = Math.max(countIn.leadInMs, mode === 'FREE_RUN' ? FREE_RUN_LEAD_IN_MS : 0);
        const countInDelayMs = Math.max(0, leadInMs - countIn.leadInMs);
        micLeadInRef.current = leadInMs;
        startedAtRef.current = performance.now() + leadInMs;
        micDurationRef.current = null;
        lastScoredAtRef.current = -leadInMs;
        elapsedMsRef.current = -leadInMs;
        setScoreDuration(schedule.durationMs);
        setSessionSchedule(schedule);
        sessionRef.current = created.data;
        if (micInput) {
          micInputRef.current = micInput;
          startedAtRef.current = (await micInput.start()) + leadInMs;
        }
        metronomeClickIndexRef.current = 0;
        metronomeVoicesRef.current = [];
        const sharedAudioContext = practiceAudioContextRef.current;
        if (sharedAudioContext) {
          const audioNow = sharedAudioContext.currentTime;
          practiceAudioStartAtRef.current = audioNow + leadInMs / 1000;
          if (metronomeVolume > 0) {
            for (let beat = 0; beat < countIn.beats; beat += 1) {
              scheduleClick(
                sharedAudioContext,
                audioNow + (countInDelayMs + beat * countIn.beatMs) / 1000,
                beat % countIn.beatsPerMeasure === 0,
                metronomeVolume / 100,
              );
            }
          }
        } else {
          for (let beat = 0; beat < countIn.beats; beat += 1) {
            playClick(
              beat % countIn.beatsPerMeasure === 0,
              (countInDelayMs + beat * countIn.beatMs) / 1000,
              metronomeVolume / 100,
            );
          }
        }
        setMicLatencyMs(null);
        // bắt đầu phiên thì dừng nghe thử và trả dải phím máy tính về quãng tự chọn
        stopPreview();
        setOctaveShift(0);
        setShowSessionScore(true);
        setSession(created.data);
        setElapsedMs(-leadInMs);
        setWaitVisualElapsedMs(0);
        setCounts({ ...emptyCounts });
        setLastResult(null);
        setVisualFeedback([]);
      } catch (error) {
        if (micInput) {
          try {
            await micInput.dispose();
          } catch (disposeError) {
            toast.error(
              disposeError instanceof StudioMicError
                ? t(`studioPlayer.errors.mic.${disposeError.code}`)
                : translateError(disposeError, t('studioPlayer.errors.mic.audio-start')),
            );
          }
        }
        micInputRef.current = null;
        if (createdSession) {
          try {
            await studioApi.abort(createdSession.sessionId);
          } catch (abortError) {
            toast.error(translateError(abortError, t('studioPlayer.errors.abort')));
          }
          sessionRef.current = null;
          scorerRef.current = null;
          waitScorerRef.current = null;
          scheduleRef.current = null;
          setSessionSchedule(null);
          micDurationRef.current = null;
        }
        if (error instanceof StudioMicError) {
          const key = `studioPlayer.errors.mic.${error.code}`;
          toast.error(t(key));
        } else {
          toast.error(translateError(error, t('studioPlayer.errors.start')));
        }
        if (restarting) setSession(null);
        try {
          const activeResponse = await studioApi.active();
          setActiveSession(activeResponse.status === 204 ? null : activeResponse.data);
        } catch (activeError) {
          toast.error(translateError(activeError, t('studioPlayer.errors.checkActive')));
        }
      } finally {
        setBusy(false);
        setIsAutoStarting(false);
      }
    },
    [
      activeSession,
      busy,
      endMeasure,
      handleMicUpdate,
      handMode,
      inputSource,
      isSectionPractice,
      loadState,
      metronomeVolume,
      mode,
      scoreId,
      session,
      startMeasure,
      stopPreview,
      tempoPercent,
    ],
  );

  useEffect(() => {
    startSessionRef.current = () => startSession();
  }, [startSession]);

  useEffect(() => {
    if (!autoStartRequestedRef.current || loadState.phase !== 'ready' || activeSession) return;
    if (busy) return;
    autoStartRequestedRef.current = false;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('autostart');
        return next;
      },
      { replace: true },
    );
    void startSessionRef.current();
  }, [activeSession, busy, loadState.phase, setSearchParams]);

  const clearActiveSession = async () => {
    if (!activeSession || busy) return;
    setBusy(true);
    try {
      await studioApi.abort(activeSession.sessionId);
      setActiveSession(null);
      setShowActiveSessionDialog(false);
      toast.success(t('studioPlayer.recovery.aborted'));
    } catch (error) {
      toast.error(translateError(error, t('studioPlayer.errors.abort')));
      try {
        const activeResponse = await studioApi.active();
        const currentActiveSession = activeResponse.status === 204 ? null : activeResponse.data;
        setActiveSession(currentActiveSession);
        if (!currentActiveSession) setShowActiveSessionDialog(false);
      } catch (activeError) {
        toast.error(translateError(activeError, t('studioPlayer.errors.checkActive')));
      }
    } finally {
      setBusy(false);
    }
  };

  const abortSession = async (keepSessionVisible = false): Promise<boolean> => {
    const currentSession = sessionRef.current;
    if (!currentSession || busy) return false;
    inputLockedRef.current = true;
    cancelFutureMetronomeClicks();
    setBusy(true);
    let aborted = false;
    try {
      await micInputRef.current?.dispose();
      micInputRef.current = null;
      micDurationRef.current = null;
      await flushEvents();
      await studioApi.abort(currentSession.sessionId);
      sessionRef.current = null;
      scorerRef.current = null;
      waitScorerRef.current = null;
      scheduleRef.current = null;
      setSessionSchedule(null);
      pendingEventsRef.current = [];
      if (!keepSessionVisible) setSession(null);
      setElapsedMs(0);
      setWaitVisualElapsedMs(0);
      setScoreDuration(0);
      elapsedMsRef.current = 0;
      startedAtRef.current = performance.now();
      isPausedRef.current = false;
      setIsPaused(false);
      pauseStartedAtRef.current = null;
      aborted = true;
    } catch (error) {
      toast.error(translateError(error, t('studioPlayer.errors.abort')));
    } finally {
      if (sessionRef.current) inputLockedRef.current = false;
      setBusy(false);
    }
    return aborted;
  };

  const restartSession = async () => {
    if (await abortSession(true)) await startSession(true);
  };

  const pauseSession = () => {
    const currentSession = sessionRef.current;
    if (!currentSession || busy || isPausedRef.current || elapsedMsRef.current < 0) return;
    const now = performance.now();
    const elapsed = Math.round(now - startedAtRef.current);
    elapsedMsRef.current = elapsed;
    setElapsedMs(elapsed);
    isPausedRef.current = true;
    setIsPaused(true);
    pauseStartedAtRef.current = now;
    cancelFutureMetronomeClicks();
    if (currentSession.inputSource === 'MIC') micInputRef.current?.pause();
    heldNoteDurationsRef.current.clear();
  };

  const resumeSession = () => {
    const currentSession = sessionRef.current;
    const pauseStartedAt = pauseStartedAtRef.current;
    if (!currentSession || busy || !isPausedRef.current || pauseStartedAt === null) return;
    const now = performance.now();
    startedAtRef.current += now - pauseStartedAt;
    const audioContext = practiceAudioContextRef.current;
    const schedule = scheduleRef.current;
    if (audioContext && schedule) {
      practiceAudioStartAtRef.current = audioContext.currentTime - elapsedMsRef.current / 1000;
      const clickCount = schedule.metronomeClicks.length;
      if (currentSession.mode === 'WAIT' && clickCount > 0) {
        let cycle = Math.floor(elapsedMsRef.current / schedule.durationMs);
        const position = elapsedMsRef.current - cycle * schedule.durationMs;
        let index = schedule.metronomeClicks.findIndex((click) => click.expectedMs >= position);
        if (index < 0) {
          cycle += 1;
          index = 0;
        }
        metronomeClickIndexRef.current = cycle * clickCount + index;
      } else {
        const index = schedule.metronomeClicks.findIndex((click) => click.expectedMs >= elapsedMsRef.current);
        metronomeClickIndexRef.current = index < 0 ? clickCount : index;
      }
    }
    if (currentSession.inputSource === 'MIC') micInputRef.current?.resume();
    pauseStartedAtRef.current = null;
    isPausedRef.current = false;
    setIsPaused(false);
  };

  useEffect(() => {
    if (!session) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [session]);

  useEffect(
    () => () => {
      void micInputRef.current?.dispose();
      cancelFutureMetronomeClicks();
    },
    [cancelFutureMetronomeClicks],
  );

  const previewSchedule = useMemo(() => {
    if (loadState.phase !== 'ready') return null;
    return buildStudioSchedule(loadState.timeline, {
      startMeasure: isSectionPractice ? startMeasure : 1,
      endMeasure: isSectionPractice ? endMeasure : loadState.timeline.measureCount,
      tempoPercent,
      handMode,
    });
  }, [loadState, isSectionPractice, startMeasure, endMeasure, tempoPercent, handMode]);
  const tempoStartMeasure = isSectionPractice ? startMeasure : 1;
  const baseTempoBpm = loadState.phase === 'ready' ? countInOf(loadState.timeline, tempoStartMeasure, 100).bpm : 100;
  const minimumTempoBpm = Math.round(baseTempoBpm * 0.2);
  const maximumTempoBpm = Math.round(baseTempoBpm * 2);
  const selectedTempoBpm = Math.round((baseTempoBpm * tempoPercent) / 100);
  const tempoPresets = [50, 75, 100, 125].map((percent) => ({
    bpm: Math.round((baseTempoBpm * percent) / 100),
    percent,
  }));
  const setTempoFromBpm = (bpm: number) => {
    setTempoPercent(Math.max(20, Math.min(200, Math.round((bpm / baseTempoBpm) * 100))));
  };

  const playPreview = useCallback(() => {
    if (isPlayingPreview) {
      stopPreview();
      return;
    }
    const schedule = previewSchedule;
    if (!schedule) return;
    setIsPlayingPreview(true);
    schedule.visualNotes.forEach((note) => {
      const id = window.setTimeout(() => {
        playPracticePianoNote(note.midi, 0.7);
      }, note.expectedMs);
      previewTimeoutRef.current.push(id);
    });
    // Tự động stop sau khi bài kết thúc
    const doneId = window.setTimeout(() => {
      setIsPlayingPreview(false);
      previewTimeoutRef.current = [];
    }, schedule.durationMs + 500);
    previewTimeoutRef.current.push(doneId);
  }, [isPlayingPreview, playPracticePianoNote, previewSchedule, stopPreview]);

  // Dọn preview khi rời trang (bắt đầu phiên thì startSession tự dừng preview)
  useEffect(() => () => stopPreview(), [stopPreview]);

  // Bàn phím máy tính phủ hai quãng tám quanh nốt giữa phần đang tập; Z / X dời cả dải (T39).
  const autoKeyboardBase = useMemo(() => {
    const midis = ((sessionSchedule ?? previewSchedule)?.notes ?? []).map((note) => note.midi).sort((a, b) => a - b);
    if (midis.length === 0) return COMPUTER_KEYBOARD_DEFAULT_BASE_MIDI;
    return Math.floor(midis[Math.floor(midis.length / 2)] / 12) * 12;
  }, [sessionSchedule, previewSchedule]);
  const computerKeyboardBase = Math.max(24, Math.min(96, autoKeyboardBase + octaveShift * 12));
  useEffect(() => {
    computerKeyboardBaseRef.current = computerKeyboardBase;
  }, [computerKeyboardBase]);
  // Nốt ngoài hai quãng tám đang gán phím cần được báo để người chơi dời dải bằng Z / X.
  const keyboardMissesNotes =
    inputSource === 'KEYBOARD' &&
    (sessionSchedule?.notes ?? []).some(
      (note) => note.midi < computerKeyboardBase - 12 || note.midi > computerKeyboardBase + 12,
    );
  const handleMeasureClick = useCallback(
    (measure: number, extendRange: boolean) => {
      if (loadState.phase !== 'ready') return;
      const selected = Math.min(loadState.timeline.measureCount, Math.max(1, measure));
      if (extendRange && isSectionPractice) {
        setStartMeasure(Math.min(startMeasure, selected));
        setEndMeasure(Math.max(startMeasure, selected));
        setRangeSelectionTarget('end');
      } else if (!isSectionPractice) {
        setStartMeasure(selected);
        setEndMeasure(selected);
        setIsSectionPractice(true);
        setRangeSelectionTarget('end');
      } else if (rangeSelectionTarget === 'start') {
        setStartMeasure(selected);
        setEndMeasure(selected);
        setRangeSelectionTarget('end');
      } else if (selected < startMeasure) {
        setStartMeasure(selected);
        setEndMeasure(startMeasure);
      } else {
        setEndMeasure(selected);
      }
    },
    [loadState, rangeSelectionTarget, isSectionPractice, startMeasure],
  );

  if (loadState.phase === 'loading') {
    return (
      <div className="sc-page">
        <main className="sc-container sc-container--form" aria-busy="true">
          <div className="sc-skeleton sc-skeleton--hero" />
        </main>
      </div>
    );
  }

  if (!scoreId || loadState.phase === 'error') {
    return (
      <div className="sc-page">
        <main className="sc-container sc-container--form">
          <section className="sc-empty" role="alert">
            <h1>{t(loadError ? 'studioPlayer.errors.load' : 'studioPlayer.errors.invalidScore')}</h1>
            <Link className="sc-btn sc-btn--primary" to={scoreId ? `/scores/${scoreId}` : '/scores'}>
              {t('studioPlayer.backToScore')}
            </Link>
          </section>
        </main>
      </div>
    );
  }

  const { score, xml, timeline } = loadState;
  // bản không có part 2 khuông (giai điệu, từng bè) thì không có tay trái / phải để chọn (ST-13)
  const hasHands = timeline.notes.some((note) => note.hand !== null);
  // đồng hồ và tiến độ đứng ở 0 trong lúc đếm ngược (thời gian luyện âm)
  const elapsedSeconds = Math.floor(Math.max(0, elapsedMs) / 1000);
  const countdownSeconds = session?.mode === 'FREE_RUN' && elapsedMs < 0 ? Math.ceil(-elapsedMs / 1000) : 0;
  const activeSchedule = sessionSchedule ?? previewSchedule;
  const practiceElapsedMs = session?.mode === 'WAIT' ? waitVisualElapsedMs : elapsedMs;
  // vị trí đang chơi trên bản nhạc: nốt cuối cùng đã tới giờ (nốt rơi chạm vạch) trong lịch đang chạy
  const scorePlayhead = (() => {
    if (!session || !showSessionScore || !activeSchedule || practiceElapsedMs < 0) return null;
    const visual = activeSchedule.visualNotes;
    let low = 0;
    let high = visual.length - 1;
    let found = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (visual[mid].expectedMs <= practiceElapsedMs) {
        found = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    if (found < 0) return null;
    const current = visual[found];
    const note = timeline.notes.find((item) => item.id === current.noteId);
    const measure = timeline.measures.find((item) => item.index === current.measure);
    if (!note || !measure) return null;
    // nhắc lại đã mở: lượt phát thứ hai của ô 1 vẫn tô ở ô 1 trên bản nhạc
    return { measure: measure.source ?? current.measure, beatOffset: Math.max(0, note.startBeat - measure.startBeat) };
  })();
  const progress =
    session && scoreDuration > 0 ? Math.min(100, Math.max(0, (practiceElapsedMs / scoreDuration) * 100)) : 0;
  const hasNotesOutsideKeyboard = activeSchedule?.visualNotes.some(
    (note) => note.midi < STUDIO_PIANO_MIN_MIDI || note.midi > STUDIO_PIANO_MAX_MIDI,
  );
  const keyboardNotes = Object.entries(STUDIO_KEYBOARD_MAP)
    .sort((left, right) => left[1] - right[1])
    .map(([key, semitone]) => ({
      key: key.toUpperCase(),
      note: noteName(computerKeyboardBase + semitone),
      hand: semitone < 0 ? 'LEFT' : 'RIGHT',
    }));

  // Bản nhạc xem trước: lúc thiết lập nằm chung cột trái với thẻ thiết lập (cột tự cuộn), lúc đang luyện ở dưới vùng luyện
  const selectedMeasureRange = isSectionPractice ? { start: startMeasure, end: endMeasure } : null;
  const scoreVisible = session ? showSessionScore : showScoreSheet;
  const scoreSizeKey = showWaterfall ? 'scoreWithNotes' : 'score';
  const scoreSize = panelSizes[scoreSizeKey];
  const resizePanel = (key: keyof StudioPanelSizes, value: number | null) => {
    const next = { ...panelSizes, [key]: value };
    setPanelSizes(next);
    savePanelSizes(next);
  };

  const scorePanel = (
    <section
      className={`studio-player__score${!session && !scoreVisible ? ' is-collapsed' : ''}${session && !scoreVisible ? ' is-hidden' : ''}`}
    >
      <div className="studio-player__section-head">
        <div>
          <h2>
            {t('studioPlayer.score.title')}
            <InfoHint
              text={[t('studioPlayer.score.subtitle'), !session && scoreVisible && t('studioPlayer.score.selectHint')]
                .filter(Boolean)
                .join(' ')}
            />
          </h2>
        </div>
        {isSectionPractice && !session && scoreVisible && (
          <span className="sc-chip sc-chip--accent">
            {t('studioPlayer.score.measureRange', { start: startMeasure, end: endMeasure })}
          </span>
        )}
        <button
          type="button"
          className="sc-btn sc-btn--sm"
          aria-pressed={scoreVisible}
          onClick={() => (session ? setShowSessionScore((value) => !value) : setShowScoreSheet((value) => !value))}
        >
          <Icon name="eye" size={16} />
          {scoreVisible ? t('studioPlayer.score.hide') : t('studioPlayer.score.show')}
        </button>
      </div>
      {scoreVisible && (
        <MusicXmlViewer
          xml={xml}
          firstMeasure={session && isSectionPractice ? startMeasure : undefined}
          lastMeasure={session && isSectionPractice ? endMeasure : undefined}
          playhead={scorePlayhead}
          followLine={Boolean(session)}
          selectedMeasureRange={selectedMeasureRange}
          onMeasureClick={!session ? handleMeasureClick : undefined}
        />
      )}
    </section>
  );

  return (
    <div
      className={`sc-page studio-player${session ? ' studio-player--fullscreen' : ''}${session && showSessionScore ? ' has-score-panel' : ''}${session && !showWaterfall ? ' no-waterfall' : ''}`}
      style={
        {
          // chỉ đặt khi người dùng đã kéo; chưa kéo thì CSS giữ tỉ lệ mặc định
          ...(scoreSize !== null && { '--studio-score-h': `${scoreSize}dvh` }),
          ...(panelSizes.piano !== null && { '--studio-piano-h': `${panelSizes.piano}dvh` }),
        } as CSSProperties
      }
    >
      <main className="sc-container">
        <header className="studio-player__header">
          <Link
            className="studio-player__back"
            to={`/scores/${score.id}`}
            title={t('studioPlayer.backToScore')}
            aria-label={t('studioPlayer.backToScore')}
          >
            <Icon name="arrowLeft" size={18} />
          </Link>
          {/* tên bài to, thông tin phụ là các thẻ có biểu tượng (không ghép chuỗi bằng dấu chấm giữa) */}
          <div className="studio-player__heading">
            <h1 className="sc-title-clamp" title={score.title}>
              {score.title}
              <InfoHint text={t('studioPlayer.eyebrow')} />
            </h1>
            <ul className="studio-player__facts">
              <li>
                <Icon name="user" size={14} />
                {score.composer || t('studioPlayer.unknownComposer')}
              </li>
              <li>
                <Icon name="layers" size={14} />
                {timeline.measureCount} {t('studioPlayer.measures')}
              </li>
            </ul>
          </div>
          <Link className="studio-player__history" to="/practice-history">
            <Icon name="clock" size={16} />
            {t('studioReport.history.open')}
          </Link>
        </header>

        {/* lúc thiết lập, hai tùy chọn hiển thị nằm trong thẻ Thiết lập (hàng tùy chọn); khối riêng này chỉ hiện khi đang luyện */}
        {session && (
          <section className="studio-player__display-options" aria-label={t('studioPlayer.display.title')}>
            <strong>{t('studioPlayer.display.title')}</strong>
            <label>
              <input
                type="checkbox"
                checked={showWaterfall}
                onChange={(event) => setShowWaterfall(event.target.checked)}
              />
              <span>{t('studioPlayer.display.waterfall')}</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={showKeyboard}
                disabled={Boolean(session && inputSource === 'TOUCH')}
                onChange={(event) => setShowKeyboard(event.target.checked)}
              />
              <span>{t('studioPlayer.display.keyboard')}</span>
            </label>
          </section>
        )}

        {!session && isAutoStarting && !activeSession ? (
          <section className="studio-player__auto-start" role="status" aria-live="polite">
            <Icon name="activity" size={22} />
            <p>{t('studioPlayer.session.startingAgain')}</p>
          </section>
        ) : !session ? (
          <div className="studio-player__side">
            <section className="studio-player__setup">
              <div className="studio-player__setup-copy">
                <h2>
                  {t('studioPlayer.setup.title')}
                  <InfoHint text={t('studioPlayer.setup.description')} />
                </h2>
              </div>
              <div className="studio-player__controls">
                {/* chế độ: hai thẻ lớn có biểu tượng và mô tả ngắn thay cho ô chọn */}
                <fieldset className="studio-player__field">
                  <legend>{t('studioPlayer.setup.mode')}</legend>
                  <div className="studio-player__modes">
                    {(
                      [
                        ['FREE_RUN', 'play'],
                        ['WAIT', 'clock'],
                      ] as const
                    ).map(([value, icon]) => {
                      const disabled = value === 'WAIT' && inputSource === 'MIC';
                      return (
                        <label
                          key={value}
                          className={`studio-player__mode-card${mode === value ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}
                        >
                          <input
                            type="radio"
                            name="studio-mode"
                            value={value}
                            checked={mode === value}
                            disabled={disabled}
                            onChange={() => setMode(value)}
                          />
                          <span className="studio-player__mode-icon" aria-hidden="true">
                            <Icon name={icon} size={18} />
                          </span>
                          <strong>
                            {t(`studioReport.mode.${value}`)}
                            <InfoHint
                              text={t(
                                value === 'WAIT' ? 'studioPlayer.setup.waitHint' : 'studioPlayer.setup.freeRunHint',
                              )}
                            />
                          </strong>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
                <fieldset className="studio-player__field">
                  <legend>{t('studioPlayer.setup.input')}</legend>
                  <div className="studio-player__segmented studio-player__inputs">
                    {(
                      [
                        ['MIDI', 'sliders', 'studioPlayer.setup.midiKeyboard'],
                        ['KEYBOARD', 'type', 'studioPlayer.setup.computerKeyboard'],
                        ['TOUCH', 'select', 'studioPlayer.setup.touchKeyboard'],
                        ['MIC', 'activity', 'studioPlayer.setup.microphone'],
                      ] as const
                    ).map(([value, icon, label]) => (
                      <label key={value} className={inputSource === value ? 'is-active' : undefined}>
                        <input
                          type="radio"
                          name="studio-input"
                          value={value}
                          checked={inputSource === value}
                          onChange={() => {
                            setInputSource(value);
                            if (value === 'MIC') setMode('FREE_RUN');
                          }}
                        />
                        <Icon name={icon} size={15} />
                        <span>{t(label)}</span>
                      </label>
                    ))}
                  </div>
                  {inputSource === 'MIDI' && (
                    <p className="studio-player__field-hint" role="status">
                      {midiStatus === null
                        ? t('studioPlayer.setup.midi.connecting')
                        : midiStatus.state === 'unsupported'
                          ? t('studioPlayer.setup.midi.unsupported')
                          : midiStatus.state === 'denied'
                            ? t('studioPlayer.setup.midi.denied')
                            : midiStatus.devices.length === 0
                              ? t('studioPlayer.setup.midi.none')
                              : t('studioPlayer.setup.midi.ready', { devices: midiStatus.devices.join(', ') })}
                    </p>
                  )}
                  {inputSource === 'MIDI' && (
                    <MidiDevicePicker
                      status={midiStatus}
                      value={midiDeviceId}
                      onChange={(id) => {
                        saveStudioSettings({ midiDeviceId: id });
                        setMidiDeviceId(id);
                      }}
                    />
                  )}
                  {inputSource === 'MIC' && (
                    <p className="studio-player__field-hint" role="status">
                      {micModel === null
                        ? t('studioPlayer.setup.micModel.loading')
                        : micModel.status === 'error'
                          ? t('studioPlayer.setup.micModel.error')
                          : micModel.backend === 'cpu'
                            ? t('studioPlayer.setup.micModel.slow')
                            : t('studioPlayer.setup.micModel.ready')}
                    </p>
                  )}
                </fieldset>
                {hasHands && (
                  <fieldset className="studio-player__field">
                    <legend>{t('studioPlayer.setup.hands')}</legend>
                    <div className="studio-player__segmented studio-player__hands">
                      {(
                        [
                          ['LEFT_ONLY', 'is-left', 'studioPlayer.setup.leftHand'],
                          ['BOTH', 'is-both', 'studioPlayer.setup.bothHands'],
                          ['RIGHT_ONLY', 'is-right', 'studioPlayer.setup.rightHand'],
                        ] as const
                      ).map(([value, dot, label]) => (
                        <label key={value} className={handMode === value ? 'is-active' : undefined}>
                          <input
                            type="radio"
                            name="studio-hands"
                            value={value}
                            checked={handMode === value}
                            onChange={() => setHandMode(value)}
                          />
                          <i className={`studio-player__hand-dot ${dot}`} aria-hidden="true" />
                          <span>{t(label)}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
                <div className="studio-player__tempo">
                  <div className="studio-player__tempo-head">
                    <label htmlFor="studio-tempo">{t('studioPlayer.setup.tempo')}</label>
                    <output htmlFor="studio-tempo">
                      {t('studioPlayer.setup.tempoBpm', { bpm: selectedTempoBpm })}
                    </output>
                  </div>
                  <input
                    id="studio-tempo"
                    type="range"
                    min={minimumTempoBpm}
                    max={maximumTempoBpm}
                    step={Math.max(1, Math.round(baseTempoBpm / 100))}
                    value={selectedTempoBpm}
                    style={
                      {
                        '--fill': `${((selectedTempoBpm - minimumTempoBpm) / (maximumTempoBpm - minimumTempoBpm)) * 100}%`,
                      } as CSSProperties
                    }
                    onChange={(event) => setTempoFromBpm(Number(event.target.value))}
                  />
                  <div className="studio-player__tempo-presets">
                    {tempoPresets.map(({ bpm, percent }) => (
                      <button
                        key={percent}
                        type="button"
                        className={tempoPercent === percent ? 'is-active' : undefined}
                        aria-pressed={tempoPercent === percent}
                        aria-label={t('studioPlayer.setup.tempoBpm', { bpm })}
                        onClick={() => setTempoFromBpm(bpm)}
                      >
                        {bpm}
                      </button>
                    ))}
                  </div>
                  <div className="studio-player__tempo-volume">
                    <div className="studio-player__tempo-head">
                      <label htmlFor="studio-metronome-volume">
                        {t('studioPlayer.setup.metronomeVolume')}
                        <InfoHint text={t('studioPlayer.setup.metronomeHint')} />
                      </label>
                      <output htmlFor="studio-metronome-volume">{metronomeVolume}%</output>
                    </div>
                    <input
                      id="studio-metronome-volume"
                      type="range"
                      min="0"
                      max="100"
                      step="5"
                      value={metronomeVolume}
                      style={{ '--fill': `${metronomeVolume}%` } as CSSProperties}
                      onChange={(event) => setMetronomeVolume(Number(event.target.value))}
                    />
                  </div>
                </div>
              </div>
              <fieldset className="studio-player__scope">
                <legend>{t('studioPlayer.setup.practiceScope')}</legend>
                <div className="studio-player__scope-options">
                  <label className={`studio-player__scope-card${!isSectionPractice ? ' is-active' : ''}`}>
                    <input
                      type="radio"
                      name="studio-practice-scope"
                      checked={!isSectionPractice}
                      onChange={() => setIsSectionPractice(false)}
                    />
                    <span>
                      <strong>
                        {t('studioPlayer.setup.fullScore')}
                        <InfoHint text={t('studioPlayer.setup.fullScoreHint')} />
                      </strong>
                    </span>
                  </label>
                  <label className={`studio-player__scope-card${isSectionPractice ? ' is-active' : ''}`}>
                    <input
                      type="radio"
                      name="studio-practice-scope"
                      checked={isSectionPractice}
                      onChange={() => {
                        setIsSectionPractice(true);
                        setRangeSelectionTarget('start');
                      }}
                    />
                    <span>
                      <strong>
                        {t('studioPlayer.setup.practiceSection')}
                        <InfoHint text={t('studioPlayer.setup.practiceSectionHint')} />
                      </strong>
                    </span>
                  </label>
                </div>
              </fieldset>
              {/* tùy chọn hiển thị nốt rơi và piano */}
              <div className="studio-player__options">
                <label className="studio-player__chip">
                  <input
                    type="checkbox"
                    checked={showWaterfall}
                    onChange={(event) => setShowWaterfall(event.target.checked)}
                  />
                  <span>{t('studioPlayer.display.waterfall')}</span>
                </label>
                <label className="studio-player__chip">
                  <input
                    type="checkbox"
                    checked={showKeyboard}
                    onChange={(event) => setShowKeyboard(event.target.checked)}
                  />
                  <span>{t('studioPlayer.display.keyboard')}</span>
                </label>
              </div>
              {isSectionPractice && (
                <div className="studio-player__range" role="group" aria-label={t('studioPlayer.setup.practiceSection')}>
                  <div className="studio-player__range-heading">
                    <strong>{t('studioPlayer.setup.selectedSection')}</strong>
                    <span className="sc-chip sc-chip--accent">
                      {t('studioPlayer.score.measureRange', { start: startMeasure, end: endMeasure })}
                    </span>
                  </div>
                  <div className="studio-player__range-targets">
                    <button
                      type="button"
                      className={`studio-player__range-target${rangeSelectionTarget === 'start' ? ' is-active' : ''}`}
                      aria-pressed={rangeSelectionTarget === 'start'}
                      onClick={() => setRangeSelectionTarget('start')}
                    >
                      <span>{t('studioPlayer.setup.fromMeasure')}</span>
                      <strong>{t('studioPlayer.setup.measureShort', { measure: startMeasure })}</strong>
                      <small>
                        {t(
                          rangeSelectionTarget === 'start'
                            ? 'studioPlayer.setup.selectingOnScore'
                            : 'studioPlayer.setup.changeOnScore',
                        )}
                      </small>
                    </button>
                    <button
                      type="button"
                      className={`studio-player__range-target${rangeSelectionTarget === 'end' ? ' is-active' : ''}`}
                      aria-pressed={rangeSelectionTarget === 'end'}
                      onClick={() => setRangeSelectionTarget('end')}
                    >
                      <span>{t('studioPlayer.setup.toMeasure')}</span>
                      <strong>{t('studioPlayer.setup.measureShort', { measure: endMeasure })}</strong>
                      <small>
                        {t(
                          rangeSelectionTarget === 'end'
                            ? 'studioPlayer.setup.selectingOnScore'
                            : 'studioPlayer.setup.changeOnScore',
                        )}
                      </small>
                    </button>
                  </div>
                  <p className="studio-player__range-hint" role="status">
                    {t(
                      rangeSelectionTarget === 'start'
                        ? 'studioPlayer.setup.selectStartHint'
                        : 'studioPlayer.setup.selectEndHint',
                    )}
                  </p>
                  <div className="studio-player__range-inputs">
                    <label>
                      <span>{t('studioPlayer.setup.fromMeasure')}</span>
                      <input
                        className="sc-input"
                        type="number"
                        min="1"
                        max={timeline.measureCount}
                        value={startMeasure}
                        onChange={(event) => {
                          const nextStart = Math.min(timeline.measureCount, Math.max(1, Number(event.target.value)));
                          setStartMeasure(nextStart);
                          setEndMeasure((current) => Math.max(current, nextStart));
                        }}
                      />
                    </label>
                    <label>
                      <span>{t('studioPlayer.setup.toMeasure')}</span>
                      <input
                        className="sc-input"
                        type="number"
                        min={startMeasure}
                        max={timeline.measureCount}
                        value={endMeasure}
                        onChange={(event) =>
                          setEndMeasure(
                            Math.min(timeline.measureCount, Math.max(startMeasure, Number(event.target.value))),
                          )
                        }
                      />
                    </label>
                  </div>
                </div>
              )}
              {activeSession && (
                <div className="studio-player__active-session-warning" role="alert">
                  <p>
                    {t(
                      activeSession.scoreId === scoreId
                        ? 'studioPlayer.recovery.sameScore'
                        : 'studioPlayer.recovery.otherScore',
                    )}
                  </p>
                  <button
                    type="button"
                    className="sc-btn"
                    disabled={busy}
                    onClick={() => setShowActiveSessionDialog(true)}
                  >
                    {t('studioPlayer.recovery.resolve')}
                  </button>
                </div>
              )}
              {/* các ghi chú xếp chồng cùng một ô lưới: ô luôn cao bằng ghi chú dài nhất nên đổi cách nhập không làm khung nhảy */}
              <div className="studio-player__note-slot">
                <p className="studio-player__note" hidden={inputSource !== 'MIC'}>
                  {t('studioPlayer.setup.microphoneHint')}
                </p>
                <p className="studio-player__note" hidden={!(inputSource === 'TOUCH' && !showKeyboard)}>
                  {t('studioPlayer.display.enableKeyboardForTouch')}
                </p>
              </div>
              {inputSource === 'MIC' && <StudioMicTester />}
              {loadState.phase === 'ready' && (
                <button
                  type="button"
                  className="sc-btn studio-player__preview"
                  disabled={busy || Boolean(activeSession)}
                  onClick={playPreview}
                >
                  <Icon name={isPlayingPreview ? 'volumeOff' : 'volume'} size={16} />
                  {isPlayingPreview ? t('studioPlayer.setup.stopPreview') : t('studioPlayer.setup.playPreview')}
                </button>
              )}
              <button
                type="button"
                className="sc-btn sc-btn--primary studio-player__start"
                disabled={busy || Boolean(activeSession) || (inputSource === 'TOUCH' && !showKeyboard)}
                onClick={() => void startSession()}
              >
                <Icon name="play" size={18} />
                {activeSession
                  ? t('studioPlayer.recovery.resolveFirst')
                  : busy
                    ? t('studioPlayer.setup.starting')
                    : t('studioPlayer.setup.start')}
              </button>
            </section>
          </div>
        ) : (
          <section className="studio-player__session">
            <div className="studio-player__session-head">
              {/* trạng thái + tên bài + chế độ trên một hàng: viên thuốc "đang luyện" có biểu tượng nhịp, thẻ chế độ có biểu tượng */}
              <div className="studio-player__session-title">
                <span className="studio-player__live">
                  <Icon name="activity" size={14} />
                  {t('studioPlayer.session.live')}
                </span>
                <h2>{score.title}</h2>
                <span className="studio-player__session-mode">
                  <Icon name={session.mode === 'WAIT' ? 'clock' : 'play'} size={13} />
                  {t(`studioReport.mode.${session.mode}`)}
                </span>
              </div>
              <div className="studio-player__timer" aria-live="off">
                <Icon name="clock" size={16} />
                <span>
                  {String(Math.floor(elapsedSeconds / 60)).padStart(2, '0')}:
                  {String(elapsedSeconds % 60).padStart(2, '0')}
                </span>
              </div>
              <div className="studio-player__session-actions">
                <button
                  type="button"
                  className="sc-btn"
                  disabled={busy || (!isPaused && elapsedMs < 0)}
                  aria-pressed={isPaused}
                  title={!isPaused && elapsedMs < 0 ? t('studioPlayer.session.pauseAfterCountIn') : undefined}
                  onClick={() => (isPaused ? resumeSession() : pauseSession())}
                >
                  <Icon name={isPaused ? 'play' : 'pause'} size={16} />
                  {isPaused ? t('studioPlayer.session.resume') : t('studioPlayer.session.pause')}
                </button>
                <button type="button" className="sc-btn" disabled={busy} onClick={() => void restartSession()}>
                  <Icon name="refresh" size={16} />
                  {busy ? t('studioPlayer.session.restarting') : t('studioPlayer.session.restart')}
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn--danger"
                  disabled={busy}
                  onClick={() => void abortSession()}
                >
                  <Icon name="x" size={16} />
                  {t('studioPlayer.session.abort')}
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn--primary"
                  disabled={busy}
                  onClick={() => void finishSession(false)}
                >
                  <Icon name="check" size={16} />
                  {busy ? t('studioPlayer.session.saving') : t('studioPlayer.session.finish')}
                </button>
              </div>
            </div>
            <div
              className="studio-player__progress"
              role="progressbar"
              aria-label={t('studioPlayer.session.progress')}
              aria-valuenow={Math.round(progress)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              {/* thanh tiến độ co giãn bằng transform (không animate width) */}
              <span style={{ transform: `scaleX(${progress / 100})` }} />
            </div>
          </section>
        )}

        {activeSchedule && (session || showWaterfall || showKeyboard) && (
          <section className={`studio-player__practice-board${session ? ' is-fullscreen' : ''}`}>
            <div className="studio-player__practice-heading">
              <div>
                <h2>{t(showWaterfall ? 'studioPlayer.waterfall.title' : 'studioPlayer.keyboard.title')}</h2>
                {showWaterfall && (
                  <p>
                    {t(session?.mode === 'WAIT' ? 'studioPlayer.waterfall.waitHint' : 'studioPlayer.waterfall.hint')}
                  </p>
                )}
              </div>
              <div className="studio-player__practice-controls">
                <span className="studio-player__piano-range">{t('studioPlayer.keyboard.range')}</span>
                <button type="button" className="sc-btn sc-btn--sm" onClick={() => setShowKeyboardGuide(true)}>
                  <Icon name="helpCircle" size={15} />
                  {t('studioPlayer.keyboardGuide.open')}
                </button>
                {session && (
                  <button
                    type="button"
                    className="sc-btn sc-btn--sm"
                    aria-pressed={showSessionScore}
                    onClick={() => setShowSessionScore((value) => !value)}
                  >
                    <Icon name="eye" size={16} />
                    {showSessionScore ? t('studioPlayer.score.hide') : t('studioPlayer.score.show')}
                  </button>
                )}
                {showWaterfall && (
                  <div className="studio-player__hand-legend" aria-label={t('studioPlayer.waterfall.legend')}>
                    <span className="is-right-hand">{t('studioPlayer.setup.rightHand')}</span>
                    <span className="is-left-hand">{t('studioPlayer.setup.leftHand')}</span>
                  </div>
                )}
              </div>
            </div>

            {hasNotesOutsideKeyboard && <p className="studio-player__note">{t('studioPlayer.keyboard.rangeHint')}</p>}
            {session && inputSource === 'KEYBOARD' && (
              <p className="studio-player__note" role="status">
                {t('studioPlayer.keyboard.computerRange', {
                  from: noteName(computerKeyboardBase - 12),
                  to: noteName(computerKeyboardBase + 12),
                })}
                {keyboardMissesNotes && ` ${t('studioPlayer.keyboard.outOfRange')}`}
              </p>
            )}

            <div
              className={[
                'studio-player__aligned-pitch',
                !showKeyboard ? 'is-waterfall-only' : '',
                !showWaterfall ? 'is-keyboard-only' : '',
                session && showWaterfall && showKeyboard ? 'has-splitter' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {countdownSeconds > 0 && (
                <div className="studio-player__countdown" role="status" aria-live="assertive">
                  <span>{t('studioPlayer.session.getReady')}</span>
                  <strong key={countdownSeconds}>{countdownSeconds}</strong>
                </div>
              )}
              {showWaterfall && (
                <StudioWaterfall
                  notes={activeSchedule.visualNotes}
                  elapsedMs={practiceElapsedMs}
                  feedbackElapsedMs={elapsedMs}
                  durationMs={activeSchedule.durationMs}
                  loop={false}
                  feedback={visualFeedback}
                  waitForInput={session?.mode === 'WAIT'}
                />
              )}
              {session && showWaterfall && showKeyboard && (
                <StudioSplitter
                  label={t('studioPlayer.display.resizePiano')}
                  target=".studio-player__piano-keys"
                  donor=".studio-player__waterfall"
                  min={44}
                  donorMin={40}
                  direction={-1}
                  value={panelSizes.piano ?? 11}
                  onResize={(value) => resizePanel('piano', value)}
                />
              )}
              {showKeyboard && (
                <StudioVirtualPiano
                  inputSource={inputSource}
                  active={!busy && !isPaused}
                  busy={busy || isPaused}
                  elapsedMs={elapsedMs}
                  feedback={visualFeedback}
                  onPlayNote={onPlayNote}
                  guideNotes={activeSchedule.visualNotes}
                  guideElapsedMs={practiceElapsedMs}
                  guideDurationMs={activeSchedule.durationMs}
                  guideLoop={false}
                  computerKeyboardBase={computerKeyboardBase}
                  heldMidis={heldMidis}
                />
              )}
              {isPaused && (
                <div className="studio-player__paused-overlay" role="status">
                  <Icon name="pause" size={24} />
                  <strong>{t('studioPlayer.session.paused')}</strong>
                </div>
              )}
            </div>

            {session && (
              <div className="studio-player__live-report" role="status" aria-live="polite">
                <div className="studio-player__latest-result">
                  <span>{t('studioPlayer.session.lastResult')}</span>
                  <strong className={lastResult ? `is-${lastResult.toLowerCase().replace('_', '-')}` : ''}>
                    {lastResult
                      ? t(`studioPlayer.results.${lastWrongOctave ? 'WRONG_OCTAVE' : lastResult}`)
                      : t(
                          session.inputSource === 'MIC'
                            ? 'studioPlayer.session.microphonePrompt'
                            : session.mode === 'WAIT'
                              ? 'studioPlayer.session.waitPrompt'
                              : 'studioPlayer.session.playPrompt',
                        )}
                  </strong>
                </div>
                {session.inputSource === 'MIC' && (
                  <p className="studio-player__mic-status" role="status">
                    {isPaused
                      ? t('studioPlayer.session.microphonePaused')
                      : t('studioPlayer.session.microphoneStatus', {
                          latency: micLatencyMs === null ? '—' : `${(micLatencyMs / 1000).toFixed(1)}s`,
                        })}
                  </p>
                )}
                <div className="studio-player__counts">
                  {(
                    [
                      ['PERFECT', 'perfect', 'perfect'],
                      ['EARLY', 'early', 'early'],
                      ['LATE', 'late', 'late'],
                      ['WRONG_PITCH', 'wrong-pitch', 'wrongPitch'],
                      ['MISSED', 'missed', 'missed'],
                    ] as const
                  ).map(([result, kind, label]) => (
                    <span className={`studio-player__count is-${kind}`} key={result}>
                      {/* key theo số đếm: mỗi lần tăng, thẻ nảy nhẹ một lần */}
                      <strong key={counts[result]}>{counts[result]}</strong>
                      <span>{t(`studioReport.counts.${label}`)}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {!isAutoStarting && scorePanel}
        {session && showSessionScore && (showWaterfall || showKeyboard) && (
          <StudioSplitter
            className="is-score"
            label={t('studioPlayer.display.resizeScore')}
            target=".studio-player__score"
            donor={showWaterfall ? '.studio-player__waterfall' : '.studio-player__piano-keys'}
            min={100}
            donorMin={showWaterfall ? 40 : 44}
            direction={1}
            value={scoreSize ?? (showWaterfall ? 38 : 66.7)}
            onResize={(value) => resizePanel(scoreSizeKey, value)}
          />
        )}
      </main>
      {showKeyboardGuide && (
        <Modal title={t('studioPlayer.keyboardGuide.title')} onClose={() => setShowKeyboardGuide(false)}>
          <div className="studio-player__guide-content">
            <div className="studio-player__guide-section">
              <h3
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  margin: '0 0 0.5rem',
                  fontSize: '1.05rem',
                }}
              >
                <Icon
                  name={inputSource === 'KEYBOARD' ? 'type' : inputSource === 'TOUCH' ? 'select' : 'activity'}
                  size={18}
                />
                <span>
                  {t(
                    `studioPlayer.setup.${inputSource === 'KEYBOARD' ? 'computerKeyboard' : inputSource === 'TOUCH' ? 'touchKeyboard' : 'microphone'}`,
                  )}
                </span>
                <span className="sc-chip sc-chip--accent" style={{ fontSize: '0.75rem' }}>
                  {t('studioPlayer.session.live')}
                </span>
              </h3>
              {inputSource === 'KEYBOARD' && (
                <>
                  <p>{t('studioPlayer.keyboardGuide.keyboardDesc')}</p>
                  <div className="studio-player__computer-key-map">
                    {keyboardNotes.map(({ key, note, hand }) => (
                      <span
                        className={`studio-player__computer-key is-${hand === 'LEFT' ? 'left' : 'right'}-hand`}
                        key={key}
                      >
                        <kbd>{key}</kbd>
                        <span>{note}</span>
                      </span>
                    ))}
                  </div>
                  <p style={{ marginTop: '0.5rem', fontSize: '0.85rem', color: 'var(--ui-text-2)' }}>
                    💡 <em>{t('studioPlayer.keyboardGuide.stepRange')}</em>
                  </p>
                </>
              )}
              {inputSource === 'TOUCH' && <p>{t('studioPlayer.keyboardGuide.touchDesc')}</p>}
              {inputSource === 'MIC' && <p>{t('studioPlayer.keyboardGuide.micDesc')}</p>}
            </div>

            <div
              className="studio-player__guide-section"
              style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid var(--ui-border)' }}
            >
              <h4 style={{ margin: '0 0 0.4rem', fontSize: '0.95rem' }}>{t('studioPlayer.keyboardGuide.handsDesc')}</h4>
              <ol style={{ margin: '0', paddingLeft: '1.25rem' }}>
                <li>{t('studioPlayer.keyboardGuide.stepPlay')}</li>
                <li>{t('studioPlayer.keyboardGuide.stepFeedback')}</li>
              </ol>
            </div>

            <div className="sc-modal__actions">
              <button type="button" className="sc-btn sc-btn--primary" onClick={() => setShowKeyboardGuide(false)}>
                {t('common.close')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {showActiveSessionDialog && activeSession && (
        <Modal
          title={t('studioPlayer.recovery.title')}
          onClose={() => {
            if (!busy) setShowActiveSessionDialog(false);
          }}
        >
          <div className="studio-player__guide-content">
            <p>
              {t(
                activeSession.scoreId === scoreId
                  ? 'studioPlayer.recovery.sameScoreConfirm'
                  : 'studioPlayer.recovery.otherScoreConfirm',
              )}
            </p>
            <p>{t('studioPlayer.recovery.warning')}</p>
            <div className="sc-modal__actions">
              <button
                type="button"
                className="sc-btn"
                disabled={busy}
                onClick={() => setShowActiveSessionDialog(false)}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="sc-btn sc-btn--danger-solid"
                disabled={busy}
                onClick={() => void clearActiveSession()}
              >
                {busy ? t('studioPlayer.recovery.aborting') : t('studioPlayer.recovery.abort')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {completedSessionId && (
        <Modal
          title={t('studioPlayer.session.completedTitle')}
          className="studio-player__completion-modal"
          onClose={() => {
            const sessionId = completedSessionId;
            setCompletedSessionId(null);
            navigate(`/studio/sessions/${sessionId}/report`);
          }}
        >
          <div className="studio-player__completion">
            <p>{t('studioPlayer.session.completedMessage')}</p>
            <p className="studio-player__completion-countdown" aria-live="polite">
              {t('studioPlayer.session.viewEvaluationCountdown', { seconds: redirectCountdown })}
            </p>
            <div className="studio-player__completion-actions">
              <button
                type="button"
                className="sc-btn sc-btn--primary"
                onClick={() => {
                  const sessionId = completedSessionId;
                  setCompletedSessionId(null);
                  navigate(`/studio/sessions/${sessionId}/report`);
                }}
              >
                {t('studioPlayer.session.viewEvaluation')}
              </button>
              <button
                type="button"
                className="sc-btn"
                disabled={busy}
                onClick={() => {
                  setCompletedSessionId(null);
                  setIsAutoStarting(true);
                  void startSession();
                }}
              >
                <Icon name="refresh" size={16} />
                {t('studioPlayer.session.practiceAgain')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
