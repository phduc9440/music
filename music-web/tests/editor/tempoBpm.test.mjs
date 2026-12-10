import assert from 'node:assert/strict';
import test from 'node:test';

import { bpmOfPercent, percentForBpm } from '../../src/components/player/state/settings.ts';

test('tốc độ hiển thị BPM nhưng vẫn lưu theo % của tempo gốc', () => {
  assert.equal(bpmOfPercent(100, 120), 120);
  assert.equal(bpmOfPercent(50, 90), 45);
  assert.equal(percentForBpm(60, 120, 100), 50);
  assert.equal(percentForBpm(500, 120, 100), 200);
  assert.equal(percentForBpm(1, 120, 100), 20);
});

test('bấm tăng / giảm từng BPM ở bản nhạc nhanh không bị kẹt', () => {
  // tempo gốc 160: 1% = 1,6 BPM nên làm tròn có thể trả về đúng mức đang đứng
  for (const direction of [1, -1]) {
    let percent = 100;
    for (let i = 0; i < 20; i += 1) {
      const next = percentForBpm(bpmOfPercent(percent, 160) + direction, 160, percent);
      assert.ok(direction * (next - percent) > 0, `kẹt ở ${percent}%`);
      percent = next;
    }
  }
});
