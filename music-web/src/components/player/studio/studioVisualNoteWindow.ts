export interface TimedVisualNote {
  expectedMs: number;
}

const VISIBLE_PAST_TOLERANCE_MS = 180;

export function visibleStudioNoteOccurrences<T extends TimedVisualNote>(
  notes: readonly T[],
  elapsedMs: number,
  durationMs: number,
  loop: boolean,
  windowMs: number,
): (T & { expectedMs: number })[] {
  return notes.flatMap((note) => {
    const cycle =
      loop && durationMs > 0
        ? Math.max(0, Math.ceil((elapsedMs - note.expectedMs - VISIBLE_PAST_TOLERANCE_MS) / durationMs))
        : 0;
    const expectedMs = note.expectedMs + cycle * durationMs;
    const untilHit = expectedMs - elapsedMs;
    return untilHit >= -VISIBLE_PAST_TOLERANCE_MS && untilHit <= windowMs ? [{ ...note, expectedMs }] : [];
  });
}
