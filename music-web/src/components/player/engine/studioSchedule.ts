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
      return { startBeat: measure.startBeat, bpm: change.bpm };
    }),
  ].sort((left, right) => left.startBeat - right.startBeat);

  return (targetBeat: number): number => {
    if (!Number.isFinite(targetBeat) || targetBeat < 0) {
      throw new RangeError('Studio timeline beat is invalid');
    }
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
  };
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
    for (let beatOffset = 0; beatOffset < measure.beats - 1e-6; beatOffset += beatUnit) {
      metronomeClicks.push({
        expectedMs: Math.round(beatToMs(measure.startBeat + beatOffset) - startMs),
        accent: beatOffset === 0,
      });
    }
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
      durationMs: Math.max(0, Math.round(beatToMs(note.startBeat + note.durationBeat) - beatToMs(note.startBeat))),
      scorable: note.scorable,
    }))
    .sort((left, right) => left.expectedMs - right.expectedMs || left.noteId.localeCompare(right.noteId));

  const visualNotes = selectedNotes;
  const notes = visualNotes
    .filter((note) => note.scorable)
    .map(({ noteId, measure, hand, midi, expectedMs, durationMs }) => ({
      noteId,
      measure,
      hand,
      midi,
      expectedMs,
      durationMs,
    }));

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

/** Đếm hai ô nhịp trước khi vào bài, không phụ thuộc ô đầu có phải ô lấy đà hay không. */
export function countInOf(timeline: StudioTimeline, startMeasure: number, tempoPercent: number) {
  const latest = <T extends { measure: number }>(items: T[]): T | undefined =>
    items.filter((item) => item.measure <= startMeasure).sort((a, b) => b.measure - a.measure)[0];
  const signature = latest(timeline.timeSignatures) ?? timeline.timeSignatures[0];
  const bpm = (latest(timeline.tempoChanges)?.bpm ?? timeline.tempoBpm ?? 100) * (tempoPercent / 100);
  const numerator = Math.min(12, Math.max(1, signature?.beats ?? 4));
  const denominator = Math.min(16, Math.max(1, signature?.beatType ?? 4));
  const denominatorUnit = 4 / denominator;
  const beatUnit =
    denominator >= 8 && numerator > 3 && numerator % 3 === 0 ? denominatorUnit * 3 : denominatorUnit;
  const beatsPerMeasure = Math.max(1, Math.round((numerator * denominatorUnit) / beatUnit));
  const beats = beatsPerMeasure * 2;
  const effectiveBpm = bpm > 0 ? bpm : 20;
  const beatMs = (60000 / effectiveBpm) * beatUnit;
  return { beats, beatsPerMeasure, bpm: effectiveBpm, beatMs, leadInMs: Math.round(beats * beatMs) };
}
