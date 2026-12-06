import assert from 'node:assert/strict';
import test from 'node:test';

import { buildPlayback, gradualOf, metricWeight } from '../../src/components/editor/audio/playback.ts';
import { buildClicks } from '../../src/components/player/engine/metronome.ts';
import { ScoreDocument } from '../../src/components/editor/core/ScoreDocument.ts';
import { note, quarters, score } from './support/score.mjs';

const words = (text) =>
  `<direction placement="above"><direction-type><words>${text}</words></direction-type></direction>`;
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
const plan = (measures, opts) => buildPlayback(ScoreDocument.parse(score(measures, opts)), 60);

// ---- nhấn theo phách ----

test('nhấn theo phách: phách đầu mạnh, phách 3 của 4/4 vừa, giữa hai phách nhẹ', () => {
  const m = { beats: 4, beatType: 4, free: false };
  assert.ok(metricWeight(m, 0, 4, false) > metricWeight(m, 2, 4, false));
  assert.ok(metricWeight(m, 2, 4, false) > metricWeight(m, 1, 4, false));
  assert.equal(metricWeight(m, 1, 4, false), 1);
  assert.ok(metricWeight(m, 1.5, 4, false) < 1);
});

test('nhấn theo phách: 6/8 đếm theo nốt chấm dôi, 3/4 không có phách vừa, nhịp tự do không nhấn', () => {
  const six = { beats: 6, beatType: 8, free: false };
  assert.equal(metricWeight(six, 1.5, 3, false), 1); // phách 2 của 6/8
  assert.ok(metricWeight(six, 0.5, 3, false) < 1); // nốt móc đơn thứ 2: giữa phách
  const three = { beats: 3, beatType: 4, free: false };
  assert.equal(metricWeight(three, 2, 3, false), 1);
  assert.equal(metricWeight({ beats: 4, beatType: 4, free: true }, 0.5, 4, false), 1);
});

test('nhấn theo phách: ô lấy đà tính phách từ cuối ô; ô cuối ngắn vẫn tính từ đầu ô', () => {
  const m = { beats: 4, beatType: 4, free: false };
  // lấy đà 1 phách: nốt duy nhất là phách 4, không phải phách đầu
  assert.equal(metricWeight(m, 0, 1, true), 1);
  // ô cuối 3 phách: nốt đầu vẫn là phách đầu ô
  assert.ok(metricWeight(m, 0, 3, false) > 1);
});

test('bản nhạc không ghi sắc thái: nốt phách đầu to hơn nốt phách 2, nốt móc đơn lệch phách nhỏ hơn', () => {
  const eighth = (p) => note(p, { dur: 1, type: 'eighth' });
  const p = buildPlayback(
    ScoreDocument.parse(
      score([quarters('C4', 'C4', 'C4') + eighth('C4') + eighth('C4')], { divisions: 2 }).replace(
        /<duration>1<\/duration><type>quarter<\/type>/g,
        '<duration>2</duration><type>quarter</type>',
      ),
    ),
    60,
  );
  const byBeat = new Map(p.notes.map((n) => [n.beat, n.gain]));
  assert.ok(byBeat.get(0) > byBeat.get(1), 'phách đầu to hơn phách 2');
  assert.ok(byBeat.get(3) > byBeat.get(3.5), 'nốt đúng phách to hơn nốt giữa phách');
  // thời điểm nốt không bị xê dịch (chấm điểm luyện tập và vạch phát dựa vào đây)
  assert.ok(near(p.notes.find((n) => n.beat === 1).time, 1));
});

test('lệch lực đánh cố định: dựng lại cùng bản nhạc ra đúng cùng âm lượng', () => {
  const a = plan([quarters('C4', 'D4', 'E4', 'F4'), quarters('G4', 'A4', 'B4', 'C5')]);
  const b = plan([quarters('C4', 'D4', 'E4', 'F4'), quarters('G4', 'A4', 'B4', 'C5')]);
  assert.deepEqual(
    a.notes.map((n) => n.gain),
    b.notes.map((n) => n.gain),
  );
  // các phách giống nhau ở hai ô vẫn hơi khác nhau (không đều như máy), nhưng chỉ vài phần trăm
  const second = a.notes.filter((n) => n.beat === 1 || n.beat === 5).map((n) => n.gain);
  assert.ok(Math.abs(second[0] - second[1]) / second[0] < 0.07);
});

// ---- chậm dần / nhanh dần ----

test('đọc chữ chỉ dẫn tempo dần dần', () => {
  for (const t of ['rit.', 'Rit.', 'ritard.', 'ritardando', 'riten.', 'rall.', 'rallentando', 'allargando'])
    assert.equal(gradualOf(t), 'slower', t);
  for (const t of ['poco rit.', 'molto rall.', 'rit. e dim.', 'un poco ritardando'])
    assert.equal(gradualOf(t), 'slower', t);
  for (const t of ['accel.', 'accelerando', 'stringendo', 'poco a poco accel.', 'sempre più stringendo'])
    assert.equal(gradualOf(t), 'faster', t);
  for (const t of ['a tempo', 'A Tempo', 'Tempo I', 'tempo primo']) assert.equal(gradualOf(t), 'reset', t);
  for (const t of ['dolce', 'cresc.', 'ritmico', 'Allegro', '']) assert.equal(gradualOf(t), null, t);
});

test('rit. ở ô cuối: các phách giãn dần, bài dài hơn, ô trước không đổi', () => {
  const plain = plan([quarters('C4', 'D4', 'E4', 'F4'), quarters('G4', 'G4', 'G4', 'G4')]);
  const rit = plan([quarters('C4', 'D4', 'E4', 'F4'), words('rit.') + quarters('G4', 'G4', 'G4', 'G4')]);
  // ô 1 giữ nguyên 60 BPM
  assert.ok(near(rit.measures[0].end, 4));
  assert.ok(rit.total > plain.total + 0.3, `${rit.total} > ${plain.total}`);
  const starts = rit.notes.filter((n) => n.measure === 1).map((n) => n.time);
  const gaps = starts.slice(1).map((t, i) => t - starts[i]);
  for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] > gaps[i - 1], 'mỗi phách dài hơn phách trước');
  assert.ok(near(starts[0], 4), 'phách đầu chỗ rit. chưa chậm');
});

test('accel. thì các phách ngắn dần; a tempo trả về tempo cũ', () => {
  const p = plan([
    words('accel.') + quarters('C4', 'C4', 'C4', 'C4'),
    words('a tempo') + quarters('C4', 'C4', 'C4', 'C4'),
  ]);
  const t = p.notes.map((n) => n.time);
  assert.ok(t[3] - t[2] < t[1] - t[0], 'nhanh dần trong ô 1');
  // ô 2 về lại đúng 60 BPM: mỗi phách 1 giây
  for (let i = 5; i < 8; i++) assert.ok(near(t[i] - t[i - 1], 1), `phách ${i}: ${t[i] - t[i - 1]}`);
});

test('rit. không có a tempo thì chỉ kéo dài tối đa 4 ô rồi về tempo cũ', () => {
  const bars = [words('rit.') + quarters('C4', 'C4', 'C4', 'C4')];
  for (let i = 0; i < 6; i++) bars.push(quarters('C4', 'C4', 'C4', 'C4'));
  const p = plan(bars);
  const last = p.notes.filter((n) => n.measure === 6).map((n) => n.time);
  for (let i = 1; i < last.length; i++) assert.ok(near(last[i] - last[i - 1], 1), 'ô 7 lại 60 BPM');
  const ninth = p.notes.filter((n) => n.measure === 2).map((n) => n.time);
  assert.ok(ninth[1] - ninth[0] > 1.05, 'ô 3 vẫn đang chậm dần');
});

test('metronome gõ trùng nốt khi chậm dần (theo lưới thời điểm thật của ô)', () => {
  const p = plan([quarters('C4', 'D4', 'E4', 'F4'), words('rit.') + quarters('G4', 'G4', 'G4', 'G4')]);
  assert.ok(p.measures[1].gridTimes, 'ô có rit. có lưới thời điểm');
  assert.equal(p.measures[0].gridTimes, undefined, 'ô tempo đều không cần lưới');
  const clicks = buildClicks(p.measures, '4/4');
  const notes = p.notes.map((n) => n.time);
  assert.equal(clicks.length, 8);
  clicks.forEach((c, i) => assert.ok(near(c.time, notes[i], 1e-9), `phách ${i}: ${c.time} vs ${notes[i]}`));
});
