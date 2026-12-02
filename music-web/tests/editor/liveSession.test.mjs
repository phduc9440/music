import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ScoreDocument } from '../../src/components/editor/core/ScoreDocument.ts';
import { LiveSession, measureRefsOf, revokesAiDraft } from '../../src/components/editor/live/LiveSession.ts';
import { quarters, score } from './support/score.mjs';

// LiveSession hẹn giờ qua window.setTimeout / setInterval như trên trình duyệt
globalThis.window ??= globalThis;

const SCORE_ID = 'score-1';
const ME = 'me';
const ref = (measureIndex, partIndex = 0) => ({ partIndex, measureIndex });
const range = (from, to) => Array.from({ length: to - from }, (_, i) => ref(from + i));

const docOf = (measures) =>
  ScoreDocument.parse(score(Array.from({ length: measures }, () => quarters('C4', 'D4', 'E4', 'F4'))));

/** Kết nối giả: ghi lại mọi lệnh gửi lên, test tự gọi handlers thay cho máy chủ. */
function fakeTransport() {
  const sent = { locks: [], ops: [], holds: [] };
  const transport = {
    handlers: null,
    sent,
    connected: true,
    start() {},
    async stop() {},
    join() {},
    presence() {},
    save() {},
    hold(hold) {
      sent.holds.push(hold);
    },
    lock(measures, whole, release) {
      sent.locks.push({ measures, whole, release });
    },
    ops(request) {
      sent.ops.push(request);
    },
  };
  const factory = (_scoreId, handlers) => {
    transport.handlers = handlers;
    return transport;
  };
  return { transport, factory };
}

/** Mở phiên trên bản nhạc `measures` ô, đã vào phiên xong (server gửi cả bài). */
function openSession(t, measures) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const doc = docOf(measures);
  const { transport, factory } = fakeTransport();
  const noop = () => {};
  const session = new LiveSession(
    SCORE_ID,
    doc,
    true,
    {
      onState: noop,
      onDocChanged: noop,
      onVersion: noop,
      onNotice: noop,
      onServerError: noop,
      getSelection: () => null,
    },
    factory,
  );
  session.start();
  transport.handlers.onConnect();
  transport.handlers.onJoin({
    scoreId: SCORE_ID,
    sessionId: ME,
    editing: true,
    seq: 0,
    baseVersion: 1,
    xml: doc.serialize(),
    hashes: [Array.from({ length: measures }, (_, i) => `h${i}`)],
    ops: [],
  });
  return { doc, session, transport };
}

/** Server báo: tôi đang giữ các ô `refs`. */
const grant = (transport, refs) =>
  transport.handlers.onLocks({
    scoreId: SCORE_ID,
    wholeHolder: null,
    locks: refs.map((r) => ({ ...r, sessionId: ME })),
  });

const keysOf = (refs) => refs.map((r) => `${r.partIndex}:${r.measureIndex}`).sort();
const released = (transport) => transport.sent.locks.filter((l) => l.release).flatMap((l) => keysOf(l.measures));

test('measureRefsOf: mỗi ô một lần, theo thứ tự gặp, bỏ id không còn', () => {
  const doc = docOf(3);
  assert.deepEqual(measureRefsOf(doc, ['m2-s1-v1-0', 'm0-s1-v1-1', 'm2-s1-v1-3', 'không-có', 'm0-s1-v1-0']), [
    ref(2),
    ref(0),
  ]);
  assert.deepEqual(measureRefsOf(doc, []), []);
});

test('pin: xin khóa các ô và giữ dù vùng chọn đã sang chỗ khác', (t) => {
  const { session, transport } = openSession(t, 8);
  session.pin([ref(3), ref(5)]);
  t.mock.timers.tick(200);
  assert.deepEqual(transport.sent.locks, [{ measures: [ref(3), ref(5)], whole: false, release: false }]);
  grant(transport, [ref(3), ref(5)]);

  // Chọn ô khác rồi để yên rất lâu: ô đã chọn trước đó thì nhả, ô được giữ thì không
  session.setFocus([ref(1)]);
  t.mock.timers.tick(200);
  grant(transport, [ref(1), ref(3), ref(5)]);
  session.setFocus([]);
  t.mock.timers.tick(60_000);
  assert.ok(released(transport).includes('0:1'));
  assert.ok(!released(transport).includes('0:3'));
  assert.ok(!released(transport).includes('0:5'));
});

test('pin([]): thôi giữ thì các ô được nhả', (t) => {
  const { session, transport } = openSession(t, 8);
  session.pin([ref(3), ref(5)]);
  t.mock.timers.tick(200);
  grant(transport, [ref(3), ref(5)]);
  t.mock.timers.tick(10_000);
  assert.deepEqual(released(transport), []);

  session.pin([]);
  t.mock.timers.tick(200);
  assert.deepEqual(released(transport), ['0:3', '0:5']);
});

test('pin quá 64 ô: xin khóa thành nhiều lần, mỗi lần tối đa 64 ô', (t) => {
  const { session, transport } = openSession(t, 70);
  session.pin(range(0, 70));
  t.mock.timers.tick(200);
  const requests = transport.sent.locks.filter((l) => !l.release);
  assert.deepEqual(
    requests.map((l) => l.measures.length),
    [64, 6],
  );
  assert.deepEqual(keysOf(requests.flatMap((l) => l.measures)), keysOf(range(0, 70)));

  // Nhả cũng chia nhỏ như vậy (ô thôi dùng tới 5 giây mới được nhả)
  grant(transport, range(0, 70));
  session.pin([]);
  t.mock.timers.tick(5_200);
  const releases = transport.sent.locks.filter((l) => l.release);
  assert.deepEqual(
    releases.map((l) => l.measures.length),
    [64, 6],
  );
});

test('lệnh chạm 70 ô: gửi thành 2 gói theo ô (64 + 6), không thành thao tác cấu trúc', (t) => {
  const { doc, session, transport } = openSession(t, 70);
  const snapshots = range(0, 70).map(({ partIndex, measureIndex }) => {
    const measure = doc.getMeasure(partIndex, measureIndex);
    return { partIndex, measureIndex, before: measure.cloneNode(true), after: measure.cloneNode(true) };
  });
  session.enqueue({ label: { key: 'editor.cmd.chord.ai' }, snapshots, changedIds: [] }, 'do');

  // Gói đầu: xin khóa đúng 64 ô của nó (không xin cả bài)
  assert.deepEqual(transport.sent.locks, [{ measures: range(0, 64), whole: false, release: false }]);
  grant(transport, range(0, 70));
  assert.equal(transport.sent.ops.length, 1);
  const first = transport.sent.ops[0];
  assert.equal(first.structural, null);
  assert.deepEqual(keysOf(first.measures), keysOf(range(0, 64)));

  // Server xác nhận gói đầu thì gửi gói sau
  transport.handlers.onOp({
    scoreId: SCORE_ID,
    seq: 1,
    opId: first.opId,
    sessionId: ME,
    memberId: 'm-me',
    measures: [],
    structuralXml: null,
    structuralHashes: null,
  });
  assert.equal(transport.sent.ops.length, 2);
  const second = transport.sent.ops[1];
  assert.equal(second.structural, null);
  assert.deepEqual(keysOf(second.measures), keysOf(range(64, 70)));
  assert.notEqual(second.opId, first.opId);
  assert.ok(first.opId.length <= 36 && second.opId.length <= 36);
});

test('lệnh nhỏ vẫn là một gói như cũ', (t) => {
  const { doc, session, transport } = openSession(t, 4);
  const measure = doc.getMeasure(0, 2);
  session.enqueue(
    {
      label: { key: 'editor.cmd.chord.ai' },
      snapshots: [{ partIndex: 0, measureIndex: 2, before: measure.cloneNode(true), after: measure.cloneNode(true) }],
      changedIds: [],
    },
    'do',
  );
  grant(transport, [ref(2)]);
  assert.equal(transport.sent.ops.length, 1);
  assert.deepEqual(keysOf(transport.sent.ops[0].measures), ['0:2']);
});

// ---------------------------------------------------------------- hết 15 phút giữ bản nháp

/** Lệnh đổi ô `measureIndex` (nội dung giữ nguyên là đủ để thử đường gửi). */
function commandOn(doc, measureIndex) {
  const measure = doc.getMeasure(0, measureIndex);
  return {
    label: { key: 'editor.cmd.chord.aiDiscard' },
    snapshots: [{ partIndex: 0, measureIndex, before: measure.cloneNode(true), after: measure.cloneNode(true) }],
    changedIds: [],
  };
}

const ack = (transport, request, seq) =>
  transport.handlers.onOp({
    scoreId: SCORE_ID,
    seq,
    opId: request.opId,
    sessionId: ME,
    memberId: 'm-me',
    measures: [],
    structuralXml: null,
    structuralHashes: null,
  });

test('revokesAiDraft: 3120 (hết 15 phút), 3125 (người khác mở trước), 3119 (khởi động lại) buộc gỡ bản nháp', () => {
  assert.equal(revokesAiDraft(3120), true);
  assert.equal(revokesAiDraft(3125), true);
  assert.equal(revokesAiDraft(3119), true);
  assert.equal(revokesAiDraft(3129), false);
  assert.equal(revokesAiDraft(3128), false);
});

test('hết hạn: lệnh gỡ hợp âm AI gửi được ngay nhờ đang giữ khóa ô, rồi mới báo nhả và thả khóa', (t) => {
  const { doc, session, transport } = openSession(t, 8);
  session.holdAutosave(true);
  session.pin([ref(2), ref(6)]);
  t.mock.timers.tick(200);
  // Người khác đang sửa chỗ khác trong bài
  transport.handlers.onLocks({
    scoreId: SCORE_ID,
    wholeHolder: null,
    locks: [ref(2), ref(6)].map((r) => ({ ...r, sessionId: ME })).concat([{ ...ref(4), sessionId: 'other' }]),
  });
  assert.equal(session.heldByOther(commandOn(doc, 2)), null);
  const lockRequests = transport.sent.locks.length;

  // Server báo hết hạn → web gỡ bản nháp: lệnh gỡ rồi thôi giữ, thôi giữ khóa
  session.enqueue(commandOn(doc, 2), 'do');
  session.holdAutosave(false);
  session.pin([]);
  assert.equal(transport.sent.ops.length, 1, 'gửi ngay, không phải chờ xin khóa');
  assert.equal(transport.sent.locks.length, lockRequests);
  assert.deepEqual(keysOf(transport.sent.ops[0].measures), ['0:2']);
  assert.deepEqual(transport.sent.holds, [true], 'chưa báo nhả khi lệnh gỡ chưa được xác nhận');

  ack(transport, transport.sent.ops[0], 1);
  assert.deepEqual(transport.sent.holds, [true, false]);

  t.mock.timers.tick(5_200);
  assert.deepEqual(released(transport), ['0:2', '0:6']);
});

test('thôi giữ khi không còn lệnh nào chờ: báo nhả ngay', (t) => {
  const { session, transport } = openSession(t, 4);
  session.holdAutosave(true);
  session.holdAutosave(false);
  assert.deepEqual(transport.sent.holds, [true, false]);
});

test('lệnh gỡ bị từ chối: vẫn báo nhả để server không chặn lưu mãi', (t) => {
  const { doc, session, transport } = openSession(t, 4);
  session.holdAutosave(true);
  grant(transport, [ref(1)]);
  session.enqueue(commandOn(doc, 1), 'do');
  session.holdAutosave(false);
  assert.deepEqual(transport.sent.holds, [true]);

  transport.handlers.onRejected({
    scoreId: SCORE_ID,
    opId: transport.sent.ops[0].opId,
    reason: 'CONFLICT',
    seq: 0,
    measures: [],
    structuralXml: null,
  });
  assert.deepEqual(transport.sent.holds, [true, false]);
});
