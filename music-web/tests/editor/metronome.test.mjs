import { test } from 'node:test';
import assert from 'node:assert/strict';

import { beatUnit, buildClicks, firstClickAtOrAfter } from '../../src/components/player/engine/metronome.ts';
import { PlayerEngine } from '../../src/components/player/engine/PlayerEngine.ts';

/** Ô nhịp đều nhau ở 60 BPM (1 nốt đen = 1 giây), `lengths` là độ dài từng ô (đơn vị nốt đen). */
const measures = (lengths) => {
  let start = 0;
  let beat = 0;
  return lengths.map((lengthBeats, index) => {
    const m = { index, order: index, start, end: start + lengthBeats, startBeat: beat, lengthBeats };
    start += lengthBeats;
    beat += lengthBeats;
    return m;
  });
};

const near = (a, b) => Math.abs(a - b) < 1e-9;

test('metronome: phách theo số chỉ nhịp, nhịp kép gõ theo nốt chấm dôi', () => {
  assert.equal(beatUnit('4/4'), 1);
  assert.equal(beatUnit('3/4'), 1);
  assert.equal(beatUnit('2/2'), 2);
  assert.equal(beatUnit('3/8'), 0.5);
  assert.equal(beatUnit('6/8'), 1.5);
  assert.equal(beatUnit('12/8'), 1.5);
  assert.equal(beatUnit(''), 1);
  assert.equal(beatUnit('x'), 1);
});

test('metronome: 4/4 gõ 4 phách mỗi ô, phách đầu ô mạnh', () => {
  const clicks = buildClicks(measures([4, 4]), '4/4');
  assert.deepEqual(
    clicks.map((c) => c.time),
    [0, 1, 2, 3, 4, 5, 6, 7],
  );
  assert.deepEqual(
    clicks.map((c) => c.accent),
    [true, false, false, false, true, false, false, false],
  );
});

test('metronome: 6/8 gõ 2 phách mỗi ô', () => {
  const clicks = buildClicks(measures([3, 3]), '6/8');
  assert.deepEqual(
    clicks.map((c) => [c.time, c.accent]),
    [
      [0, true],
      [1.5, false],
      [3, true],
      [4.5, false],
    ],
  );
});

test('metronome: ô lấy đà đếm từ cuối ô và không gõ mạnh; ô cuối ngắn đếm từ đầu', () => {
  // lấy đà 1 phách, một ô đủ, ô cuối 3 phách
  const clicks = buildClicks(measures([1, 4, 3]), '4/4');
  assert.deepEqual(
    clicks.map((c) => [c.time, c.accent]),
    [
      [0, false],
      [1, true],
      [2, false],
      [3, false],
      [4, false],
      [5, true],
      [6, false],
      [7, false],
    ],
  );
});

test('metronome: theo thời gian thật của ô (đổi tempo, dấu lặp lại phát lại ô)', () => {
  // ô 0 ở 120 BPM (2 giây cho 4 phách), sau đó phát lại chính ô 0 (dấu lặp) ở 60 BPM
  const ms = [
    { index: 0, order: 0, start: 0, end: 2, startBeat: 0, lengthBeats: 4 },
    { index: 0, order: 1, start: 2, end: 6, startBeat: 4, lengthBeats: 4 },
  ];
  const clicks = buildClicks(ms, '4/4');
  assert.equal(clicks.length, 8);
  assert.ok(near(clicks[1].time, 0.5));
  assert.ok(near(clicks[5].time, 3));
  assert.equal(clicks[4].accent, true);
});

test('metronome: tìm tiếng gõ đầu tiên từ một vị trí', () => {
  const clicks = buildClicks(measures([4]), '4/4');
  assert.equal(firstClickAtOrAfter(clicks, 0), 0);
  assert.equal(firstClickAtOrAfter(clicks, 1), 1);
  assert.equal(firstClickAtOrAfter(clicks, 1.2), 2);
  assert.equal(firstClickAtOrAfter(clicks, 9), 4);
});

/** Engine thật với đồng hồ chạy tay và tiếng gõ được ghi lại (không cần WebAudio). */
function makeEngine(options = {}) {
  let now = 0;
  const heard = [];
  const engine = new PlayerEngine({
    ctx: {},
    now: () => now,
    autoTick: false,
    click: (_ctx, start, accent) => {
      heard.push({ start, accent });
      return { endsAt: start + 0.07, kill: () => undefined };
    },
    ...options,
  });
  const ms = measures([4, 4]);
  engine.setTimeline(
    {
      baseBpm: 60,
      timeSignature: '4/4',
      measureCount: 2,
      total: 8,
      measures: ms,
      // nốt "câm" (silent) để engine có nội dung mà không cần nhạc cụ thật
      events: [{ time: 0, duration: 8, midi: 60, gain: 1, part: 0, staff: 1, trackId: 't', silent: true }],
      tracks: [{ id: 't', part: 0, staff: 1, label: 'Piano' }],
      maxDuration: 8,
    },
    () => 'piano',
  );
  const advance = (seconds) => {
    for (let t = 0; t < seconds; t += 0.025) {
      now += 0.025;
      engine.tick();
    }
  };
  return { engine, heard, advance };
}

test('engine: tắt metronome thì không gõ', () => {
  const { engine, heard, advance } = makeEngine();
  engine.play();
  advance(3);
  assert.equal(heard.length, 0);
});

test('engine: bật metronome thì gõ đúng phách, phách đầu ô mạnh', () => {
  const { engine, heard, advance } = makeEngine({ metronome: true });
  engine.play();
  advance(5.5);
  // bắt đầu sau 0,05 giây; đã hẹn trước 0,25 giây nên tới 5,5 giây đã có 6 tiếng gõ (0..5)
  assert.deepEqual(
    heard.map((h) => Math.round((h.start - 0.05) * 1000) / 1000),
    [0, 1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    heard.map((h) => h.accent),
    [true, false, false, false, true, false],
  );
});

test('engine: tempo 50% thì phách giãn gấp đôi', () => {
  const { engine, heard, advance } = makeEngine({ metronome: true, tempoPercent: 50 });
  engine.play();
  advance(4.5);
  assert.deepEqual(
    heard.map((h) => Math.round((h.start - 0.05) * 1000) / 1000),
    [0, 2, 4],
  );
});

test('engine: bật giữa chừng thì gõ từ phách kế tiếp, không gõ bù phách đã qua', () => {
  const { engine, heard, advance } = makeEngine();
  engine.play();
  advance(1.5);
  engine.setMetronome(true);
  advance(1.0);
  assert.ok(heard.length >= 1);
  assert.ok(heard.every((h) => h.start >= 1.5));
  assert.ok(near(Math.round((heard[0].start - 0.05) * 1000) / 1000, 2));
});

test('engine: tua tới giữa bài thì gõ tiếp từ đúng phách ở đó', () => {
  const { engine, heard, advance } = makeEngine({ metronome: true });
  engine.play();
  advance(0.5);
  heard.length = 0;
  engine.seek(5);
  advance(1.2);
  assert.ok(heard.length >= 1);
  // sau khi tua, tiếng gõ đầu là phách ở vị trí 5 (phách 2 của ô 2), không mạnh
  assert.equal(heard[0].accent, false);
});

test('engine: lặp A-B thì mỗi vòng gõ lại từ phách đầu đoạn, phách đầu mạnh', () => {
  const { engine, heard, advance } = makeEngine({ metronome: true });
  // lặp riêng ô thứ 2 (chỉ số 1: giây 4 tới 8), không đếm nhịp vào
  engine.setLoop({ a: 1, b: 1, enabled: true, countIn: false, speedUp: false });
  engine.play();
  advance(8.5);
  const accents = heard.filter((h) => h.accent).map((h) => Math.round((h.start - 0.05) * 1000) / 1000);
  // vòng 1 bắt đầu ngay, vòng 2 sau 4 giây, vòng 3 sau 8 giây
  assert.deepEqual(accents, [0, 4, 8]);
  assert.equal(heard.length, 9);
});

test('metronome: đổi số chỉ nhịp giữa bài thì mỗi ô gõ theo nhịp của ô đó', () => {
  const ms = measures([4, 3]);
  ms[0].timeSignature = '4/4';
  ms[1].timeSignature = '6/8';
  assert.deepEqual(
    buildClicks(ms, '4/4').map((c) => [c.time, c.accent]),
    [
      [0, true],
      [1, false],
      [2, false],
      [3, false],
      [4, true],
      [5.5, false],
    ],
  );
});

test('metronome: ô đầu 2/4 đứng trước ô 4/4 không bị coi là ô lấy đà', () => {
  const ms = measures([2, 4]);
  ms[0].timeSignature = '2/4';
  ms[1].timeSignature = '4/4';
  assert.equal(buildClicks(ms, '2/4')[0].accent, true);
});

test('engine: đếm vào đoạn lặp theo nhịp và tốc độ của ô đầu đoạn', () => {
  const { engine, heard, advance } = makeEngine();
  // ô 1: 4/4 ở 60 BPM; ô 2: 3/4 nhanh gấp đôi (mỗi nốt đen 0,5 giây)
  const ms = measures([4, 3]);
  ms[0].timeSignature = '4/4';
  Object.assign(ms[1], { timeSignature: '3/4', end: ms[1].start + 1.5 });
  engine.setTimeline(
    {
      baseBpm: 60,
      timeSignature: '4/4',
      measureCount: 2,
      total: 5.5,
      measures: ms,
      events: [{ time: 0, duration: 5.5, midi: 60, gain: 1, part: 0, staff: 1, trackId: 't', silent: true }],
      tracks: [{ id: 't', part: 0, staff: 1, label: 'Piano' }],
      maxDuration: 5.5,
    },
    () => 'piano',
  );
  engine.setLoop({ a: 1, b: 1, enabled: true, countIn: true, speedUp: false });
  engine.play();
  advance(0.1);
  assert.deepEqual(
    heard.map((h) => Math.round((h.start - heard[0].start) * 1000) / 1000),
    [0, 0.5, 1],
  );
});
