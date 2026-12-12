import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MIC_EDGE_SAMPLES,
  MIC_HOP_SAMPLES,
  MIC_SAMPLE_RATE,
  MIC_WINDOW_SAMPLES,
  MicAudioWindowBuffer,
  MicNoteTracker,
} from '../../src/components/player/engine/micAudioWindowBuffer.ts';

test('emits overlapping model windows only after a full input window is available', () => {
  const buffer = new MicAudioWindowBuffer();
  assert.deepEqual(buffer.append(new Float32Array(MIC_WINDOW_SAMPLES - 1)), []);

  const [first] = buffer.append(new Float32Array(1).fill(1));
  assert.equal(first.startSample, 0);
  // ranh giới nằm giữa phần chồng lấn, không ở mép đầu cửa sổ sau (xem MIC_EDGE_SAMPLES)
  assert.equal(first.ownedFromSample, 0);
  assert.equal(first.coveredUntilSample, MIC_HOP_SAMPLES + MIC_EDGE_SAMPLES);
  assert.equal(first.samples.length, MIC_WINDOW_SAMPLES);
  assert.equal(first.samples.at(-1), 1);

  const [second] = buffer.append(new Float32Array(MIC_HOP_SAMPLES));
  assert.equal(second.startSample, MIC_HOP_SAMPLES);
  assert.equal(second.ownedFromSample, first.coveredUntilSample);
  assert.equal(second.coveredUntilSample, MIC_HOP_SAMPLES * 2 + MIC_EDGE_SAMPLES);
});

test('flushes the final uncommitted audio and pads short takes with silence', () => {
  const shortBuffer = new MicAudioWindowBuffer();
  const oneSecondOfAudio = new Float32Array(MIC_SAMPLE_RATE).fill(0.5);
  assert.deepEqual(shortBuffer.append(oneSecondOfAudio), []);

  const finalWindow = shortBuffer.finish();
  assert.equal(finalWindow.startSample, 0);
  assert.equal(finalWindow.coveredUntilSample, MIC_SAMPLE_RATE);
  assert.equal(finalWindow.samples.length, MIC_WINDOW_SAMPLES);
  assert.equal(finalWindow.samples[MIC_SAMPLE_RATE - 1], 0.5);
  assert.equal(finalWindow.samples[MIC_SAMPLE_RATE], 0);
  assert.equal(shortBuffer.durationMs, 1000);
});

test('retains the context needed to analyze the final tail after multiple windows', () => {
  const buffer = new MicAudioWindowBuffer();
  const firstWindows = buffer.append(new Float32Array(MIC_WINDOW_SAMPLES + MIC_HOP_SAMPLES).fill(0.25));
  assert.equal(firstWindows.length, 2);

  const finalWindow = buffer.finish();
  // cửa sổ cuối bắt đầu ở đúng nhịp kế tiếp và nhận nối tiếp cửa sổ trước, không hở không chồng
  assert.equal(finalWindow.startSample, MIC_HOP_SAMPLES * 2);
  assert.equal(finalWindow.ownedFromSample, firstWindows[1].coveredUntilSample);
  assert.equal(finalWindow.coveredUntilSample, MIC_WINDOW_SAMPLES + MIC_HOP_SAMPLES);
  assert.equal(finalWindow.samples[0], 0.25);
});

test('finishes once and rejects further audio', () => {
  const buffer = new MicAudioWindowBuffer();
  buffer.finish();
  assert.throws(() => buffer.append(new Float32Array(1)), /already finished/);
  assert.throws(() => buffer.finish(), /already finished/);
});

test('preserves model activation for score-aware note filtering', () => {
  const buffer = new MicAudioWindowBuffer();
  const [window] = buffer.append(new Float32Array(MIC_WINDOW_SAMPLES));
  const tracker = new MicNoteTracker();

  assert.deepEqual(
    tracker.take(window, [{ pitchMidi: 60, startTimeSeconds: 0.5, durationSeconds: 0.25, amplitude: 0.82 }], 0),
    [{ midi: 60, playedMs: 500, durationMs: 250, amplitude: 0.82 }],
  );
});

test('keeps mic note events valid when the model omits duration', () => {
  const buffer = new MicAudioWindowBuffer();
  const [window] = buffer.append(new Float32Array(MIC_WINDOW_SAMPLES));
  const tracker = new MicNoteTracker();

  assert.deepEqual(tracker.take(window, [{ pitchMidi: 60, startTimeSeconds: 0.5 }], 0), [
    { midi: 60, playedMs: 500 },
  ]);
});

test('omits unreliable mic duration estimates clipped by a window boundary', () => {
  const buffer = new MicAudioWindowBuffer();
  const [window] = buffer.append(new Float32Array(MIC_WINDOW_SAMPLES));
  const tracker = new MicNoteTracker();
  const startTimeSeconds = (MIC_WINDOW_SAMPLES - MIC_EDGE_SAMPLES - MIC_SAMPLE_RATE * 0.1) / MIC_SAMPLE_RATE;

  assert.deepEqual(
    tracker.take(window, [{ pitchMidi: 60, startTimeSeconds, durationSeconds: 0.2 }], 0),
    [{ midi: 60, playedMs: Math.round(startTimeSeconds * 1000) }],
  );
});
