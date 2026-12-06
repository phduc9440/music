export interface StudioPauseInterval {
  startMs: number;
  endMs: number | null;
}

/** Convert an input timestamp to active-play time, excluding completed pauses. */
export function activeTimeExcludingPauses(
  timestampMs: number,
  pauses: readonly StudioPauseInterval[],
  clampDuringPause = false,
): number | null {
  if (!Number.isFinite(timestampMs)) return null;
  let excludedMs = 0;
  for (const pause of pauses) {
    if (timestampMs < pause.startMs) break;
    if (pause.endMs === null || timestampMs < pause.endMs) {
      return clampDuringPause ? pause.startMs - excludedMs : null;
    }
    excludedMs += Math.max(0, pause.endMs - pause.startMs);
  }
  return timestampMs - excludedMs;
}
