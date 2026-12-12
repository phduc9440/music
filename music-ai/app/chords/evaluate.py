"""Đánh giá gợi ý hợp âm so với hợp âm tham chiếu (hợp âm in trên bản nhạc gốc), không cần người nghe chấm.

Mỗi bản tham chiếu là một MusicXML có giai điệu và ``<harmony>`` đúng như bản in. Gợi ý (của model hoặc của baseline) được
so trên **từng nốt giai điệu** (nốt cao nhất khuông giai điệu, như :func:`app.chords.melody.load_melody`), có trọng số theo
trường độ của nốt:

* ``rootAccuracy``: hợp âm gợi ý cùng nốt gốc với hợp âm tham chiếu đang vang ở nốt đó;
* ``majMinAccuracy``: cùng nốt gốc và cùng tính chất trưởng / thứ / giảm / tăng / treo (kiểu "majmin" của MIREX, bỏ qua
  nốt 7, nốt thêm và bass);
* ``exactAccuracy``: cùng nốt gốc và cùng tập nốt;
* ``chordToneRate``: nốt giai điệu thuộc hợp âm gợi ý (nốt nào cũng tính; ``strongChordToneRate`` chỉ tính nốt bắt đầu ở
  đầu phách). Số này đo độ "hợp tai" mà không cần đáp án; tính cả cho hợp âm tham chiếu để làm mốc;
* ``changesPerMeasure``: số lần đổi hợp âm trung bình mỗi ô (mật độ), so với tham chiếu.

Nốt chưa có hợp âm tham chiếu (trước hợp âm đầu tiên) không tính vào các tỉ lệ đúng.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from bisect import bisect_right
from dataclasses import dataclass, field
from fractions import Fraction
from typing import Optional

from app.chords import symbols
from app.chords.melody import MelodyNote, _measure_layout

_STEP_PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}

MAJOR_KINDS = {
    "major", "dominant", "major-seventh", "major-sixth", "dominant-ninth", "major-ninth", "dominant-11th", "major-11th",
    "dominant-13th", "major-13th",
}
MINOR_KINDS = {"minor", "minor-seventh", "minor-sixth", "minor-ninth", "minor-11th", "minor-13th", "major-minor"}
DIM_KINDS = {"diminished", "diminished-seventh", "half-diminished"}
AUG_KINDS = {"augmented", "augmented-seventh"}
SUS_KINDS = {"suspended-second", "suspended-fourth"}


def quality(kind: str) -> str:
    """Tính chất hợp âm dùng cho ``majMinAccuracy``: maj, min, dim, aug, sus hoặc other."""
    for name, kinds in (("maj", MAJOR_KINDS), ("min", MINOR_KINDS), ("dim", DIM_KINDS), ("aug", AUG_KINDS),
                        ("sus", SUS_KINDS)):
        if kind in kinds:
            return name
    return "other"


@dataclass(frozen=True)
class ChordLabel:
    root: int
    kind: str
    pcs: frozenset[int]
    bass: Optional[int] = None

    @property
    def quality(self) -> str:
        return quality(self.kind)


def _pc(step: str, alter: int) -> int:
    return (_STEP_PC[step] + alter) % 12


def label(root: int, kind: str, mods: tuple = (), bass: Optional[int] = None) -> ChordLabel:
    intervals = symbols.pitch_classes(kind, list(mods)) if kind in symbols.KIND_INTERVALS else {0}
    return ChordLabel(root, kind, frozenset((root + i) % 12 for i in intervals), bass)


def harmony_label(harmony: ET.Element) -> Optional[ChordLabel]:
    """Đọc một ``<harmony>``; None nếu không có nốt gốc (N.C.) hoặc kind là ``none``."""
    step = (harmony.findtext("root/root-step") or "").strip()
    kind = (harmony.findtext("kind") or "major").strip() or "major"
    if step not in _STEP_PC or kind == "none":
        return None
    root = _pc(step, int(float(harmony.findtext("root/root-alter") or 0)))
    bass_step = (harmony.findtext("bass/bass-step") or "").strip()
    bass = _pc(bass_step, int(float(harmony.findtext("bass/bass-alter") or 0))) if bass_step in _STEP_PC else None
    return label(root, kind, symbols.degrees_of(harmony), bass)


_SYMBOL = re.compile(r"^([A-G])([#b]?)(.*?)(?:/([A-G])([#b]?))?$")
# Hậu tố chữ hợp âm → (kind, các phần sửa). Thứ tự quan trọng: hậu tố dài trước.
_SUFFIXES: list[tuple[str, str, tuple]] = [
    ("m7(b5)", "half-diminished", ()),
    ("m7b5", "half-diminished", ()),
    ("m(b5)", "diminished", ()),
    ("mb5", "diminished", ()),
    ("maj7", "major-seventh", ()),
    ("M7", "major-seventh", ()),
    ("m7", "minor-seventh", ()),
    ("m6", "minor-sixth", ()),
    ("m9", "minor-ninth", ()),
    ("dim7", "diminished-seventh", ()),
    ("dim", "diminished", ()),
    ("aug", "augmented", ()),
    ("+", "augmented", ()),
    ("7sus4", "suspended-fourth", (("add", 7, -1),)),
    ("sus4", "suspended-fourth", ()),
    ("sus2", "suspended-second", ()),
    ("sus", "suspended-fourth", ()),
    ("13", "dominant-13th", ()),
    ("11", "dominant-11th", ()),
    ("9", "dominant-ninth", ()),
    ("7", "dominant", ()),
    ("6", "major-sixth", ()),
    ("m", "minor", ()),
    ("", "major", ()),
]


def parse_symbol(text: str) -> ChordLabel:
    """Chữ hợp âm kiểu bản in: ``C``, ``Am``, ``G/B``, ``C7``, ``Csus4``, ``Em(b5)``, ``Bbmaj7``, ``F#m7b5``..."""
    match = _SYMBOL.match(text.strip().replace("♭", "b").replace("♯", "#").replace(" ", ""))
    if not match:
        raise ValueError(f"Không đọc được hợp âm {text!r}")
    step, acc, suffix, bass_step, bass_acc = match.groups()
    alter = {"": 0, "#": 1, "b": -1}
    for name, kind, mods in _SUFFIXES:
        if suffix == name:
            bass = _pc(bass_step, alter[bass_acc or ""]) if bass_step else None
            return label(_pc(step, alter[acc]), kind, mods, bass)
    raise ValueError(f"Không đọc được hợp âm {text!r}")


def harmony_element(text: str, staves: int = 1, staff: int = 1) -> ET.Element:
    """Thẻ ``<harmony>`` cho chữ hợp âm kiểu bản in (giữ đúng cách đánh vần nốt gốc và bass như chữ đã ghi)."""
    clean = text.strip().replace("♭", "b").replace("♯", "#").replace(" ", "")
    chord = parse_symbol(clean)
    step, acc, _, bass_step, bass_acc = _SYMBOL.match(clean).groups()
    alter = {"": 0, "#": 1, "b": -1}
    harmony = ET.Element("harmony")
    root = ET.SubElement(harmony, "root")
    ET.SubElement(root, "root-step").text = step
    if alter[acc]:
        ET.SubElement(root, "root-alter").text = str(alter[acc])
    ET.SubElement(harmony, "kind").text = chord.kind
    if bass_step:
        bass = ET.SubElement(harmony, "bass")
        ET.SubElement(bass, "bass-step").text = bass_step
        if alter[bass_acc or ""]:
            ET.SubElement(bass, "bass-alter").text = str(alter[bass_acc or ""])
    mods = next(m for name, kind, m in _SUFFIXES if kind == chord.kind and _matches(clean, name))
    symbols.append_degrees(harmony, list(mods))
    if staves > 1:
        ET.SubElement(harmony, "staff").text = str(staff)
    return harmony


def _matches(text: str, suffix: str) -> bool:
    match = _SYMBOL.match(text)
    return bool(match) and match.group(3) == suffix


@dataclass
class ChordTrack:
    """Dãy hợp âm theo thời gian (phách đen tính từ đầu bài); hợp âm vang tới khi có hợp âm sau."""

    events: list[tuple[Fraction, Optional[ChordLabel]]] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.events.sort(key=lambda e: e[0])

    def at(self, position: Fraction) -> Optional[ChordLabel]:
        index = bisect_right([p for p, _ in self.events], position) - 1
        return self.events[index][1] if index >= 0 else None

    def changes(self) -> int:
        """Số lần đổi hợp âm (hai hợp âm giống nhau liền nhau tính một)."""
        count, last = 0, object()
        for _, chord in self.events:
            if chord != last:
                count += 1
                last = chord
        return count


def read_track(part: ET.Element) -> ChordTrack:
    """Mọi ``<harmony>`` của một part thành :class:`ChordTrack`."""
    events = []
    for info in _measure_layout(part):
        for offset, harmony in info.harmonies:
            events.append((info.start + offset, harmony_label(harmony)))
    return ChordTrack(events)


def _ratio(a: Fraction, b: Fraction) -> Optional[float]:
    return round(float(a / b), 4) if b else None


def evaluate(
    melody: list[MelodyNote],
    reference: ChordTrack,
    predicted: ChordTrack,
    measures: int,
    beat: Fraction = Fraction(1),
) -> dict:
    """So ``predicted`` với ``reference`` trên các nốt giai điệu ``melody``. ``beat``: độ dài phách (đầu phách = nốt mạnh)."""
    weight = Fraction(0)
    scored = Fraction(0)
    root = majmin = exact = Fraction(0)
    tones_hyp = tones_ref = Fraction(0)
    strong_total = strong_hyp = Fraction(0)
    for note in melody:
        pc = note.midi % 12
        ref, hyp = reference.at(note.start), predicted.at(note.start)
        weight += note.length
        tones_hyp += note.length if hyp is not None and pc in hyp.pcs else 0
        tones_ref += note.length if ref is not None and pc in ref.pcs else 0
        if note.start % beat == 0:
            strong_total += note.length
            strong_hyp += note.length if hyp is not None and pc in hyp.pcs else 0
        if ref is None:
            continue
        scored += note.length
        if hyp is not None and hyp.root == ref.root:
            root += note.length
            majmin += note.length if hyp.quality == ref.quality else 0
            exact += note.length if hyp.pcs == ref.pcs else 0
    return {
        "rootAccuracy": _ratio(root, scored),
        "majMinAccuracy": _ratio(majmin, scored),
        "exactAccuracy": _ratio(exact, scored),
        "chordToneRate": _ratio(tones_hyp, weight),
        "strongChordToneRate": _ratio(strong_hyp, strong_total),
        "referenceChordToneRate": _ratio(tones_ref, weight),
        "changesPerMeasure": round(predicted.changes() / measures, 3) if measures else None,
        "referenceChangesPerMeasure": round(reference.changes() / measures, 3) if measures else None,
    }
