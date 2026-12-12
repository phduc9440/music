import { DEFAULT_TOLERANCE_WINDOW_MS, MAX_LATE_WINDOW_MS } from './FreeRunScorer.ts';
import type { ExpectedPracticeNote } from './FreeRunScorer.ts';
import { isOctaveApart } from './octave.ts';

export interface MicDetectedNote {
  midi: number;
  playedMs: number;
  durationMs?: number;
  amplitude?: number;
}

const HARMONIC_INTERVALS = [12, 19, 24, 28, 31, 34, 36];
const HARMONIC_ONSET_WINDOW_MS = 90;
const HARMONIC_LEVEL_RATIO = 1.25;
const WRONG_NOTE_SEMITONE_RANGE = 2;

function isWithinExpectedWindow(note: MicDetectedNote, expected: ExpectedPracticeNote): boolean {
  const deltaMs = note.playedMs - expected.expectedMs;
  const lateWindowMs = Math.max(
    DEFAULT_TOLERANCE_WINDOW_MS,
    Math.min(MAX_LATE_WINDOW_MS, Math.round((expected.durationMs ?? 0) / 2)),
  );
  return deltaMs >= -DEFAULT_TOLERANCE_WINDOW_MS && deltaMs <= lateWindowMs;
}

function expectedNotesNear(
  note: MicDetectedNote,
  expectedNotes: readonly ExpectedPracticeNote[],
  loopDurationMs?: number,
): ExpectedPracticeNote[] {
  const duration = loopDurationMs && loopDurationMs > 0 ? loopDurationMs : null;
  const cycle = duration ? Math.max(0, Math.floor(note.playedMs / duration)) : 0;
  const firstCycle = duration ? Math.max(0, cycle - 1) : 0;
  const lastCycle = duration ? cycle + 1 : 0;
  const nearby: ExpectedPracticeNote[] = [];

  for (let currentCycle = firstCycle; currentCycle <= lastCycle; currentCycle += 1) {
    const offsetMs = duration ? currentCycle * duration : 0;
    for (const expected of expectedNotes) {
      const shifted = offsetMs ? { ...expected, expectedMs: expected.expectedMs + offsetMs } : expected;
      if (isWithinExpectedWindow(note, shifted)) nearby.push(shifted);
    }
  }
  return nearby;
}

function isLikelyHarmonic(note: MicDetectedNote, fundamental: MicDetectedNote): boolean {
  const interval = note.midi - fundamental.midi;
  if (
    interval <= 0 ||
    !HARMONIC_INTERVALS.some((harmonic) => Math.abs(interval - harmonic) <= 1) ||
    Math.abs(note.playedMs - fundamental.playedMs) > HARMONIC_ONSET_WINDOW_MS
  ) {
    return false;
  }

  return (
    note.amplitude !== undefined &&
    fundamental.amplitude !== undefined &&
    note.amplitude <= fundamental.amplitude * HARMONIC_LEVEL_RATIO
  );
}

/**
 * Keep score-matching notes and nearby wrong-key notes, while dropping unrelated pitches and
 * weaker overtones of a score-matching fundamental before they become false scoring events.
 */
export function filterMicNotesForScore(
  notes: readonly MicDetectedNote[],
  expectedNotes: readonly ExpectedPracticeNote[],
  loopDurationMs?: number,
): MicDetectedNote[] {
  const nearbyExpected = notes.map((note) => expectedNotesNear(note, expectedNotes, loopDurationMs));
  const scoreMatches = notes.map((note, index) =>
    nearbyExpected[index].some((expected) => expected.midi === note.midi),
  );

  return notes.filter((note, index) => {
    const expected = nearbyExpected[index];
    if (expected.length === 0) return false;
    if (scoreMatches[index]) return true;

    const plausibleWrongPitch = expected.some(
      (candidate) =>
        Math.abs(candidate.midi - note.midi) <= WRONG_NOTE_SEMITONE_RANGE || isOctaveApart(candidate.midi, note.midi),
    );
    if (!plausibleWrongPitch) return false;

    return !notes.some(
      (fundamental, fundamentalIndex) =>
        fundamentalIndex !== index && scoreMatches[fundamentalIndex] && isLikelyHarmonic(note, fundamental),
    );
  });
}
