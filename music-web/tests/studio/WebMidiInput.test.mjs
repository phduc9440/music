import assert from 'node:assert/strict';
import test from 'node:test';

import { connectMidi } from '../../src/components/player/engine/webMidiInput.ts';

/** Đàn MIDI giả: một cổng vào dùng chung cho mọi lần requestMIDIAccess, như cổng thật của trình duyệt. */
function fakeKeyboard() {
  const input = { name: 'Test keyboard', onmidimessage: null };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { requestMIDIAccess: async () => ({ inputs: { forEach: (fn) => fn(input) }, onstatechange: null }) },
  });
  const send = (...bytes) => input.onmidimessage?.({ data: new Uint8Array(bytes) });
  return { input, send };
}

test('connectMidi báo nhấn phím (lực 0–1), nhả phím (note-off và note-on lực 0) và danh sách đàn', async () => {
  const { send } = fakeKeyboard();
  const events = [];
  let status = null;
  await connectMidi(
    (midi, velocity) => events.push(['on', midi, velocity]),
    (s) => (status = s),
    (midi) => events.push(['off', midi]),
  );
  send(0x90, 60, 127);
  send(0x80, 60, 0);
  send(0x90, 64, 0);
  assert.deepEqual(events, [
    ['on', 60, 1],
    ['off', 60],
    ['off', 64],
  ]);
  assert.deepEqual(status, { state: 'ready', devices: ['Test keyboard'] });
});

test('ngắt lần nối cũ không cắt lần nối mới dùng chung cổng (StrictMode chạy effect hai lần)', async () => {
  const { input, send } = fakeKeyboard();
  const received = [];
  const stopFirst = await connectMidi(
    () => received.push('first'),
    () => {},
  );
  await connectMidi(
    () => received.push('second'),
    () => {},
  );
  stopFirst(); // lần nối trước dọn dẹp muộn, sau khi lần sau đã gắn trình xử lý
  send(0x90, 60, 100);
  assert.deepEqual(received, ['second']);
  assert.notEqual(input.onmidimessage, null);
});

test('trình duyệt không có Web MIDI thì báo unsupported', async () => {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  let status = null;
  await connectMidi(
    () => {},
    (s) => (status = s),
  );
  assert.deepEqual(status, { state: 'unsupported' });
});
