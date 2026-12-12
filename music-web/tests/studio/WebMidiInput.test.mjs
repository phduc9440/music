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
  assert.deepEqual(status, {
    state: 'ready',
    devices: ['Test keyboard'],
    available: [{ id: 'Test keyboard', name: 'Test keyboard' }],
  });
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

/** Nhiều cổng, cắm / rút được. */
function fakePorts(...names) {
  const ports = names.map((name) => ({ id: name, name, state: 'connected', onmidimessage: null }));
  const access = { inputs: { forEach: (fn) => ports.forEach(fn) }, onstatechange: null };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { requestMIDIAccess: async () => access },
  });
  return {
    access,
    ports,
    send: (i, bytes, timeStamp) => ports[i].onmidimessage?.({ data: new Uint8Array(bytes), timeStamp }),
  };
}

/** Nối và gom sự kiện. */
async function listen(options) {
  const events = [];
  const statuses = [];
  const stop = await connectMidi(
    (midi, _v, at) => events.push(['on', midi, at]),
    (s) => statuses.push(s),
    (midi, at) => events.push(['off', midi, at]),
    (cc, value, at) => events.push(['cc', cc, value, at]),
    options,
  );
  return { events, statuses, stop };
}

test('truyền lúc nhấn thật dù callback chạy trễ; timestamp vô lý thì dùng giờ hiện tại', async () => {
  const { send } = fakePorts('A');
  const { events } = await listen();
  const pressed = performance.now() - 120;
  send(0, [0x90, 60, 100], pressed);
  send(0, [0xb0, 64, 127], pressed + 5);
  send(0, [0x80, 60, 0], pressed + 10);
  assert.deepEqual(events, [
    ['on', 60, pressed],
    ['cc', 64, 127, pressed + 5],
    ['off', 60, pressed + 10],
  ]);
  for (const bad of [0, undefined, performance.now() + 60_000]) {
    const before = performance.now();
    send(0, [0x90, 62, 100], bad);
    assert.ok(events.at(-1)[2] >= before && events.at(-1)[2] <= performance.now());
  }
});

test('rút đàn và "tắt hết nốt" (CC123) báo nhả mọi phím, pedal đang giữ', async () => {
  const { send, ports, access } = fakePorts('A');
  const { events } = await listen();
  const at = performance.now();
  send(0, [0x90, 60, 100], at);
  send(0, [0x90, 64, 100], at);
  send(0, [0xb0, 123, 0], at);
  assert.deepEqual(
    events.filter((e) => e[0] === 'off').map((e) => e[1]),
    [60, 64],
  );
  send(0, [0x90, 67, 100], at);
  send(0, [0xb0, 64, 127], at);
  events.length = 0;
  ports[0].state = 'disconnected';
  access.onstatechange();
  assert.deepEqual(
    events.map((e) => e.slice(0, e[0] === 'cc' ? 3 : 2)),
    [
      ['off', 67],
      ['cc', 64, 0],
    ],
  );
});

test('chọn đàn, bỏ kênh trống, và một phím gửi từ hai cổng chỉ tính một lần', async () => {
  const both = fakePorts('A', 'B');
  const all = await listen();
  const at = performance.now();
  both.send(0, [0x90, 60, 100], at);
  both.send(1, [0x90, 60, 100], at + 0.1);
  both.send(0, [0x80, 60, 0], at + 0.2);
  both.send(1, [0x80, 60, 0], at + 0.3);
  both.send(0, [0x99, 40, 100], at); // kênh 10
  assert.equal(all.events.filter((e) => e[0] === 'on').length, 1);
  all.stop();

  const one = await listen({ deviceId: 'B' });
  both.send(0, [0x90, 60, 100], at);
  both.send(1, [0x90, 62, 100], at);
  assert.deepEqual(
    one.events.map((e) => e[1]),
    [62],
  );
  assert.deepEqual(one.statuses.at(-1).devices, ['B']);
  // Rút đàn đã chọn: nghe các đàn còn lại
  both.ports[1].state = 'disconnected';
  both.access.onstatechange();
  assert.deepEqual(one.statuses.at(-1).devices, ['A']);
});
