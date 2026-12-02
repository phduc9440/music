import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { connectMidi } from '../../player/engine/webMidiInput';
import type { MidiStatus } from '../../player/engine/webMidiInput';
import { scheduleClick } from '../../player/engine/metronome';
import { playPianoNote } from '../../../utils/pianoSynth';
import {
  beatUnits,
  MAX_MEASURES,
  measureUnits,
  measuresFor,
  quantize,
  stepLength,
  stepTracks,
  unitMs,
  unitsOf,
} from './recording';
import type {
  DurationChoice,
  DurationType,
  PedalEvent,
  PlayedNote,
  QuantizeGrid,
  RecordSettings,
  StepEntry,
  Tracks,
} from './recording';

export type RecordMode = 'realtime' | 'step';
/** idle: chưa ghi / đã dừng; countin: đang đếm vào một ô; recording: đang ghi theo nhịp. */
export type RecorderPhase = 'idle' | 'countin' | 'recording';

/** Độ trễ trước tiếng gõ đầu tiên, để kịp hẹn giờ âm thanh (giây). */
const START_DELAY_S = 0.15;
/** Hẹn trước tiếng gõ trong khoảng này (giây), quét mỗi SCHEDULE_MS. */
const LOOKAHEAD_S = 0.12;
const SCHEDULE_MS = 25;
/** Nhấn trước phách 1 trong khoảng này (đơn vị, tức một nốt móc ba = nửa nốt móc kép) vẫn được ghi vào phách 1. */
const EARLY_TOLERANCE_UNITS = 3;
/** Phím số chọn trường độ, giống MuseScore (phím 1 của MuseScore là nốt 1/64, ở đây không có). */
export const STEP_SHORTCUTS: Readonly<Record<string, DurationType>> = {
  '2': '32nd',
  '3': '16th',
  '4': 'eighth',
  '5': 'quarter',
  '6': 'half',
  '7': 'whole',
};
/** Vẽ lại phần xem trước khi đang ghi (phím đang giữ kéo dài dần). */
const PREVIEW_TICK_MS = 400;

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * Trạng thái và thao tác của trang ghi từ đàn: nhận phím từ đàn MIDI thật (Web MIDI), phát tiếng piano, và ghi theo một trong hai cách của {@link RecordMode}. Kết quả là {@link Tracks} để trang dựng MusicXML.
 */
export function useMidiRecorder(settings: RecordSettings) {
  const [midiStatus, setMidiStatus] = useState<MidiStatus | null>(null);
  const [mode, setModeState] = useState<RecordMode>('realtime');
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [grid, setGrid] = useState<QuantizeGrid>('sixteenth');
  const [metronome, setMetronome] = useState(true);
  const [notes, setNotes] = useState<PlayedNote[]>([]);
  /** Các lần nhấn / nhả pedal vang (CC64) lúc đang ghi theo nhịp, cùng gốc thời gian với notes. */
  const [pedal, setPedal] = useState<PedalEvent[]>([]);
  const [entries, setEntries] = useState<StepEntry[]>([]);
  const [stepChoice, setStepChoice] = useState<DurationChoice>({ type: 'quarter', dotted: false });
  const [held, setHeld] = useState<number[]>([]);
  /** Thời điểm hiện tại (ms, cùng gốc với PlayedNote) khi đang ghi; dùng cho phím còn đang giữ. */
  const [nowMs, setNowMs] = useState(0);
  /** Phách đang đếm vào (1..n), 0 khi không đếm. */
  const [countIn, setCountIn] = useState(0);
  const [limitReached, setLimitReached] = useState(false);

  // Bản sao mới nhất cho các trình nghe sự kiện (đàn MIDI, phím) không phải gắn lại mỗi lần render
  const live = useRef({ mode, phase, stepChoice, settings, entries });
  useEffect(() => {
    live.current = { mode, phase, stepChoice, settings, entries };
  });
  const heldRef = useRef(new Set<number>());
  /** Phím Shift đang giữ (chế độ từng nốt): phím đàn bấm lúc này vào hợp âm vừa ghi. */
  const shiftRef = useRef(false);
  /** Chế độ từng nốt: còn phím đang giữ từ lúc bắt đầu bước hiện tại thì phím mới vào cùng hợp âm. */
  const chordOpenRef = useRef(false);
  const startPerfRef = useRef(0);
  const offsetMsRef = useRef(0);
  const ctxRef = useRef<AudioContext | null>(null);
  const timersRef = useRef<number[]>([]);

  const hasContent = mode === 'realtime' ? notes.length > 0 : entries.length > 0;

  const tracks: Tracks = useMemo(() => {
    if (mode === 'step') return stepTracks(entries, settings);
    const lastOff = notes.reduce((max, n) => Math.max(max, n.off ?? n.on), 0);
    const lastPedal = pedal.reduce((max, e) => Math.max(max, e.at), 0);
    return quantize(notes, settings, grid, phase === 'idle' ? Math.max(lastOff, lastPedal) : nowMs, pedal);
  }, [mode, entries, notes, pedal, settings, grid, phase, nowMs]);

  const measureCount = useMemo(() => measuresFor(tracks, settings), [tracks, settings]);

  const stopTimers = useCallback(() => {
    timersRef.current.forEach((id) => {
      window.clearInterval(id);
      window.clearTimeout(id);
    });
    timersRef.current = [];
  }, []);

  /** Dừng ghi theo nhịp: phím còn giữ coi như nhả lúc này. */
  const stop = useCallback(() => {
    stopTimers();
    const at = performance.now() - startPerfRef.current + offsetMsRef.current;
    setNotes((prev) => prev.map((n) => (n.off === null ? { ...n, off: Math.max(n.on, at) } : n)));
    // Pedal còn giữ lúc dừng: coi như nhả lúc này
    setPedal((prev) => (prev.length > 0 && prev[prev.length - 1].down ? [...prev, { at, down: false }] : prev));
    setCountIn(0);
    setPhase('idle');
  }, [stopTimers]);

  const noteOn = useCallback((midi: number, velocity = 0.8) => {
    playPianoNote(midi, velocity);
    heldRef.current.add(midi);
    setHeld([...heldRef.current]);
    const { mode: m, phase: p, stepChoice: choice, settings: s, entries: list } = live.current;

    if (m === 'step') {
      const last = list[list.length - 1];
      // Còn phím đang giữ từ đầu bước này, hoặc đang giữ Shift (như MuseScore): thêm vào hợp âm vừa ghi
      if ((chordOpenRef.current || shiftRef.current) && last && last.pitches.length > 0) {
        if (!last.pitches.includes(midi)) {
          setEntries([...list.slice(0, -1), { ...last, pitches: [...last.pitches, midi] }]);
        }
        return;
      }
      const length = unitsOf(choice);
      if (stepLength(list) + length > MAX_MEASURES * measureUnits(s.beats, s.beatType)) {
        setLimitReached(true);
        return;
      }
      chordOpenRef.current = true;
      setEntries([...list, { pitches: [midi], length }]);
      return;
    }

    if (p === 'idle') return; // theo nhịp mà chưa bấm Ghi: chỉ phát tiếng để thử đàn
    const elapsed = performance.now() - startPerfRef.current;
    // Nhấn sớm một chút trước phách 1 (bắt nhịp) vẫn tính vào phách 1; sớm hơn thế là đang đếm vào: chỉ phát tiếng,
    // không ghi (khi Ghi tiếp, nốt đó sẽ rơi vào cuối phần đã ghi)
    if (elapsed < -EARLY_TOLERANCE_UNITS * unitMs(s.tempoBpm)) return;
    const on = elapsed + offsetMsRef.current;
    setNotes((prev) => [...prev, { midi, on, off: null }]);
  }, []);

  const noteOff = useCallback((midi: number) => {
    heldRef.current.delete(midi);
    setHeld([...heldRef.current]);
    if (heldRef.current.size === 0) chordOpenRef.current = false;
    if (live.current.mode !== 'realtime' || live.current.phase === 'idle') return;
    const off = performance.now() - startPerfRef.current + offsetMsRef.current;
    setNotes((prev) => {
      const index = prev.findLastIndex((n) => n.midi === midi && n.off === null);
      if (index < 0) return prev;
      const next = [...prev];
      next[index] = { ...next[index], off: Math.max(next[index].on, off) };
      return next;
    });
  }, []);

  /** Pedal vang (CC64, giá trị ≥ 64 là nhấn): chỉ ghi khi đang ghi theo nhịp, bỏ qua lần gửi lặp cùng trạng thái. */
  const control = useCallback((controller: number, value: number) => {
    if (controller !== 64) return;
    if (live.current.mode !== 'realtime' || live.current.phase === 'idle') return;
    const at = performance.now() - startPerfRef.current + offsetMsRef.current;
    const down = value >= 64;
    setPedal((prev) => {
      const wasDown = prev.length > 0 && prev[prev.length - 1].down;
      return wasDown === down ? prev : [...prev, { at, down }];
    });
  }, []);

  // Đàn MIDI: nối khi mở trang; cắm / rút đàn giữa chừng thì webMidiInput tự nối lại
  useEffect(() => {
    let disconnect: (() => void) | null = null;
    let alive = true;
    void connectMidi(
      (midi, velocity) => noteOn(midi, velocity),
      (status) => alive && setMidiStatus(status),
      (midi) => noteOff(midi),
      control,
    ).then((stopMidi) => {
      if (alive) disconnect = stopMidi;
      else stopMidi();
    });
    return () => {
      alive = false;
      disconnect?.();
    };
  }, [noteOn, noteOff, control]);

  const metronomeRef = useRef(metronome);
  const stopRef = useRef(stop);
  useEffect(() => {
    metronomeRef.current = metronome;
    stopRef.current = stop;
  });

  /**
   * Bắt đầu ghi theo nhịp: đếm vào một ô bằng tiếng gõ rồi ghi; đã có phần ghi trước thì ghi tiếp từ ô kế tiếp. Tiếng
   * gõ hẹn bằng đồng hồ âm thanh (chính xác), thời điểm phím dùng performance.now() quy về cùng gốc.
   */
  const start = useCallback(async () => {
    if (phase !== 'idle') return;
    const ctx = (ctxRef.current ??= new AudioContext());
    if (ctx.state === 'suspended') await ctx.resume();
    const s = live.current.settings;
    const oneUnitMs = unitMs(s.tempoBpm);
    const beatS = (beatUnits(s.beats, s.beatType) * oneUnitMs) / 1000;
    const perMeasure = Math.round(measureUnits(s.beats, s.beatType) / beatUnits(s.beats, s.beatType));
    const measureMs = measureUnits(s.beats, s.beatType) * oneUnitMs;

    offsetMsRef.current = notes.length > 0 ? measureCount * measureMs : 0;
    const firstBeat = ctx.currentTime + START_DELAY_S + perMeasure * beatS; // phách 1 của ô ghi
    startPerfRef.current = performance.now() + (firstBeat - ctx.currentTime) * 1000;
    setLimitReached(false);
    setNowMs(offsetMsRef.current);
    setCountIn(1); // hiện phách 1 ngay, không chờ lần quét đầu của bộ đếm
    setPhase('countin');

    let beatIndex = -perMeasure;
    let nextClick = firstBeat - perMeasure * beatS;
    const scheduler = window.setInterval(() => {
      while (nextClick < ctx.currentTime + LOOKAHEAD_S) {
        // Đếm vào luôn có tiếng gõ; trong lúc ghi thì theo nút Gõ nhịp. Phách 1 của ô gõ cao hơn
        const accent = ((beatIndex % perMeasure) + perMeasure) % perMeasure === 0;
        if (beatIndex < 0 || metronomeRef.current) scheduleClick(ctx, nextClick, accent);
        nextClick += beatS;
        beatIndex += 1;
      }
    }, SCHEDULE_MS);
    const ticker = window.setInterval(() => {
      const elapsed = performance.now() - startPerfRef.current;
      if (elapsed < 0) {
        // Trước tiếng gõ đầu tiên (START_DELAY_S) vẫn hiện phách 1, không hiện 0
        setCountIn(Math.max(1, perMeasure - Math.floor(-elapsed / (beatS * 1000))));
        return;
      }
      setCountIn(0);
      setPhase('recording');
      const at = elapsed + offsetMsRef.current;
      setNowMs(at);
      if (at >= MAX_MEASURES * measureMs) {
        setLimitReached(true);
        stopRef.current();
      }
    }, PREVIEW_TICK_MS / 4);
    timersRef.current.push(scheduler, ticker);
  }, [phase, notes.length, measureCount]);

  // Rời trang khi đang ghi: dừng hẹn giờ và đóng âm thanh
  useEffect(
    () => () => {
      stopTimers();
      void ctxRef.current?.close();
    },
    [stopTimers],
  );

  const setMode = useCallback(
    (next: RecordMode) => {
      if (phase !== 'idle') return;
      setModeState(next);
    },
    [phase],
  );

  /** Chế độ từng nốt: thêm một dấu lặng theo trường độ đang chọn. */
  const addRest = useCallback(() => {
    const s = live.current.settings;
    const length = unitsOf(live.current.stepChoice);
    if (stepLength(live.current.entries) + length > MAX_MEASURES * measureUnits(s.beats, s.beatType)) {
      setLimitReached(true);
      return;
    }
    chordOpenRef.current = false;
    setEntries((prev) => [...prev, { pitches: [], length }]);
  }, []);

  /** Chế độ từng nốt: bỏ bước vừa ghi. */
  const undoStep = useCallback(() => {
    chordOpenRef.current = false;
    setLimitReached(false);
    setEntries((prev) => prev.slice(0, -1));
  }, []);

  const clear = useCallback(() => {
    if (phase !== 'idle') return;
    chordOpenRef.current = false;
    setLimitReached(false);
    setNotes([]);
    setPedal([]);
    setEntries([]);
  }, [phase]);

  // Chế độ từng nốt: phím tắt như MuseScore (không khi đang gõ chữ). 2–7 trường độ, "." chấm dôi, 0 dấu lặng,
  // Backspace bỏ bước vừa ghi; giữ Shift thì phím đàn vào hợp âm vừa ghi
  useEffect(() => {
    if (mode !== 'step') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') shiftRef.current = true;
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const type = STEP_SHORTCUTS[e.key];
      if (type) {
        e.preventDefault();
        setStepChoice((prev) => ({ type, dotted: type === '32nd' ? false : prev.dotted }));
      } else if (e.key === '.') {
        e.preventDefault();
        setStepChoice((prev) => (prev.type === '32nd' ? prev : { ...prev, dotted: !prev.dotted }));
      } else if (e.key === '0') {
        e.preventDefault();
        addRest();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        undoStep();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') shiftRef.current = false;
    };
    const releaseShift = () => {
      shiftRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseShift);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseShift);
      releaseShift();
    };
  }, [mode, addRest, undoStep]);

  return {
    midiStatus,
    mode,
    setMode,
    phase,
    grid,
    setGrid,
    metronome,
    setMetronome,
    stepChoice,
    setStepChoice,
    held,
    countIn,
    limitReached,
    hasContent,
    tracks,
    measureCount,
    nowMs,
    start,
    stop,
    addRest,
    undoStep,
    clear,
  };
}
