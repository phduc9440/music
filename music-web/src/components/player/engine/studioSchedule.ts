import type { ExpectedPracticeNote } from './FreeRunScorer';
import type { StudioHandMode, StudioTimeline } from '../../../types';

export interface StudioScheduleOptions {
  startMeasure: number;
  endMeasure: number;
  tempoPercent: number;
  handMode: StudioHandMode;
}

export interface StudioSchedule {
  notes: ExpectedPracticeNote[];
  waitSteps: StudioWaitStep[];
  accompanimentSteps: StudioWaitStep[];
  visualNotes: StudioVisualNote[];
  metronomeClicks: { expectedMs: number; accent: boolean }[];
  durationMs: number;
}

export interface StudioWaitStep {
  stepIndex: number;
  expectedMs: number;
  notes: ExpectedPracticeNote[];
}

export interface StudioVisualNote {
  noteId: string;
  measure: number;
  hand: 'LEFT' | 'RIGHT' | null;
  midi: number;
  expectedMs: number;
  durationMs: number;
  scorable: boolean;
}

function createBeatToMs(timeline: StudioTimeline, tempoPercent: number) {
  const measures = new Map(timeline.measures.map((measure) => [measure.index, measure]));
  const tempoSegments = [
    { startBeat: 0, bpm: timeline.tempoBpm },
    ...timeline.tempoChanges.map((change) => {
      const measure = measures.get(change.measure);
      if (!measure || !Number.isFinite(change.bpm) || change.bpm <= 0) {
        throw new RangeError('Studio timeline tempo data is invalid');
      }
      return { startBeat: measure.startBeat + (change.offset ?? 0), bpm: change.bpm };
    }),
  ].sort((left, right) => left.startBeat - right.startBeat);

  const bpmAtBeat = (beat: number): number => {
    let bpm = timeline.tempoBpm;
    for (const segment of tempoSegments) if (segment.startBeat <= beat + 1e-9) bpm = segment.bpm;
    return bpm;
  };
  const pauses = (timeline.pauses ?? []).flatMap((pause) => {
    const measure = measures.get(pause.measure);
    if (!measure || !(pause.beats > 0)) return [];
    const beat = measure.startBeat + pause.offset;
    return [{ beat, ms: pause.beats * (60000 / (bpmAtBeat(beat) * (tempoPercent / 100))) }];
  });

  /**
   * Mili giây kể từ đầu bài tới phách `targetBeat`. `isEnd`: đó là lúc một nốt NHẢ ra, quãng lặng đặt đúng tại đó chưa tính
   * (nốt kết thúc đúng chỗ, nốt sau mới chờ), như Player.
   */
  return (targetBeat: number, isEnd = false): number => {
    if (!Number.isFinite(targetBeat) || targetBeat < 0) {
      throw new RangeError('Studio timeline beat is invalid');
    }
    let paused = 0;
    for (const pause of pauses) {
      if (isEnd ? pause.beat < targetBeat - 1e-9 : pause.beat <= targetBeat + 1e-9) paused += pause.ms;
    }
    return paused + tempoMs(targetBeat);
  };

  function tempoMs(targetBeat: number): number {
    let elapsed = 0;
    let beat = 0;
    let bpm = timeline.tempoBpm;
    for (const segment of tempoSegments) {
      if (segment.startBeat <= beat) {
        bpm = segment.bpm;
        continue;
      }
      const segmentEnd = Math.min(targetBeat, segment.startBeat);
      elapsed += (segmentEnd - beat) * (60000 / (bpm * (tempoPercent / 100)));
      beat = segmentEnd;
      if (beat >= targetBeat) return elapsed;
      bpm = segment.bpm;
    }
    return elapsed + (targetBeat - beat) * (60000 / (bpm * (tempoPercent / 100)));
  }
}

function buildWaitSteps(
  notes: readonly ExpectedPracticeNote[],
  timelineSteps: StudioTimeline['steps'],
): StudioWaitStep[] {
  const expectedNotesById = new Map(notes.map((note) => [note.noteId, note]));
  const assignedNoteIds = new Set<string>();
  const waitSteps = timelineSteps
    .map((step) => {
      const stepNotes = step.noteIds.flatMap((noteId) => {
        const note = expectedNotesById.get(noteId);
        if (!note || assignedNoteIds.has(noteId)) return [];
        assignedNoteIds.add(noteId);
        return [note];
      });
      if (stepNotes.length === 0) return null;
      return {
        stepIndex: step.stepIndex,
        expectedMs: Math.min(...stepNotes.map((note) => note.expectedMs)),
        notes: stepNotes,
      };
    })
    .filter((step): step is StudioWaitStep => step !== null)
    .sort((left, right) => left.expectedMs - right.expectedMs || left.stepIndex - right.stepIndex);

  const unassignedNotes = notes.filter((note) => !assignedNoteIds.has(note.noteId));
  const fallbackSteps = new Map<number, ExpectedPracticeNote[]>();
  for (const note of unassignedNotes) {
    const stepNotes = fallbackSteps.get(note.expectedMs) ?? [];
    stepNotes.push(note);
    fallbackSteps.set(note.expectedMs, stepNotes);
  }
  waitSteps.push(
    ...[...fallbackSteps.entries()].map(([expectedMs, stepNotes], index) => ({
      stepIndex: timelineSteps.length + index,
      expectedMs,
      notes: stepNotes,
    })),
  );
  return waitSteps.sort((left, right) => left.expectedMs - right.expectedMs || left.stepIndex - right.stepIndex);
}

/**
 * Một phím không bấm hai lần cùng lúc được: nốt cùng cao độ, cùng thời điểm (hai bè đồng âm, hai khuông cùng giai điệu khi
 * tập cả hai tay) chỉ chấm một lần, giữ nốt ngân dài nhất. Timeline đã gộp nốt trùng trong cùng một tay; ở đây gộp nốt trùng
 * giữa hai tay sau khi đã chọn tay tập.
 */
function playableOnce<T extends { midi: number; expectedMs: number; durationMs: number }>(notes: T[]): T[] {
  const kept = new Map<string, T>();
  for (const note of notes) {
    const key = `${note.expectedMs}|${note.midi}`;
    const existing = kept.get(key);
    if (!existing || note.durationMs > existing.durationMs) kept.set(key, note);
  }
  const keep = new Set(kept.values());
  return notes.filter((note) => keep.has(note));
}

export function buildStudioSchedule(timeline: StudioTimeline, options: StudioScheduleOptions): StudioSchedule {
  const { startMeasure, endMeasure, tempoPercent, handMode } = options;
  if (
    !Number.isInteger(startMeasure) ||
    !Number.isInteger(endMeasure) ||
    startMeasure < 1 ||
    endMeasure < startMeasure ||
    endMeasure > timeline.measureCount ||
    !Number.isInteger(tempoPercent) ||
    tempoPercent < 20 ||
    tempoPercent > 200
  ) {
    throw new RangeError('Studio schedule settings are invalid');
  }

  const measures = new Map(timeline.measures.map((measure) => [measure.index, measure]));
  const firstMeasure = measures.get(startMeasure);
  const lastMeasure = measures.get(endMeasure);
  if (!firstMeasure || !lastMeasure) {
    throw new RangeError('Studio timeline does not contain the selected measures');
  }

  const beatToMs = createBeatToMs(timeline, tempoPercent);

  const startMs = beatToMs(firstMeasure.startBeat);
  const endBeat = lastMeasure.startBeat + lastMeasure.beats;
  const durationMs = Math.round(beatToMs(endBeat) - startMs);
  if (durationMs <= 0) {
    throw new RangeError('Studio loop duration must be positive');
  }

  const metronomeClicks: StudioSchedule['metronomeClicks'] = [];
  let activeSignature = timeline.timeSignatures[0] ?? { measure: 1, beats: 4, beatType: 4 };
  for (const measure of timeline.measures) {
    if (measure.index < startMeasure || measure.index > endMeasure) continue;
    activeSignature =
      [...timeline.timeSignatures].reverse().find((signature) => signature.measure <= measure.index) ?? activeSignature;
    const denominatorUnit = 4 / activeSignature.beatType;
    const beatUnit =
      activeSignature.beatType >= 8 && activeSignature.beats > 3 && activeSignature.beats % 3 === 0
        ? denominatorUnit * 3
        : denominatorUnit;
    // ô lấy đà (ô 1 của bản nhạc, hoặc ô ngắn mở đầu đoạn tập) đếm phách từ cuối ô và không gõ mạnh
    const nominal = activeSignature.beats * denominatorUnit;
    const pickup =
      measure.beats < nominal - 1e-6 && ((measure.source ?? measure.index) === 1 || measure.index === startMeasure);
    const offsets: number[] = [];
    if (pickup) {
      for (let offset = measure.beats - beatUnit; offset > -1e-6; offset -= beatUnit) {
        offsets.unshift(Math.max(0, offset));
      }
    } else {
      for (let offset = 0; offset < measure.beats - 1e-6; offset += beatUnit) offsets.push(offset);
    }
    offsets.forEach((offset, i) =>
      metronomeClicks.push({
        expectedMs: Math.round(beatToMs(measure.startBeat + offset) - startMs),
        accent: !pickup && i === 0,
      }),
    );
  }

  const notesInRange = timeline.notes.filter((note) => note.measure >= startMeasure && note.measure <= endMeasure);
  const selectedNotes = notesInRange
    .filter((note) => handMode === 'BOTH' || note.hand === (handMode === 'RIGHT_ONLY' ? 'RIGHT' : 'LEFT'))
    .map((note) => ({
      noteId: note.id,
      measure: note.measure,
      hand: note.hand,
      midi: note.midi,
      expectedMs: Math.round(beatToMs(note.startBeat) - startMs),
      durationMs: Math.max(0, Math.round(beatToMs(note.startBeat + note.durationBeat, true) - beatToMs(note.startBeat))),
      scorable: note.scorable,
    }))
    .sort((left, right) => left.expectedMs - right.expectedMs || left.noteId.localeCompare(right.noteId));

  const visualNotes = selectedNotes;
  const notes = playableOnce(
    visualNotes
      .filter((note) => note.scorable)
      .map(({ noteId, measure, hand, midi, expectedMs, durationMs }) => ({
        noteId,
        measure,
        hand,
        midi,
        expectedMs,
        durationMs,
      })),
  );

  const accompanimentNotes =
    handMode === 'BOTH'
      ? []
      : notesInRange
          .filter((note) => note.scorable && note.hand === (handMode === 'RIGHT_ONLY' ? 'LEFT' : 'RIGHT'))
          .map(({ id: noteId, measure, hand, midi, startBeat }) => ({
            noteId,
            measure,
            hand,
            midi,
            expectedMs: Math.round(beatToMs(startBeat) - startMs),
          }));

  return {
    notes,
    waitSteps: buildWaitSteps(notes, timeline.steps),
    accompanimentSteps: buildWaitSteps(accompanimentNotes, timeline.steps),
    visualNotes,
    metronomeClicks,
    durationMs,
  };
}

/**
 * Đếm vào trước khi vào bài, chỉ có tiếng gõ: hai ô nhịp đủ. Nếu mở đầu bằng ô lấy đà thì đếm tiếp các phách còn thiếu
 * của ô đó, để nốt đầu vào đúng phách và phách mạnh của các ô sau không bị lệch. Tiếng gõ thứ i ở `i * beatMs`.
 */
export function countInOf(timeline: StudioTimeline, startMeasure: number, tempoPercent: number) {
  const latest = <T extends { measure: number }>(items: T[]): T | undefined =>
    items.filter((item) => item.measure <= startMeasure).sort((a, b) => b.measure - a.measure)[0];
  const signature = latest(timeline.timeSignatures) ?? timeline.timeSignatures[0];
  // tempo đang có hiệu lực ở đầu ô bắt đầu: không tính chỗ đổi nằm giữa ô đó
  const tempoAtStart = timeline.tempoChanges
    .filter((change) => change.measure < startMeasure || (change.measure === startMeasure && !change.offset))
    .sort((a, b) => b.measure - a.measure || (b.offset ?? 0) - (a.offset ?? 0))[0];
  const bpm = (tempoAtStart?.bpm ?? timeline.tempoBpm ?? 100) * (tempoPercent / 100);
  const numerator = Math.min(12, Math.max(1, signature?.beats ?? 4));
  const denominator = Math.min(16, Math.max(1, signature?.beatType ?? 4));
  const denominatorUnit = 4 / denominator;
  const beatUnit = denominator >= 8 && numerator > 3 && numerator % 3 === 0 ? denominatorUnit * 3 : denominatorUnit;
  const nominal = numerator * denominatorUnit;
  const beatsPerMeasure = Math.max(1, Math.round(nominal / beatUnit));
  const firstLength = timeline.measures.find((measure) => measure.index === startMeasure)?.beats ?? nominal;
  const countInLength = nominal * 2 + Math.max(0, nominal - firstLength);
  const beats = Math.ceil(countInLength / beatUnit - 1e-6);
  const effectiveBpm = bpm > 0 ? bpm : 20;
  const beatMs = (60000 / effectiveBpm) * beatUnit;
  return {
    beats,
    beatsPerMeasure,
    bpm: effectiveBpm,
    beatMs,
    leadInMs: Math.round((countInLength / beatUnit) * beatMs),
  };
}
