"""Baseline theo luật để so với AutoHarmonizer: mỗi bước (nửa ô hoặc cả ô, như model) chọn một hợp âm ba của giọng.

Cách làm như sách hòa âm phổ thông: trong giọng trưởng chỉ dùng I, ii, iii, IV, V, vi; giọng thứ dùng i, III, iv, V
(trưởng, theo thứ hòa âm), VI, VII. Mỗi hợp âm được chấm theo số phách nốt giai điệu thuộc hợp âm (nốt ở đầu bước nặng
hơn), trừ phần nốt ngoài hợp âm, cộng một chút ưu tiên cho các bậc chính (I > V > IV > vi > ii > iii). Bước cuối có nốt
kết về hợp âm chủ nếu hợp âm chủ chứa được nốt đó. Bước giống hợp âm bước trước thì giữ nguyên (không ghi lại).

Không phải để dùng thật: chỉ là mốc "một người chơi đàn làm theo luật cơ bản" để chứng minh model có giá trị hơn hay không.
"""

from __future__ import annotations

from fractions import Fraction

from app.chords.evaluate import ChordLabel, ChordTrack, label
from app.chords.melody import MelodySource
from app.chords.theory import Key

# (bậc tính bằng nửa cung từ chủ âm, kind, ưu tiên)
MAJOR_DEGREES = ((0, "major", 0.30), (7, "major", 0.25), (5, "major", 0.20), (9, "minor", 0.12),
                 (2, "minor", 0.10), (4, "minor", 0.03))
MINOR_DEGREES = ((0, "minor", 0.30), (7, "major", 0.25), (5, "minor", 0.20), (8, "major", 0.12),
                 (3, "major", 0.10), (10, "major", 0.03))

STRONG_WEIGHT = Fraction(3, 2)
OUTSIDE_PENALTY = Fraction(1, 2)


def candidates(key: Key) -> list[tuple[ChordLabel, float]]:
    degrees = MAJOR_DEGREES if key.mode == "major" else MINOR_DEGREES
    return [(label((key.tonic + offset) % 12, kind), prior) for offset, kind, prior in degrees]


def harmonize(src: MelodySource, key: Key) -> ChordTrack:
    """Dãy hợp âm theo luật cho các bước của ``src`` (bước không có nốt giữ hợp âm trước)."""
    options = candidates(key)
    tonic = options[0][0]
    steps = [s for s in src.steps if s.notes]
    events: list[tuple[Fraction, ChordLabel]] = []
    previous = None
    for index, step in enumerate(steps):
        def score(item: tuple[ChordLabel, float]) -> float:
            chord, prior = item
            total = Fraction(0)
            for note in step.notes:
                weight = note.length * (STRONG_WEIGHT if note.start == step.start else 1)
                total += weight if note.midi % 12 in chord.pcs else -OUTSIDE_PENALTY * weight
            # Giữ hợp âm cũ khi điểm bằng nhau: đổi hợp âm ít hơn, giống người đệm
            stay = 0.05 if chord == previous else 0.0
            return float(total) + prior * float(step.length) * 0.5 + stay

        best = max(options, key=score)[0]
        last = steps[-1].notes[-1].midi % 12
        if index == len(steps) - 1 and last in tonic.pcs:
            best = tonic
        if best != previous:
            events.append((step.start, best))
            previous = best
    return ChordTrack(events)
