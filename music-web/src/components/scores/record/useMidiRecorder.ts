import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { connectMidi } from '../../player/engine/webMidiInput';
import type { MidiStatus } from '../../player/engine/webMidiInput';
import { performanceTimeAt } from '../../player/engine/audioClock';
import { CALIBRATION_CLICKS, CALIBRATION_GAP_MS, measureOffset } from '../../player/engine/latencyCalibration';
import { scheduleClick } from '../../player/engine/metronome';
import { loadStudioSettings, saveStudioSettings } from '../../player/studio/studioSettings';
import { playPianoNote } from '../../../utils/pianoSynth';
import {
  beatUnits,
  MAX_MEASURES,
  measureUnits,
  measuresFor,
  quantize,
  staffCount,
  stepLength,
  TRIPLET_STEP,
  unitMs,
  unitsOf,
} from './recording';
import type {
  DurationChoice,
  DurationType,
  PlayedNote,
  QuantizeGrid,
  RecordSettings,
  StepEntry,
  StepStaff,
  Tracks,
} from './recording';
import { LiveQuantizer } from './liveQuantizer';
import type { RawRecording } from './rawRecording';
import {
  bookLength,
  bookTracks,
  canMoveToStaff,
  canStartTriplet,
  currentLane,
  EMPTY_BOOK,
  hasTriplets,
  insideTriplet,
  joinLanes,
  laneSettings,
  maxStepUnits,
  moveToStaff,
  splitLanes,
  StepInput,
} from './stepInput';
import type { StepBook } from './stepInput';
import { collectTakes, takesEnd, takeTime, TakeRecorder, tempoFromTaps } from './takes';
import type { Take } from './takes';

export type RecordMode = 'realtime' | 'step';
/** Nhịp của chế độ theo nhịp: theo tiếng gõ của máy, hay người chơi tự gõ từng phách. */
export type PulseSource = 'click' | 'tap';
/** idle: chưa ghi / đã dừng; countin: đang đếm vào một ô; recording: đang ghi theo nhịp. */
export type RecorderPhase = 'idle' | 'countin' | 'recording';

export type CalibrationState =
  | { phase: 'idle' }
  | { phase: 'running'; click: number }
  | { phase: 'done' }
  | { phase: 'failed' };

/** Độ trễ trước tiếng gõ đầu tiên, để kịp hẹn giờ âm thanh (giây). */
const START_DELAY_S = 0.15;
/** Hẹn trước tiếng gõ trong khoảng này (giây), quét mỗi SCHEDULE_MS. */
const LOOKAHEAD_S = 0.12;
const SCHEDULE_MS = 25;
/** Cập nhật ô đang ghi / phách đếm vào. */
const TICK_MS = 100;
/** Cứ chừng này lần quét thì lượng tử lại phần đuôi và vẽ lại khung xem trước (mỗi 500 ms). */
const QUANTIZE_EVERY = 5;
/** Phát lại bản ghi theo nhịp tay: chờ một chút trước phách đầu. */
const REPLAY_DELAY_MS = 500;
const CC_SUSTAIN = 64;
/** Pedal trái: gõ phách ở chế độ theo nhịp tay. */
const CC_SOFT = 67;

/** Phím số chọn trường độ, giống MuseScore (phím 1 của MuseScore là nốt 1/64, ở đây không có). */
export const STEP_SHORTCUTS: Readonly<Record<string, DurationType>> = {
  '2': '32nd',
  '3': '16th',
  '4': 'eighth',
  '5': 'quarter',
  '6': 'half',
  '7': 'whole',
};

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest('input:not([type="radio"], [type="checkbox"]), select, textarea, [role="dialog"]') !== null);

const EMPTY: Tracks = [[], []];

/**
 * Trạng thái và thao tác của trang ghi từ đàn: nhận phím từ đàn MIDI thật (Web MIDI), phím máy tính hay phím trên màn hình,
 * phát tiếng piano, và ghi theo một trong hai cách của {@link RecordMode}. Kết quả là {@link Tracks} để trang dựng
 * MusicXML. Phần đã đánh ở chế độ theo nhịp được giữ nguyên ({@link Take}) nên đổi lưới, ô lấy đà đều tính lại được.
 * @param onTempo theo nhịp tay: tempo đo được từ các phách đã gõ, để trang đổi tempo của bản nhạc
 */
export function useMidiRecorder(baseSettings: RecordSettings, onTempo: (bpm: number) => void) {
  const [midiStatus, setMidiStatus] = useState<MidiStatus | null>(null);
  const [deviceId, setDeviceIdState] = useState(() => loadStudioSettings().midiDeviceId);
  const [offsetMs, setOffsetMs] = useState(() => loadStudioSettings().midiOffsetMs);
  const [calibration, setCalibration] = useState<CalibrationState>({ phase: 'idle' });
  const [mode, setModeState] = useState<RecordMode>('realtime');
  const [pulse, setPulse] = useState<PulseSource>('click');
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [grid, setGrid] = useState<QuantizeGrid>('sixteenth');
  const [pickup, setPickup] = useState(false);
  const [metronome, setMetronome] = useState(true);
  const [takes, setTakes] = useState<Take[]>([]);
  const [liveTracks, setLiveTracks] = useState<Tracks>(EMPTY);
  const [book, setBookState] = useState<StepBook>(EMPTY_BOOK);
  const entries = currentLane(book);
  const [stepChoice, setStepChoice] = useState<DurationChoice>({ type: 'quarter', dotted: false });
  const [tripletArmed, setTripletArmed] = useState(false);
  const [held, setHeld] = useState<number[]>([]);
  /** Ô đang ghi (từ 1). */
  const [currentMeasure, setCurrentMeasure] = useState(1);
  /** Phách đang đếm vào (1..n), 0 khi không đếm. */
  const [countIn, setCountIn] = useState(0);
  /** Theo nhịp tay: số phách đã gõ. */
  const [tapCount, setTapCount] = useState(0);
  const [limitReached, setLimitReached] = useState(false);

  const settings: RecordSettings = useMemo(
    () => ({ ...baseSettings, pickup: mode === 'realtime' && pickup }),
    [baseSettings, mode, pickup],
  );

  // Bản sao mới nhất cho các trình nghe sự kiện (đàn MIDI, phím) không phải gắn lại mỗi lần render
  const live = useRef({ mode, phase, stepChoice, settings, tripletArmed, grid, metronome, onTempo });
  useEffect(() => {
    live.current = { mode, phase, stepChoice, settings, tripletArmed, grid, metronome, onTempo };
  });
  /** Các bước mới nhất, đổi ngay khi có phím: hai phím của một hợp âm có thể tới trước lần render kế tiếp. */
  const bookRef = useRef<StepBook>(EMPTY_BOOK);
  const setBook = useCallback((next: StepBook) => {
    bookRef.current = next;
    setBookState(next);
  }, []);
  /** Thay dãy bước đang nhập (dãy chung, hoặc của khuông đang chọn). */
  const setEntries = useCallback(
    (next: StepEntry[]) => {
      const { separate, active, lanes } = bookRef.current;
      const index = separate ? active : 0;
      setBook({ ...bookRef.current, lanes: lanes.map((lane, i) => (i === index ? next : lane)) });
    },
    [setBook],
  );
  const stepInputRef = useRef(new StepInput());
  const heldRef = useRef(new Set<number>());
  /** Phím Shift đang giữ (chế độ từng nốt): phím đàn bấm lúc này vào hợp âm vừa ghi. */
  const shiftRef = useRef(false);
  const recorderRef = useRef<TakeRecorder | null>(null);
  const calibrationTapsRef = useRef<number[] | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const timersRef = useRef<number[]>([]);
  /** Callback chạy trễ so với lúc nhấn bao nhiêu (ms), in ra console khi dừng ở bản dev. */
  const lagRef = useRef({ max: 0, total: 0, count: 0 });

  const collected = useMemo(() => collectTakes(takes, settings), [takes, settings]);
  const tracks: Tracks = useMemo(() => {
    if (mode === 'step') return bookTracks(book, settings);
    if (phase !== 'idle') return liveTracks;
    return quantize(collected.notes, settings, grid, takesEnd(collected), collected.pedal);
  }, [mode, book, settings, phase, liveTracks, collected, grid]);

  const hasContent = tracks.some((track) => track.length > 0) || (mode === 'step' && bookLength(book) > 0);
  const measureCount = useMemo(
    () =>
      // Chế độ từng nốt đếm cả dấu lặng ở cuối
      mode === 'step'
        ? Math.max(1, Math.ceil(bookLength(book) / measureUnits(settings.beats, settings.beatType)))
        : measuresFor(tracks, settings),
    [mode, book, tracks, settings],
  );

  const stopTimers = useCallback(() => {
    timersRef.current.forEach((id) => {
      window.clearInterval(id);
      window.clearTimeout(id);
    });
    timersRef.current = [];
  }, []);

  /** Dừng ghi theo nhịp: phím còn giữ coi như nhả lúc này. */
  const stop = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    stopTimers();
    recorderRef.current = null;
    recorder.stop(performance.now());
    const take = recorder.snapshot();
    const tapped = take.taps;
    if (take.notes.length > 0 && tapped?.length !== 0) {
      setTakes((prev) => [...prev, take]);
      // Chỉ lượt đầu quyết định tempo; lượt ghi tiếp được nắn về tempo đã có
      const bpm = tapped && take.startMeasure === 0 ? tempoFromTaps(tapped, live.current.settings) : null;
      if (bpm !== null) live.current.onTempo(bpm);
    }
    setCountIn(0);
    setPhase('idle');
    const lag = lagRef.current;
    if (import.meta.env.DEV && lag.count > 0) {
      console.info(
        `[record] MIDI callback lag: avg ${(lag.total / lag.count).toFixed(1)} ms, max ${lag.max.toFixed(1)} ms (${lag.count} notes)`,
      );
    }
  }, [stopTimers]);

  /** Độ dài của bước kế tiếp: đang ở trong chùm ba (hoặc vừa bật chùm ba) thì là móc đơn chùm ba. */
  const nextStepLength = useCallback(() => {
    const { tripletArmed: armed, stepChoice: choice, settings: s } = live.current;
    const list = currentLane(bookRef.current);
    if (insideTriplet(list) || (armed && canStartTriplet(list, s))) return TRIPLET_STEP;
    return unitsOf(choice);
  }, []);

  const noteOn = useCallback(
    (midi: number, velocity = 0.8, at = performance.now()) => {
      playPianoNote(midi, velocity);
      heldRef.current.add(midi);
      setHeld([...heldRef.current]);
      if (calibrationTapsRef.current) {
        calibrationTapsRef.current.push(at);
        return;
      }
      const { mode: m, settings: s } = live.current;
      if (m === 'step') {
        const list = currentLane(bookRef.current);
        const next = stepInputRef.current.press(list, midi, at, {
          length: nextStepLength(),
          shift: shiftRef.current,
          settings: laneSettings(bookRef.current, s),
          maxUnits: maxStepUnits(MAX_MEASURES, s),
        });
        if (next) {
          if (next.length > list.length) setTripletArmed(false);
          setEntries(next);
        } else setLimitReached(true);
        return;
      }
      const recorder = recorderRef.current;
      if (!recorder) return; // theo nhịp mà chưa bấm Ghi: chỉ phát tiếng để thử đàn
      const lag = performance.now() - at;
      lagRef.current = {
        max: Math.max(lagRef.current.max, lag),
        total: lagRef.current.total + lag,
        count: lagRef.current.count + 1,
      };
      recorder.noteOn(midi, velocity, at);
    },
    [nextStepLength, setEntries],
  );

  const noteOff = useCallback((midi: number, at = performance.now()) => {
    heldRef.current.delete(midi);
    setHeld([...heldRef.current]);
    stepInputRef.current.release(midi);
    recorderRef.current?.noteOff(midi, at);
  }, []);

  /** Theo nhịp tay: gõ một phách (phím Space, pedal trái, hoặc nút trên trang). */
  const tapBeat = useCallback((at = performance.now()) => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    recorder.tap(at);
    setTapCount(recorder.tapCount);
  }, []);

  const softDownRef = useRef(false);
  const pulseRef = useRef(pulse);
  useEffect(() => {
    pulseRef.current = pulse;
  }, [pulse]);
  const control = useCallback(
    (controller: number, value: number, at: number) => {
      const down = value >= 64;
      if (controller === CC_SUSTAIN) recorderRef.current?.sustain(down, at);
      if (controller === CC_SOFT) {
        if (down && !softDownRef.current && pulseRef.current === 'tap') tapBeat(at);
        softDownRef.current = down;
      }
    },
    [tapBeat],
  );

  // Đàn MIDI: nối khi mở trang; cắm / rút đàn giữa chừng thì webMidiInput tự nối lại
  useEffect(() => {
    let disconnect: (() => void) | null = null;
    let alive = true;
    void connectMidi(noteOn, (status) => alive && setMidiStatus(status), noteOff, control, { deviceId }).then(
      (stopMidi) => {
        if (alive) disconnect = stopMidi;
        else stopMidi();
      },
    );
    return () => {
      alive = false;
      disconnect?.();
    };
  }, [noteOn, noteOff, control, deviceId]);

  const setDeviceId = useCallback((id: string | null) => {
    saveStudioSettings({ midiDeviceId: id });
    setDeviceIdState(id);
  }, []);

  const audioContext = useCallback(async () => {
    const ctx = (ctxRef.current ??= new AudioContext());
    if (ctx.state === 'suspended') await ctx.resume();
    return ctx;
  }, []);

  const stopRef = useRef(stop);
  useEffect(() => {
    stopRef.current = stop;
  });

  /**
   * Bắt đầu ghi theo nhịp; đã có phần ghi trước thì ghi tiếp từ ô kế tiếp.
   * - Theo tiếng gõ: đếm vào một ô rồi ghi. Tiếng gõ hẹn bằng đồng hồ âm thanh; phách 1 quy về performance.now() theo lúc
   *   tiếng thật sự ra loa, cùng đồng hồ với timestamp của đàn.
   * - Theo nhịp tay: không đếm vào, lần gõ đầu tiên là phách 1.
   * @param source phát lại một lượt ghi có sẵn như đang có người đánh (thử trang khi không có đàn)
   */
  const run = useCallback(
    async (previous: Take[], tapped: boolean, source?: Take) => {
      if (live.current.phase !== 'idle' || recorderRef.current) return;
      const ctx = await audioContext();
      if (recorderRef.current) return; // bấm hai lần trong lúc chờ mở âm thanh
      const s = live.current.settings;
      const oneUnitMs = unitMs(s.tempoBpm);
      const beatS = (beatUnits(s.beats, s.beatType) * oneUnitMs) / 1000;
      const perMeasure = Math.round(measureUnits(s.beats, s.beatType) / beatUnits(s.beats, s.beatType));
      const measureMs = measureUnits(s.beats, s.beatType) * oneUnitMs;
      const pickupMeasures = s.pickup ? 1 : 0;

      const done = collectTakes(previous, s);
      const doneMeasures =
        done.notes.length === 0
          ? 0
          : measuresFor(quantize(done.notes, s, live.current.grid, takesEnd(done), done.pedal), s) - pickupMeasures;
      const firstBeat = ctx.currentTime + START_DELAY_S + (tapped ? 0 : perMeasure * beatS); // phách 1 của ô ghi
      const recorder = new TakeRecorder({
        startMeasure: Math.max(0, doneMeasures),
        latencyMs: source ? source.latencyMs : loadStudioSettings().midiOffsetMs,
        originMs: tapped ? performance.now() + REPLAY_DELAY_MS : performanceTimeAt(ctx, firstBeat),
        tapped,
      });
      const replayOrigin = recorder.origin;
      recorderRef.current = recorder;
      lagRef.current = { max: 0, total: 0, count: 0 };
      setTakes(previous);
      setLiveTracks(quantize(done.notes, s, live.current.grid, takesEnd(done), done.pedal));
      setLimitReached(false);
      setTapCount(0);
      setCurrentMeasure(recorder.snapshot().startMeasure + 1);
      setCountIn(tapped ? 0 : 1); // hiện phách 1 ngay, không chờ lần quét đầu của bộ đếm
      setPhase(tapped ? 'recording' : 'countin');

      if (!tapped) {
        let beatIndex = -perMeasure;
        let nextClick = firstBeat - perMeasure * beatS;
        const scheduler = window.setInterval(() => {
          while (nextClick < ctx.currentTime + LOOKAHEAD_S) {
            // Đếm vào luôn có tiếng gõ; trong lúc ghi thì theo nút Gõ nhịp. Phách 1 của ô gõ cao hơn
            const accent = ((beatIndex % perMeasure) + perMeasure) % perMeasure === 0;
            if (beatIndex < 0 || live.current.metronome) scheduleClick(ctx, nextClick, accent);
            nextClick += beatS;
            beatIndex += 1;
          }
        }, SCHEDULE_MS);
        timersRef.current.push(scheduler);
      }

      if (source) {
        const events = replayEvents(source, { noteOn, noteOff, control, tapBeat });
        let next = 0;
        const player = window.setInterval(() => {
          const origin = tapped ? replayOrigin : recorder.origin;
          while (next < events.length && origin + events[next].at <= performance.now()) {
            events[next].fire(origin + events[next].at);
            next += 1;
          }
          if (next >= events.length) stopRef.current();
        }, SCHEDULE_MS);
        timersRef.current.push(player);
      }

      let quantizer = new LiveQuantizer(s, live.current.grid);
      let quantizerGrid = live.current.grid;
      let ticks = 0;
      const ticker = window.setInterval(() => {
        const now = performance.now();
        if (!tapped) {
          if (now < recorder.origin) {
            // Đồng hồ âm thanh ổn định dần sau khi loa chạy: chỉnh mốc phách 1 tới khi vào ô ghi
            recorder.setOrigin(performanceTimeAt(ctx, firstBeat));
            const left = recorder.origin - now;
            // Trước tiếng gõ đầu tiên (START_DELAY_S) vẫn hiện phách 1, không hiện 0
            setCountIn(Math.max(1, perMeasure - Math.floor(left / (beatS * 1000))));
            return;
          }
          setCountIn(0);
          setPhase('recording');
        }
        ticks += 1;
        const take = recorder.snapshot();
        if (take.taps?.length === 0) return;
        const at = takeTime(take, now - recorder.origin, s);
        setCurrentMeasure(Math.max(1, Math.floor(at / measureMs) + 1 - pickupMeasures));
        if (at >= MAX_MEASURES * measureMs) {
          setLimitReached(true);
          stopRef.current();
          return;
        }
        if (ticks % QUANTIZE_EVERY !== 0) return;
        if (quantizerGrid !== live.current.grid) {
          quantizerGrid = live.current.grid;
          quantizer = new LiveQuantizer(s, quantizerGrid);
        }
        const all = collectTakes([...previous, take], s);
        // Theo nhịp tay: chỗ chưa gõ phách chỉ là ước đoán, chỉ chốt phần trước hai phách cuối
        const stable = take.taps ? takeTime(take, take.taps[Math.max(0, take.taps.length - 2)], s) : at - measureMs;
        setLiveTracks(quantizer.update(all.notes, all.pedal, at, stable));
      }, TICK_MS);
      timersRef.current.push(ticker);
    },
    [audioContext, noteOn, noteOff, control, tapBeat],
  );

  const start = useCallback(
    () => run(collected.notes.length > 0 ? takes : [], pulse === 'tap'),
    [run, collected.notes.length, takes, pulse],
  );

  /** Dev: phát lại lượt ghi đầu như đang có người đánh đàn (đi qua đúng đường của đàn thật). */
  const replay = useCallback(async () => {
    const source = takes[0];
    if (source) await run([], Boolean(source.taps), source);
  }, [run, takes]);

  // Theo nhịp tay: phím Space gõ phách, kể cả khi focus đang ở nút Dừng (Space không được bấm nút đó)
  useEffect(() => {
    if (phase !== 'recording' || pulse !== 'tap') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || isTyping(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'keydown' && !e.repeat) tapBeat(e.timeStamp);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
    };
  }, [phase, pulse, tapBeat]);

  /** Hiệu chỉnh độ trễ: gõ một phím theo từng tiếng click, lấy độ lệch trung vị. */
  const calibrate = useCallback(async () => {
    if (live.current.phase !== 'idle' || recorderRef.current || calibrationTapsRef.current) return;
    calibrationTapsRef.current = [];
    setCalibration({ phase: 'running', click: 0 });
    const ctx = await audioContext();
    const first = ctx.currentTime + CALIBRATION_GAP_MS / 1000;
    const clickAt = Array.from({ length: CALIBRATION_CLICKS }, (_, i) => first + (i * CALIBRATION_GAP_MS) / 1000);
    clickAt.forEach((at, i) => scheduleClick(ctx, at, i === 0));
    const progress = window.setInterval(() => {
      const heard = clickAt.filter((at) => at <= ctx.currentTime).length;
      if (heard > 0) setCalibration({ phase: 'running', click: heard });
    }, TICK_MS);
    const finish = window.setTimeout(
      () => {
        stopTimers();
        const taps = calibrationTapsRef.current ?? [];
        calibrationTapsRef.current = null;
        const measured = measureOffset(
          clickAt.map((at) => performanceTimeAt(ctx, at)),
          taps,
        );
        if (measured === null) {
          setCalibration({ phase: 'failed' });
          return;
        }
        saveStudioSettings({ midiOffsetMs: measured });
        setOffsetMs(measured);
        setCalibration({ phase: 'done' });
      },
      (CALIBRATION_CLICKS + 1) * CALIBRATION_GAP_MS,
    );
    timersRef.current.push(progress, finish);
  }, [audioContext, stopTimers]);

  const resetOffset = useCallback(() => {
    saveStudioSettings({ midiOffsetMs: 0 });
    setOffsetMs(0);
    setCalibration({ phase: 'idle' });
  }, []);

  // Rời trang khi đang ghi: dừng hẹn giờ và đóng âm thanh
  useEffect(
    () => () => {
      stopTimers();
      recorderRef.current = null;
      calibrationTapsRef.current = null;
      void ctxRef.current?.close();
      ctxRef.current = null;
    },
    [stopTimers],
  );

  const setMode = useCallback(
    (next: RecordMode) => {
      if (phase !== 'idle') return;
      stepInputRef.current.reset();
      setModeState(next);
    },
    [phase],
  );

  /** Thêm một bước không có phím mới nếu còn chỗ. */
  const appendStep = useCallback(
    (build: (length: number) => StepEntry[]) => {
      const s = live.current.settings;
      const length = nextStepLength();
      if (stepLength(currentLane(bookRef.current)) + length > maxStepUnits(MAX_MEASURES, s)) {
        setLimitReached(true);
        return;
      }
      setTripletArmed(false);
      setEntries(build(length));
    },
    [nextStepLength, setEntries],
  );

  /** Chế độ từng nốt: thêm một dấu lặng theo trường độ đang chọn; khuông đang giữ phím thì nốt kéo dài tiếp. */
  const addRest = useCallback(
    () =>
      appendStep((length) =>
        stepInputRef.current.rest(
          currentLane(bookRef.current),
          length,
          laneSettings(bookRef.current, live.current.settings),
        ),
      ),
    [appendStep],
  );

  /** Chế độ từng nốt: nối nốt vừa ghi thêm một trường độ đang chọn. */
  const addTie = useCallback(() => {
    const list = currentLane(bookRef.current);
    if (list.length === 0) return;
    appendStep((length) => stepInputRef.current.tie(list, length));
  }, [appendStep]);

  /** Chế độ từng nốt: ba nốt kế tiếp là chùm ba móc đơn (bấm lần nữa thì thôi). */
  const toggleTriplet = useCallback(() => {
    const list = currentLane(bookRef.current);
    if (insideTriplet(list)) return;
    setTripletArmed((on) => !on && canStartTriplet(list, live.current.settings));
  }, []);

  /** Chế độ từng nốt: bỏ bước vừa ghi. */
  const undoStep = useCallback(() => {
    setLimitReached(false);
    setTripletArmed(false);
    setEntries(stepInputRef.current.undo(currentLane(bookRef.current)));
  }, [setEntries]);

  /** Chế độ từng nốt: nhập riêng từng khuông (mỗi khuông một con trỏ), hay hai tay cùng lúc. Phần đã nhập giữ nguyên. */
  const setSeparate = useCallback(
    (on: boolean) => {
      const { separate, lanes } = bookRef.current;
      if (separate === on || (on && staffCount(live.current.settings) < 2)) return;
      stepInputRef.current.reset();
      setTripletArmed(false);
      setLimitReached(false);
      setBook(
        on
          ? { separate: true, active: 0, lanes: splitLanes(lanes[0], 2) }
          : { separate: false, active: 0, lanes: [joinLanes(lanes)] },
      );
    },
    [setBook],
  );

  /** Nhập riêng: chuyển sang con trỏ của khuông kia (đang nhập hai tay thì bật nhập riêng luôn). */
  const selectStaff = useCallback(
    (staff: number) => {
      setSeparate(true);
      if (!bookRef.current.separate || bookRef.current.active === staff) return;
      stepInputRef.current.reset();
      setTripletArmed(false);
      setLimitReached(false);
      setBook({ ...bookRef.current, active: staff });
    },
    [setBook, setSeparate],
  );

  /** Chuyển nốt vừa ghi sang khuông kia (nốt gần điểm chia rơi nhầm khuông). Phím đang giữ không kéo dài nốt đó nữa. */
  const moveLastToStaff = useCallback(
    (staff: number) => {
      if (!canMoveToStaff(bookRef.current, staff)) return;
      stepInputRef.current.reset();
      setBook(moveToStaff(bookRef.current, staff));
    },
    [setBook],
  );

  const clear = useCallback(() => {
    if (phase !== 'idle') return;
    stepInputRef.current.reset();
    setLimitReached(false);
    setTripletArmed(false);
    setTakes([]);
    setLiveTracks(EMPTY);
    setBook({ ...bookRef.current, lanes: bookRef.current.lanes.map(() => []) });
  }, [phase, setBook]);

  /** Bản chụp trước lần xóa đoạn gần nhất, để hoàn tác; hết hiệu lực khi nội dung đổi tiếp. */
  const [cutUndo, setCutUndo] = useState<{
    takes: Take[];
    book: StepBook;
    afterTakes: Take[];
    afterBook: StepBook;
  } | null>(null);

  /** Xóa các ô nhịp từ `from` đến `to` (tính từ 1, gồm cả hai đầu) và dồn phần sau lại. */
  const deleteMeasures = useCallback(
    (from: number, to: number) => {
      if (phase !== 'idle') return;
      const first = Math.max(1, Math.min(from, to));
      const last = Math.max(first, Math.max(from, to));
      const s = live.current.settings;
      const before = { takes, book: bookRef.current };
      stepInputRef.current.reset();
      setLimitReached(false);
      if (mode === 'step') {
        const units = measureUnits(s.beats, s.beatType);
        const next = {
          ...bookRef.current,
          lanes: bookRef.current.lanes.map((lane) => cutEntries(lane, (first - 1) * units, last * units)),
        };
        setBook(next);
        setCutUndo({ ...before, afterTakes: takes, afterBook: next });
        return;
      }
      const measureMs = measureUnits(s.beats, s.beatType) * unitMs(s.tempoBpm);
      const a = (first - 1) * measureMs;
      const b = last * measureMs;
      const gap = b - a;
      const lead = s.pickup ? measureMs : 0; // lượt gộp bên dưới tính từ ô sau ô lấy đà
      const notes: PlayedNote[] = [];
      for (const n of collected.notes) {
        if (n.on >= b) notes.push({ ...n, on: n.on - gap - lead, off: n.off === null ? null : n.off - gap - lead });
        else if (n.on < a) {
          const off = n.off === null ? null : Math.min(n.off, a);
          notes.push({ ...n, on: n.on - lead, off: off === null ? null : off - lead });
        }
      }
      const pedal = collected.pedal
        .filter((e) => e.at < a || e.at >= b)
        .map((e) => ({ ...e, at: (e.at >= b ? e.at - gap : e.at) - lead }));
      const nextTakes: Take[] = notes.length > 0 ? [{ startMeasure: 0, latencyMs: 0, notes, pedal }] : [];
      setTakes(nextTakes);
      setCutUndo({ ...before, afterTakes: nextTakes, afterBook: bookRef.current });
    },
    [phase, mode, takes, collected, setBook],
  );

  const canUndoCut = cutUndo !== null && cutUndo.afterTakes === takes && cutUndo.afterBook === book;
  const undoCut = useCallback(() => {
    if (!cutUndo || phase !== 'idle') return;
    stepInputRef.current.reset();
    setTakes(cutUndo.takes);
    setBook(cutUndo.book);
    setCutUndo(null);
  }, [cutUndo, phase, setBook]);

  /** Mở bản ghi thô đã tải về hoặc đã lưu kèm bản nhạc (thay phần đang có). */
  const load = useCallback(
    (raw: RawRecording) => {
      stepInputRef.current.reset();
      setBook(EMPTY_BOOK);
      setModeState('realtime');
      setPulse(raw.takes[0]?.taps ? 'tap' : 'click');
      setGrid(raw.grid);
      setPickup(Boolean(raw.settings.pickup));
      setLimitReached(false);
      setTakes(raw.takes);
    },
    [setBook],
  );

  // Chế độ từng nốt: phím tắt như MuseScore (không khi đang gõ chữ). 2–7 trường độ, "." chấm dôi, 0 dấu lặng, + nối nốt,
  // Ctrl+3 chùm ba, Ctrl+↑ / ↓ đổi khuông, Ctrl+Shift+↑ / ↓ chuyển nốt vừa ghi sang khuông đó, Backspace bỏ bước vừa ghi; giữ Shift thì phím đàn vào hợp âm vừa ghi
  useEffect(() => {
    if (mode !== 'step') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') shiftRef.current = true;
      if (isTyping(e.target)) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'Digit3') {
        e.preventDefault();
        toggleTriplet();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        (e.shiftKey ? moveLastToStaff : selectStaff)(e.key === 'ArrowUp' ? 0 : 1);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const type = STEP_SHORTCUTS[e.key];
      const actions: Record<string, () => void> = {
        '.': () => setStepChoice((prev) => (prev.type === '32nd' ? prev : { ...prev, dotted: !prev.dotted })),
        '0': addRest,
        '+': addTie,
        Backspace: undoStep,
      };
      const action = type
        ? () => setStepChoice((prev) => ({ type, dotted: type === '32nd' ? false : prev.dotted }))
        : actions[e.key];
      if (!action) return;
      e.preventDefault();
      action();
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
  }, [mode, addRest, addTie, undoStep, toggleTriplet, selectStaff, moveLastToStaff]);

  return {
    /** Thiết lập dùng để dựng MusicXML (kèm ô lấy đà). */
    settings,
    midiStatus,
    deviceId,
    setDeviceId,
    offsetMs,
    calibration,
    calibrate,
    resetOffset,
    mode,
    setMode,
    pulse,
    setPulse,
    phase,
    grid,
    setGrid,
    pickup,
    setPickup,
    metronome,
    setMetronome,
    stepChoice,
    setStepChoice,
    triplet: tripletArmed || insideTriplet(entries),
    canTriplet: insideTriplet(entries) || canStartTriplet(entries, settings),
    hasTriplets: book.lanes.some(hasTriplets),
    separate: book.separate,
    activeStaff: book.active,
    /** Vị trí con trỏ của từng khuông (đơn vị), khi nhập riêng. */
    cursors: book.lanes.map(stepLength),
    /** Dãy đang nhập có bước để nối hoặc xóa. */
    canUndo: entries.length > 0,
    setSeparate,
    selectStaff,
    /** Khuông chuyển được nốt vừa ghi sang; null nếu không có nốt nào để chuyển. */
    moveTarget: [0, 1].find((staff) => canMoveToStaff(book, staff)) ?? null,
    moveLastToStaff,
    held,
    noteOn,
    noteOff,
    tapBeat,
    tapCount,
    countIn,
    limitReached,
    hasContent,
    /** Số nốt đánh lúc đếm vào không được ghi. */
    ignoredNotes: phase === 'idle' && mode === 'realtime' ? collected.ignored : 0,
    /** Có phần ghi theo nhịp để tải về / lưu kèm bản nhạc. */
    takes,
    tracks,
    measureCount,
    currentMeasure,
    start,
    stop,
    replay,
    load,
    addRest,
    addTie,
    toggleTriplet,
    undoStep,
    clear,
    deleteMeasures,
    canUndoCut,
    undoCut,
  };
}

/** Cắt khoảng [from, to) (đơn vị) khỏi dãy bước và dồn phần sau lại; bước vắt qua mép khoảng được rút ngắn. */
export function cutEntries(entries: readonly StepEntry[], from: number, to: number): StepEntry[] {
  const gap = to - from;
  const out: StepEntry[] = [];
  // Khuông đã mất nốt gốc của 'hold': phần kéo dài còn lại sau chỗ cắt thành dấu lặng
  let orphan = false;
  let pos = 0;
  for (const e of entries) {
    const start = pos;
    const end = pos + e.length;
    pos = end;
    if (end <= from) {
      out.push(e);
    } else if (start >= to) {
      const staves = e.staves.map((st): StepStaff => (orphan && st === 'hold' ? 'rest' : st));
      if (orphan && e.staves.every((st) => st !== 'hold')) orphan = false;
      out.push({ ...e, staves });
    } else if (start < from && end > to) {
      out.push({ ...e, length: e.length - gap });
    } else if (start < from) {
      out.push({ ...e, length: from - start });
    } else {
      orphan = true;
      if (end > to) out.push({ length: end - to, staves: e.staves.map((): StepStaff => 'rest') });
    }
  }
  return out;
}

interface ReplayTarget {
  noteOn: (midi: number, velocity: number, at: number) => void;
  noteOff: (midi: number, at: number) => void;
  control: (controller: number, value: number, at: number) => void;
  tapBeat: (at: number) => void;
}

/** Các sự kiện của một lượt ghi theo thứ tự thời gian (ms từ phách 1), để bơm lại vào bộ ghi. */
function replayEvents(take: Take, target: ReplayTarget): { at: number; fire: (at: number) => void }[] {
  const events: { at: number; fire: (at: number) => void }[] = [];
  for (const tap of take.taps ?? []) events.push({ at: tap, fire: target.tapBeat });
  for (const e of take.pedal) {
    events.push({ at: e.at, fire: (at) => target.control(CC_SUSTAIN, e.down ? 127 : 0, at) });
  }
  for (const n of take.notes) {
    events.push({ at: n.on, fire: (at) => target.noteOn(n.midi, n.velocity ?? 0.8, at) });
    events.push({ at: n.off ?? n.on, fire: (at) => target.noteOff(n.midi, at) });
  }
  return events.sort((a, b) => a.at - b.at);
}
