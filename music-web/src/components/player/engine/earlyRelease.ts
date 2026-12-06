const MIN_EXPECTED_DURATION_MS = 200;
const RELEASE_GRACE_MS = 80;
const EARLY_RELEASE_RATIO = 0.5;

export function isEarlyRelease(heldDurationMs: number, expectedDurationMs: number): boolean {
  if (
    !Number.isFinite(heldDurationMs) ||
    !Number.isFinite(expectedDurationMs) ||
    heldDurationMs < 0 ||
    expectedDurationMs < MIN_EXPECTED_DURATION_MS
  ) {
    return false;
  }

  return heldDurationMs + RELEASE_GRACE_MS < expectedDurationMs * EARLY_RELEASE_RATIO;
}
