"""Đọc thẳng cả bản nhạc từ PDF vector: cao độ, trường độ, liên ba, bè, gạch nối vắt khuông, dấu nối, dấu lặp.

PDF xuất từ phần mềm chép nhạc chứa đủ mọi thứ cần thiết: đầu nốt, dấu lặng, chấm dôi, dấu hóa, khóa, số chỉ nhịp là ký
tự font nhạc (:class:`app.omr.vector_pdf.Glyph`); đuôi nốt, gạch nối, dòng kẻ, vạch nhịp, dấu nối là nét vẽ
(:class:`app.omr.vector_pdf.Shape`). Mô-đun này dựng lại bản nhạc từ đó, không cần model.

**Chỉ nhận khi tự kiểm được**: mỗi ô của mỗi khuông phải đủ phách, mọi đầu nốt phải thuộc một nốt, thời điểm các nốt phải
tăng theo vị trí ngang và trùng nhau giữa các khuông. Một ô không đạt (ký hiệu chưa hỗ trợ, font lạ, đọc sai) thì bỏ cả
bản (:class:`Unsupported`) và pipeline đi đường cũ. Thà không dùng còn hơn dùng sai.

Tọa độ theo điểm PDF (gốc trên-trái). ``il`` = khoảng cách hai dòng kẻ.
"""

from __future__ import annotations

import itertools
import re
import statistics
from dataclasses import dataclass, field
from fractions import Fraction
from typing import Optional

from app.omr import glyphs
from app.omr.vector_pdf import Glyph, PageText, Shape

LETTERS = "cdefgab"


class Unsupported(Exception):
    """Bản này không đọc thẳng được một cách chắc chắn (lý do trong thông điệp)."""


# ====================================================================== mô hình bản nhạc


@dataclass(eq=False)
class Note:
    degree: int
    """Bậc diatonic tuyệt đối (C0 = 0)."""
    alter: int = 0
    natural: bool = False
    """In dấu bình."""
    tie_start: bool = False
    tie_stop: bool = False
    x: float = 0.0
    y: float = 0.0
    accidental: Optional[int] = None
    """Dấu hóa in cạnh nốt (-2..2), None nếu không in."""


@dataclass(eq=False)
class Event:
    """Một nốt/hợp âm/dấu lặng."""

    staff: int
    x: float
    base: Fraction
    """Trường độ viết theo đầu nốt, đuôi, gạch nối (nốt tròn = 1), chưa tính chấm và liên ba."""
    notes: list[Note] = field(default_factory=list)
    dots: int = 0
    tuplet: Fraction = Fraction(1)
    grace: bool = False
    stem_up: Optional[bool] = None
    beams: list[int] = field(default_factory=list)
    """Chỉ số các gạch nối chạm đuôi nốt."""
    slur_start: int = 0
    slur_stop: int = 0
    staccato: bool = False
    accent: bool = False
    arpeggio: bool = False
    full_measure: bool = False
    onset: Fraction = Fraction(0)
    padded: bool = False
    """Dấu lặng ẩn do bộ đọc bù cho khuông thiếu phách (bản gốc không vẽ)."""

    @property
    def rest(self) -> bool:
        return not self.notes

    @property
    def duration(self) -> Fraction:
        if self.grace:
            return Fraction(0)
        return self.base * (2 - Fraction(1, 2**self.dots)) * self.tuplet


@dataclass(eq=False)
class Measure:
    page: int
    system: int
    x0: float
    x1: float
    top: float
    bottom: float
    staves: list[list[list[Event]]] = field(default_factory=list)
    """``[khuông (trên xuống)][bè][nốt theo thời gian]``."""
    time: tuple[int, int] = (4, 4)
    time_change: bool = False
    keys: list[dict[str, int]] = field(default_factory=list)
    key_change: bool = False
    clefs: list[tuple[str, int]] = field(default_factory=list)
    """Khóa ở đầu ô của từng khuông: ``(chữ khóa, dòng)``."""
    clef_changes: list[tuple[int, Fraction, str, int]] = field(default_factory=list)
    """``(khuông, thời điểm, chữ, dòng)``."""
    repeat_start: bool = False
    repeat_end: bool = False
    double: bool = False
    final: bool = False
    ending: Optional[str] = None
    ending_stop: bool = False
    padded: bool = False
    """Có khuông được bù dấu lặng ẩn cho đủ phách."""
    marks: list[tuple[str, str]] = field(default_factory=list)
    """``("segno", "")``, ``("coda", "")``, ``("words", "To Coda")``."""


@dataclass
class Score:
    measures: list[Measure]
    staff_count: int


# ====================================================================== hình học trang


@dataclass
class _Staff:
    top: float
    bottom: float
    left: float
    right: float

    @property
    def il(self) -> float:
        return (self.bottom - self.top) / 4.0

    def step(self, y: float) -> int:
        """Vị trí theo nửa khoảng dòng kẻ, 0 = dòng dưới cùng."""
        return int(round((self.bottom - y) / (self.il / 2.0)))

    def distance(self, y: float) -> float:
        return max(0.0, self.top - y, y - self.bottom)


@dataclass(frozen=True)
class _Segment:
    x0: float
    y0: float
    x1: float
    y1: float
    width: float


@dataclass(frozen=True)
class _Beam:
    x0: float
    x1: float
    y0: float
    y1: float
    """Đường giữa gạch nối ở hai đầu."""

    def y_at(self, x: float) -> float:
        if self.x1 <= self.x0:
            return self.y0
        return self.y0 + (self.y1 - self.y0) * (min(max(x, self.x0), self.x1) - self.x0) / (self.x1 - self.x0)


def _segments(shapes: list[Shape], il: float) -> tuple[list[_Segment], list[_Segment], list[_Beam]]:
    """``(đoạn ngang, đoạn dọc, gạch nối)``. Hình chữ nhật mỏng tô đặc (Finale, Sibelius) coi như đoạn thẳng."""
    horizontal: list[_Segment] = []
    vertical: list[_Segment] = []
    beams: list[_Beam] = []

    def add(ax: float, ay: float, bx: float, by: float, width: float) -> None:
        if abs(ay - by) <= 0.05 * il and abs(ax - bx) > 0.2 * il:
            horizontal.append(_Segment(min(ax, bx), ay, max(ax, bx), ay, width))
        elif abs(ax - bx) <= 0.05 * il and abs(ay - by) > 0.5 * il:
            vertical.append(_Segment(ax, min(ay, by), ax, max(ay, by), width))

    for shape in shapes:
        if shape.kind == "line":
            (ax, ay), (bx, by) = shape.points[0], shape.points[-1]
            add(ax, ay, bx, by, shape.width)
        elif shape.kind == "poly":
            xs, ys = [p[0] for p in shape.points], [p[1] for p in shape.points]
            x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
            if y1 - y0 <= 0.25 * il:
                add(x0, (y0 + y1) / 2, x1, (y0 + y1) / 2, y1 - y0)
            elif x1 - x0 <= 0.25 * il:
                add((x0 + x1) / 2, y0, (x0 + x1) / 2, y1, x1 - x0)
            elif x1 - x0 >= 0.7 * il:
                left = [p[1] for p in shape.points if p[0] <= x0 + 0.1 * il]
                right = [p[1] for p in shape.points if p[0] >= x1 - 0.1 * il]
                if not left or not right:
                    continue
                thick_l, thick_r = max(left) - min(left), max(right) - min(right)
                if 0.3 * il <= thick_l <= 0.9 * il and 0.3 * il <= thick_r <= 0.9 * il:
                    beams.append(_Beam(x0, x1, (max(left) + min(left)) / 2, (max(right) + min(right)) / 2))
    return horizontal, vertical, beams


def _find_staves(shapes: list[Shape], width: float) -> list[_Staff]:
    """Khuông = 5 dòng ngang dài, cách đều."""
    lines: list[tuple[float, float, float]] = []  # (y, x0, x1)
    for shape in shapes:
        if shape.kind == "line":
            (ax, ay), (bx, by) = shape.points[0], shape.points[-1]
        elif shape.kind == "poly":
            xs, ys = [p[0] for p in shape.points], [p[1] for p in shape.points]
            if max(ys) - min(ys) > 1.5:
                continue
            ax, bx, ay = min(xs), max(xs), (min(ys) + max(ys)) / 2
            by = ay
        else:
            continue
        if abs(ay - by) < 0.3 and abs(bx - ax) >= 0.12 * width:
            lines.append((ay, min(ax, bx), max(ax, bx)))
    lines.sort()
    merged: list[list[float]] = []  # [y, x0, x1], gộp các đoạn cùng một dòng (vẽ rời từng ô)
    for y, x0, x1 in lines:
        for item in reversed(merged):
            if abs(item[0] - y) <= 0.4 and x0 <= item[2] + 2 and x1 >= item[1] - 2:
                item[1], item[2] = min(item[1], x0), max(item[2], x1)
                break
        else:
            merged.append([y, x0, x1])
    staves: list[_Staff] = []
    used: set[int] = set()
    for i, (y, x0, x1) in enumerate(merged):
        if i in used:
            continue
        for j in range(i + 1, len(merged)):
            gap = merged[j][0] - y
            if gap > 0.03 * width:
                break
            if j in used or gap < 2.0 or abs(merged[j][1] - x0) > 3:
                continue
            picked = [i, j]
            for k in range(j + 1, len(merged)):
                expected = y + gap * len(picked)
                if k not in used and abs(merged[k][0] - expected) <= 0.12 * gap and abs(merged[k][1] - x0) <= 3:
                    picked.append(k)
                    if len(picked) == 5:
                        break
            if len(picked) == 5:
                used.update(picked)
                staves.append(_Staff(y, merged[picked[-1]][0], x0, x1))
                break
    return sorted(staves, key=lambda s: s.top)


def _group_systems(staves: list[_Staff], vertical: list[_Segment]) -> list[list[_Staff]]:
    """Hai khuông liền nhau thuộc một hệ khi có nét dọc (vạch nối đầu hệ, vạch nhịp) đi qua khoảng giữa chúng."""
    systems: list[list[_Staff]] = []
    for staff in staves:
        if systems:
            previous = systems[-1][-1]
            il = staff.il
            if any(s.y0 <= previous.bottom + il and s.y1 >= staff.top - il and s.x0 >= staff.left - 2 for s in vertical):
                systems[-1].append(staff)
                continue
        systems.append([staff])
    return systems


# ====================================================================== ký hiệu

_FLAGS_SMUFL = {0xE240: 1, 0xE241: 1, 0xE242: 2, 0xE243: 2, 0xE244: 3, 0xE245: 3, 0xE246: 4, 0xE247: 4}
_FLAGS_SONATA = {0x6A: 1, 0x4A: 1}
_RESTS_SMUFL = {0xE4E3: Fraction(1), 0xE4E4: Fraction(1, 2), 0xE4E5: Fraction(1, 4), 0xE4E6: Fraction(1, 8),
                0xE4E7: Fraction(1, 16), 0xE4E8: Fraction(1, 32), 0xE4E9: Fraction(1, 64)}
_RESTS_SONATA = {0xB7: Fraction(1), 0xEE: Fraction(1, 2), 0xCE: Fraction(1, 4), 0xE4: Fraction(1, 8),
                 0xC5: Fraction(1, 16)}
_HEAD_BASE = {"black": Fraction(1, 4), "half": Fraction(1, 2), "whole": Fraction(1)}
_CLEF_DEGREE = {"G": 7 * 4 + 4, "F": 7 * 3 + 3, "C": 7 * 4}
_ACCIDENTALS = {0xE260: -1, 0xE261: 0, 0xE262: 1, 0xE263: 2, 0xE264: -2, 0x62: -1, 0x6E: 0, 0x23: 1}
_TUPLETS = {2: Fraction(3, 2), 3: Fraction(2, 3), 4: Fraction(3, 4), 5: Fraction(4, 5), 6: Fraction(4, 6),
            7: Fraction(4, 7)}
_REJECT_RANGES = (
    (0xE0A1, 0xE0A1), (0xE0A5, 0xE0D8), (0xE0DA, 0xE0DA), (0xE0DC, 0xE0FF),  # đầu nốt lạ (gõ, gạch chéo...)
    (0xE220, 0xE23F),  # vê (tremolo)
    (0xE4EB, 0xE4F5),  # lặng nhiều ô
    (0xE500, 0xE53F),  # quãng tám (8va), lặp ô
)


@dataclass
class _Symbol:
    kind: str
    value: object
    x: float
    x0: float
    x1: float
    y: float
    size: float


def _symbols(page: PageText) -> list[_Symbol]:
    """Ký hiệu nhạc của trang, đã phân loại cho bộ đọc này."""
    out: list[_Symbol] = []
    by_font: dict[str, list[Glyph]] = {}
    for glyph in page.glyphs:
        by_font.setdefault(glyph.font, []).append(glyph)
    for font, items in by_font.items():
        if font in getattr(page, "shape_codes", {}):
            continue  # font nhận theo hình dạng chưa chuẩn hóa (:mod:`app.omr.shape_page`): không đọc thẳng được
        chars = [g.char for g in items]
        smufl = sum(1 for c in chars if 0xE000 <= ord(c[0]) <= 0xEFFF) >= 0.5 * len(chars)
        codes = [ord(c[0]) for c in chars] if smufl else glyphs._sonata_codes(chars)
        text_font = "text" in items[0].font.lower()
        for glyph, code in zip(items, codes):
            if code is None:
                continue
            kind, value = _smufl_symbol(code) if smufl else _sonata_symbol(code)
            if not smufl and ord(glyph.char[0]) == 0xF0AA and "special" in glyph.font.lower():
                kind, value = "dot", None  # chấm dôi của Sibelius (OpusSpecial)
            elif text_font and not smufl:  # font chữ nhạc (OpusText...): chỉ số của nó là số liên ba
                kind = "tuplet" if kind == "digit" else None
            if kind is None:
                continue
            out.append(_Symbol(kind, value, (glyph.x0 + glyph.x1) / 2, glyph.x0, glyph.x1, glyph.y, glyph.size))
    return out


def _smufl_symbol(code: int) -> tuple[Optional[str], object]:
    if any(low <= code <= high for low, high in _REJECT_RANGES):
        return "reject", code
    found = glyphs._SMUFL.get(code)
    if found is not None and found[0] == glyphs.HEAD:
        return "head", found[1]
    if code in _ACCIDENTALS:
        return "accidental", _ACCIDENTALS[code]
    if found is not None and found[0] == glyphs.CLEF:
        if code in (0xE052, 0xE064):
            return "reject", code
        return "clef", found[1]
    if code in _RESTS_SMUFL:
        return "rest", _RESTS_SMUFL[code]
    if code in _FLAGS_SMUFL:
        return "flag", _FLAGS_SMUFL[code]
    if code == 0xE1E7:
        return "dot", None
    if 0xE080 <= code <= 0xE089:
        return "digit", code - 0xE080
    if code in (0xE08A, 0xE08B):
        return "common", (4, 4) if code == 0xE08A else (2, 2)
    if 0xE880 <= code <= 0xE889:
        return "tuplet", code - 0xE880
    if code == 0xE044:
        return "repeat_dot", None
    if code == 0xE047:
        return "segno", None
    if code == 0xE048:
        return "coda", None
    if code in (0xE4A2, 0xE4A3):
        return "staccato", None
    if code in (0xE4A0, 0xE4A1):
        return "accent", None
    if code in (0xE634, 0xE635) or 0xEAA9 <= code <= 0xEAAD:
        return "arpeggio", None
    return None, None


def _sonata_symbol(code: int) -> tuple[Optional[str], object]:
    found = glyphs._SONATA.get(code)
    if found is not None and found[0] == glyphs.HEAD:
        return "head", found[1]
    if code in _ACCIDENTALS:
        return "accidental", _ACCIDENTALS[code]
    if found is not None and found[0] == glyphs.CLEF:
        return "clef", found[1]
    if code in _RESTS_SONATA:
        return "rest", _RESTS_SONATA[code]
    if code in _FLAGS_SONATA:
        return "flag", _FLAGS_SONATA[code]
    if code == 0x2E:
        return "dot", None
    if 0x30 <= code <= 0x39:
        return "digit", code - 0x30
    if code in (0x63, 0x43):
        return "common", (4, 4) if code == 0x63 else (2, 2)
    return None, None


# ====================================================================== đọc một hệ


@dataclass
class _State:
    """Những gì mang từ hệ này sang hệ sau."""

    time: Optional[tuple[int, int]] = None
    clefs: list[tuple[str, int]] = field(default_factory=list)
    keys: list[dict[str, int]] = field(default_factory=list)
    open_ties: list[tuple[int, int]] = field(default_factory=list)
    """``(khuông, bậc)`` của dấu nối còn dở ở cuối hệ trước."""
    open_tie_alters: dict[tuple[int, int], int] = field(default_factory=dict)


@dataclass
class _Group:
    """Nốt chung đuôi, trước khi xếp bè."""

    event: Event
    y: float
    cross: Optional[int] = None
    """Khuông kia nếu gạch nối vắt hai khuông."""


def _max_staves(pages: list[tuple[int, PageText]]) -> int:
    """Số khuông nhiều nhất của một hệ trong cả bản."""
    best = 0
    for _number, page in pages:
        staves = _find_staves(page.shapes, page.width)
        if not staves:
            continue
        il = statistics.median(s.il for s in staves)
        _h, vertical, _b = _segments(page.shapes, il)
        best = max([best] + [len(system) for system in _group_systems(staves, vertical)])
    return best


def _pad_staves(measure: Measure, staff_count: int, reference: Optional[Measure] = None) -> None:
    """Hệ ít khuông hơn cả bản (một dòng "Nữ"/"Nam" giữa các hệ hợp xướng): độn khuông dấu lặng cả ô cho mọi ô cùng số khuông,
    cùng quy tắc :func:`app.omr.routing.pad_to_page` của đường model: hệ toàn khóa Fa (bè trầm) thêm khuông ở TRÊN, còn lại thêm
    ở dưới. Khóa của khuông độn lấy theo ô đủ khuông gần nhất (``reference``) để không sinh đổi khóa giả."""
    real = len(measure.staves)
    if real >= staff_count:
        return
    missing = staff_count - real
    clefs = measure.clefs[:real]  # phần sau là khóa cũ của các khuông không có trong hệ (state của bộ đọc)
    keys = measure.keys[:real]
    above = bool(clefs) and all(letter == "F" for letter, _line in clefs)
    shift = missing if above else 0
    known = reference.clefs if reference is not None else []
    key = dict(keys[0]) if keys else {}
    staves: list[list[list[Event]]] = []
    new_clefs: list[tuple[str, int]] = []
    new_keys: list[dict[str, int]] = []
    for index in range(staff_count):
        source = index - shift
        if 0 <= source < real:
            for voice in measure.staves[source]:
                for event in voice:
                    event.staff = index
            staves.append(measure.staves[source])
            new_clefs.append(clefs[source] if source < len(clefs) else ("G", 2))
            new_keys.append(keys[source] if source < len(keys) else dict(key))
        else:
            staves.append([[Event(index, measure.x0, Fraction(1), full_measure=True)]])
            new_clefs.append(known[index] if index < len(known) else ("F", 4) if index else ("G", 2))
            new_keys.append(dict(key))
    measure.staves, measure.clefs, measure.keys = staves, new_clefs, new_keys
    measure.clef_changes = [(staff + shift, onset, letter, line) for staff, onset, letter, line in measure.clef_changes]


def read_score(pages: list[tuple[int, PageText]]) -> Score:
    """Đọc cả bản nhạc (``[(số trang, lớp chữ PDF)]``). Ném :class:`Unsupported` khi không chắc."""
    state = _State()
    measures: list[Measure] = []
    lenient = any(page.lenient for _number, page in pages)
    staff_count = _max_staves(pages) if lenient else 0
    reference: Optional[Measure] = None
    for page_number, page in pages:
        symbols = _symbols(page)
        staves = _find_staves(page.shapes, page.width)
        if not staves:
            if any(s.kind == "head" for s in symbols):
                raise Unsupported(f"trang {page_number}: không tìm được dòng kẻ từ nét vẽ")
            continue
        il = statistics.median(s.il for s in staves)
        horizontal, vertical, beams = _segments(page.shapes, il)
        systems = _group_systems(staves, vertical)
        for index, system in enumerate(systems):
            if not staff_count:
                staff_count = len(system)
            elif len(system) != staff_count and not (lenient and len(system) < staff_count):
                raise Unsupported(f"trang {page_number}: các hệ khác số khuông")
            upper = (systems[index - 1][-1].bottom + system[0].top) / 2 if index else 0.0
            lower = (system[-1].bottom + systems[index + 1][0].top) / 2 if index + 1 < len(systems) else page.height
            reader = _SystemReader(page_number, index, page, system, (upper, lower), il, symbols, vertical, beams, state)
            read = reader.read()
            for measure in read:
                if lenient:
                    _pad_staves(measure, staff_count, reference)
                    if len(measure.staves) == staff_count and len(system) == staff_count:
                        reference = measure
            measures.extend(read)
    if not measures:
        raise Unsupported("không có ô nhịp nào")
    if state.open_ties:
        raise Unsupported("dấu nối không có nốt kết thúc")
    return Score(measures, staff_count)


class _SystemReader:
    def __init__(self, page_number, index, page, staves, band, il, symbols, vertical, beams, state) -> None:
        self.page_number, self.index, self.page = page_number, index, page
        self.lenient = page.lenient
        self.staves: list[_Staff] = staves
        self.il = il
        self.state: _State = state
        left = staves[0].left
        right = max(s.right for s in staves)
        low, high = band
        self.symbols = [s for s in symbols if low <= s.y < high and left - 2 * il <= s.x <= right + il]
        self.vertical = [v for v in vertical if v.y1 > low and v.y0 < high]
        self.beams = [b for b in beams if low <= b.y0 < high]
        self.band = band
        self.left, self.right = left, right

    def fail(self, reason: str) -> Unsupported:
        return Unsupported(f"trang {self.page_number}, hệ {self.index + 1}: {reason}")

    def staff_of(self, y: float) -> int:
        return min(range(len(self.staves)), key=lambda i: self.staves[i].distance(y))

    # ------------------------------------------------------------ vạch nhịp

    def barlines(self, heads: list[_Symbol]) -> list[tuple[float, float, list[_Segment]]]:
        """``(x trái, x phải, các nét)`` của từng vạch nhịp (nét kép gộp một)."""
        il = self.il
        found: list[_Segment] = []
        for v in self.vertical:
            starts = any(abs(v.y0 - s.top) <= 0.25 * il for s in self.staves)
            ends = any(abs(v.y1 - s.bottom) <= 0.25 * il for s in self.staves)
            if not (starts and ends) or v.x0 <= self.left + 0.5 * il:
                continue
            if any(min(abs(v.x0 - h.x0), abs(v.x0 - h.x1)) <= 0.25 * il and v.y0 - il <= h.y <= v.y1 + il for h in heads):
                continue  # đuôi nốt dài vừa bằng khuông
            found.append(v)
        groups: list[list[_Segment]] = []
        for v in sorted(found, key=lambda s: s.x0):
            if groups and v.x0 - max(s.x0 for s in groups[-1]) <= 1.6 * il:
                groups[-1].append(v)
            else:
                groups.append([v])
        return [(min(s.x0 for s in g), max(s.x0 for s in g), g) for g in groups]

    # ------------------------------------------------------------ đọc hệ

    def read(self) -> list[Measure]:
        il = self.il
        if any(s.kind == "reject" for s in self.symbols):
            raise self.fail("có ký hiệu chưa hỗ trợ (8va, vê, đầu nốt lạ...)")
        heads = [s for s in self.symbols if s.kind == "head"]
        usual = max((h.size for h in heads), default=1.0)
        for head in heads:  # khung ký tự của Sibelius rộng hơn đầu nốt thật: lấy bề rộng chuẩn tính từ mép trái
            width = (1.7 if head.value == "whole" else 1.25) * il * head.size / usual
            head.x1, head.x = head.x0 + width, head.x0 + width / 2
        bars = self.barlines(heads)
        if not bars or bars[-1][1] < self.right - 2 * il:
            raise self.fail("không thấy vạch nhịp cuối hệ")
        edges = [self.left] + [b[1] for b in bars]
        measures: list[Measure] = []
        previous_bar: Optional[tuple[float, float, list[_Segment]]] = None
        for number, bar in enumerate(bars):
            x0, x1 = edges[number], bar[0]
            if not any(x0 < s.x < x1 and s.kind in ("head", "rest") for s in self.symbols):
                previous_bar = bar  # khoảng trống giữa hai vạch (nhắc khóa, nhắc số chỉ nhịp cuối hệ)
                self.preamble(x0, x1)
                continue
            measure = Measure(self.page_number, self.index, x0, x1, self.staves[0].top, self.staves[-1].bottom)
            self.read_measure(measure, x0, x1)
            self.barline_kind(measure, previous_bar, bar)
            measures.append(measure)
            previous_bar = bar
        self.curves(measures)
        self.volta_and_marks(measures)
        return measures

    # ------------------------------------------------------------ khóa, hóa biểu, số chỉ nhịp

    def preamble(self, x0: float, x1: float) -> tuple[float, bool, bool, list[tuple[int, _Symbol]]]:
        """Cập nhật khóa, hóa biểu, số chỉ nhịp đứng trong ``[x0, x1]`` trước nốt đầu. Trả ``(x nội dung, đổi nhịp, đổi
        hóa biểu, khóa đổi giữa ô)``."""
        il, state = self.il, self.state
        inside = [s for s in self.symbols if x0 - 0.5 * il <= s.x < x1]
        first = min((s.x0 for s in inside if s.kind in ("head", "rest")), default=x1)
        while len(state.clefs) < len(self.staves):
            state.clefs.append(("", 0))
            state.keys.append({})
        middle_clefs: list[tuple[int, _Symbol]] = []
        clef_end: dict[int, float] = {}
        for clef in sorted((s for s in inside if s.kind == "clef"), key=lambda s: s.x):
            staff = self.staff_of(clef.y)
            if clef.x0 > first:
                middle_clefs.append((staff, clef))
                continue
            state.clefs[staff] = self.clef_of(staff, clef)
            clef_end[staff] = clef.x1
        changed_key = False
        heads = [s for s in inside if s.kind == "head"]
        for staff in range(len(self.staves)):
            accidentals = sorted(
                (s for s in inside if s.kind == "accidental" and s.x0 < first and self.staff_of(s.y) == staff),
                key=lambda s: s.x0,
            )
            # Hóa biểu: chuỗi dấu liền nhau bắt đầu sát khóa/vạch nhịp, không dấu nào sát một đầu nốt cùng độ cao.
            # Đo từ mép trái dấu (khung ký tự của Sibelius rộng hơn hình thật)
            signature = []
            reach = clef_end.get(staff, x0) + 1.6 * il
            for a in accidentals:
                if a.x0 > reach or any(abs(h.y - a.y) <= 0.3 * il and 0 <= h.x0 - a.x0 <= 2.2 * il for h in heads):
                    break
                signature.append(a)
                reach = a.x0 + 2.0 * il
            if not signature:
                if staff in clef_end and x0 <= self.left + 0.1:
                    state.keys[staff] = {}
                continue
            key: dict[str, int] = {}
            for sign in signature:
                degree = self.degree(staff, sign.y, state.clefs[staff])
                if int(sign.value) != 0:  # dấu bình chỉ để hủy hóa biểu cũ
                    key[LETTERS[degree % 7]] = int(sign.value)
            if key != state.keys[staff]:
                changed_key = True
                state.keys[staff] = key
        changed_time = False
        common = [s for s in inside if s.kind == "common" and s.x0 < first]
        digits = [s for s in inside if s.kind == "digit" and s.x0 < first]
        time: Optional[tuple[int, int]] = None
        if common:
            time = common[0].value  # type: ignore[assignment]
        elif digits:
            staff = self.staff_of(digits[0].y)
            middle = (self.staves[staff].top + self.staves[staff].bottom) / 2
            own = sorted((d for d in digits if self.staff_of(d.y) == staff), key=lambda d: d.x0)
            top = "".join(str(d.value) for d in own if d.y <= middle + 0.3 * il)
            bottom = "".join(str(d.value) for d in own if d.y > middle + 0.3 * il)
            if not top or not bottom:
                raise self.fail("số chỉ nhịp không đọc được")
            time = (int(top), int(bottom))
        if time is not None and time != state.time:
            state.time, changed_time = time, True
        return first, changed_time, changed_key, middle_clefs

    def clef_of(self, staff: int, clef: _Symbol) -> tuple[str, int]:
        return str(clef.value), self.staves[staff].step(clef.y) // 2 + 1

    def degree(self, staff: int, y: float, clef: tuple[str, int]) -> int:
        letter, line = clef
        if letter not in _CLEF_DEGREE:
            raise self.fail("khuông không có khóa")
        return _CLEF_DEGREE[letter] + self.staves[staff].step(y) - 2 * (line - 1)

    # ------------------------------------------------------------ một ô

    def read_measure(self, measure: Measure, x0: float, x1: float) -> None:
        il, state = self.il, self.state
        _first, measure.time_change, measure.key_change, middle_clefs = self.preamble(x0, x1)
        if state.time is None:
            raise self.fail("không có số chỉ nhịp")
        measure.time = state.time
        measure.keys = [dict(k) for k in state.keys]
        measure.clefs = list(state.clefs)
        inside = [s for s in self.symbols if x0 < s.x < x1]
        groups = self.group_notes(inside)
        self.pitches(groups, inside, middle_clefs)
        self.decorate(groups, inside)
        self.arrange(measure, groups, inside)
        for staff, clef in middle_clefs:
            later = [e.onset for voice in measure.staves[staff] for e in voice if e.x > clef.x]
            letter, line = self.clef_of(staff, clef)
            total = Fraction(*measure.time)
            measure.clef_changes.append((staff, min(later, default=total), letter, line))
            state.clefs[staff] = (letter, line)

    def group_notes(self, inside: list[_Symbol]) -> list[_Group]:
        """Đầu nốt chung đuôi thành một nốt/hợp âm; thêm dấu lặng."""
        il = self.il
        heads = sorted((s for s in inside if s.kind == "head"), key=lambda s: (s.x, s.y))
        if not heads:
            sizes = [s.size for s in self.symbols if s.kind == "head"]
        else:
            sizes = [s.size for s in heads]
        usual = max(sizes, default=0.0)
        stems: list[tuple[_Segment, list[_Symbol]]] = []
        for v in self.vertical:
            own = [
                h for h in heads
                if min(abs(v.x0 - h.x0), abs(v.x0 - h.x1)) <= 0.25 * il
                and v.y0 - 0.45 * il <= h.y <= v.y1 + 0.45 * il
            ]
            if own and v.y1 - v.y0 >= 1.5 * il:
                stems.append((v, own))
        groups: list[_Group] = []
        taken: set[int] = set()
        for stem, own in stems:
            mean = sum(h.y for h in own) / len(own)
            up = (mean - stem.y0) > (stem.y1 - mean)
            grace = own[0].size < 0.85 * usual
            bases = {_HEAD_BASE[str(h.value)] for h in own}
            if len(bases) != 1:
                raise self.fail("đầu nốt khác loại chung một đuôi")
            base = bases.pop()
            staff = self.staff_of(max(own, key=lambda h: h.y).y if up else min(own, key=lambda h: h.y).y)
            event = Event(staff, min(h.x for h in own), base, stem_up=up, grace=grace)
            event.notes = [Note(0, x=h.x, y=h.y) for h in sorted(own, key=lambda h: -h.y)]
            tip = stem.y0 if up else stem.y1
            for k, beam in enumerate(self.beams):
                if beam.x0 - 0.2 * il <= stem.x0 <= beam.x1 + 0.2 * il:
                    y = beam.y_at(stem.x0)
                    if stem.y0 - 0.7 * il <= y <= stem.y1 + 0.7 * il and abs(y - tip) <= 2.5 * il:
                        event.beams.append(k)
            flags = [
                s for s in inside
                if s.kind == "flag" and abs(s.x0 - stem.x0) <= 0.5 * il and abs(s.y - tip) <= 1.5 * il
            ]
            if base == Fraction(1, 4):
                level = len(event.beams) or max((int(f.value) for f in flags), default=0)
                event.base = base / (2**level)
            elif event.beams or flags:
                raise self.fail("nốt trắng có gạch nối")
            groups.append(_Group(event, mean))
            taken.update(id(h) for h in own)
        loose = [h for h in heads if id(h) not in taken]
        while loose:
            head = loose.pop(0)
            if str(head.value) != "whole":
                raise self.fail("đầu nốt không có đuôi")
            staff = self.staff_of(head.y)
            chord = [head] + [h for h in loose if abs(h.x - head.x) <= 1.6 * il and self.staff_of(h.y) == staff]
            loose = [h for h in loose if h not in chord]
            event = Event(staff, min(h.x for h in chord), Fraction(1), grace=head.size < 0.85 * usual)
            event.notes = [Note(0, x=h.x, y=h.y) for h in sorted(chord, key=lambda h: -h.y)]
            groups.append(_Group(event, sum(h.y for h in chord) / len(chord)))
        for rest in (s for s in inside if s.kind == "rest"):
            event = Event(self.staff_of(rest.y), rest.x, Fraction(rest.value))  # type: ignore[arg-type]
            groups.append(_Group(event, rest.y))
        # gạch nối vắt hai khuông: cả nhóm thuộc cùng một bè
        linked: dict[int, set[int]] = {}
        for group in groups:
            for k in group.event.beams:
                linked.setdefault(k, set()).add(group.event.staff)
        for group in groups:
            others = {s for k in group.event.beams for s in linked[k]}
            if len(others) > 1:
                other = others - {group.event.staff}
                group.cross = min(other) if other else min(others)
        return groups

    def pitches(self, groups: list[_Group], inside: list[_Symbol], middle_clefs: list) -> None:
        il, state = self.il, self.state
        accidentals = [s for s in inside if s.kind == "accidental"]
        notes = [(group.event, note) for group in groups for note in group.event.notes]
        used: set[int] = set()
        for _event, note in sorted(notes, key=lambda item: item[1].x):
            options = [
                (note.x - a.x, i) for i, a in enumerate(accidentals)
                if i not in used and abs(a.y - note.y) <= 0.3 * il and 0.4 * il <= note.x - a.x <= 4.0 * il
            ]
            if options:
                index = min(options)[1]
                used.add(index)
                note.accidental = int(accidentals[index].value)
        carried: dict[tuple[int, int], int] = {}
        for event, note in sorted(notes, key=lambda item: item[1].x):
            staff = self.staff_of(note.y)
            clef = state.clefs[staff]
            for other, symbol in middle_clefs:
                if other == staff and symbol.x < note.x:
                    clef = self.clef_of(staff, symbol)
            note.degree = self.degree(staff, note.y, clef)
            key = (staff, note.degree)
            if note.accidental is not None:
                carried[key] = note.accidental
                note.natural = note.accidental == 0
            note.alter = carried.get(key, state.keys[staff].get(LETTERS[note.degree % 7], 0))

    def decorate(self, groups: list[_Group], inside: list[_Symbol]) -> None:
        """Chấm dôi, staccato, nhấn, rải."""
        il = self.il
        dots = sorted((s for s in inside if s.kind == "dot"), key=lambda s: s.x)
        placed: dict[int, list[float]] = {}
        for dot in dots:
            over = [  # chấm nằm thẳng trên/dưới đầu nốt: staccato (font Sonata dùng chung mã với chấm dôi)
                g for g in groups
                if any(abs(dot.x - n.x) <= 0.45 * il and 0.5 * il <= abs(dot.y - n.y) <= 3.5 * il for n in g.event.notes)
            ]
            if over:
                for group in over:
                    group.event.staccato = True
                continue
            best: Optional[tuple[float, _Group]] = None
            for group in groups:
                ys = [n.y for n in group.event.notes] or [group.y]
                right = max([n.x for n in group.event.notes] or [group.event.x])
                gap = dot.x - right
                reach = 2.0 if group.event.rest else 0.75
                if 0.4 * il <= gap <= 4.0 * il and min(abs(dot.y - y) for y in ys) <= reach * il:
                    if best is None or gap < best[0]:
                        best = (gap, group)
            if best is None:
                raise self.fail("chấm không biết thuộc nốt nào")
            columns = placed.setdefault(id(best[1]), [])
            if not any(abs(dot.x - x) <= 0.3 * il for x in columns):  # hợp âm: mỗi đầu một chấm cùng cột
                columns.append(dot.x)
                best[1].event.dots += 1
                for other in groups if self.lenient else []:  # hai bè chồng khít dùng chung một chấm (Encore)
                    twin, main = other.event, best[1].event
                    if (
                        other is not best[1] and twin.staff == main.staff and twin.base == main.base
                        and twin.rest == main.rest and abs(twin.x - main.x) <= 0.3 * il
                        and sorted(round(n.y) for n in twin.notes) == sorted(round(n.y) for n in main.notes)
                    ):
                        twin.dots += 1
        for symbol in inside:
            if symbol.kind not in ("staccato", "accent"):
                continue
            near = [g for g in groups if g.event.notes and abs(g.event.x - symbol.x) <= 1.0 * il]
            if near:
                group = min(near, key=lambda g: min(abs(n.y - symbol.y) for n in g.event.notes))
                setattr(group.event, symbol.kind, True)
        for wave in (s for s in inside if s.kind == "arpeggio"):
            for group in groups:
                if group.event.notes and abs(group.event.x - wave.x) <= 3.0 * il:  # chữ xoay dọc: khung rộng, lấy tâm
                    ys = [n.y for n in group.event.notes]
                    if min(ys) - 2 * il <= wave.y <= max(ys) + 2 * il:
                        group.event.arpeggio = True

    # ------------------------------------------------------------ xếp bè, liên ba, kiểm phách

    def tuplet_choices(self, groups: list[_Group], inside: list[_Symbol], x0: float, x1: float) -> list[list]:
        """Với mỗi con số có thể là số liên ba: các nhóm nốt nó có thể chỉ tới (``[[(hệ số, [nốt])]]``)."""
        il = self.il
        marks: list[tuple[float, float, int]] = [(s.x, s.y, int(s.value)) for s in inside if s.kind == "tuplet"]
        low, high = self.band
        for span in self.page.spans:
            text = span.text.strip()
            cx, cy = (span.x0 + span.x1) / 2, (span.y0 + span.y1) / 2
            if text in ("2", "3", "4", "5", "6", "7") and x0 < cx < x1 and low <= cy < high and span.size <= 4 * il:
                # số của font chữ nhạc đã nằm trong ``marks``: không đếm hai lần
                if not any(abs(cx - mx) <= il and abs(cy - my) <= 2 * il for mx, my, _n in marks):
                    marks.append((cx, cy, int(text)))
        choices: list[list] = []
        for mx, my, count in marks:
            if count not in _TUPLETS:
                continue
            options: dict[tuple[int, ...], tuple[float, list[Event]]] = {}
            for staff in range(len(self.staves)):
                line = sorted((g.event for g in groups if g.event.staff == staff and not g.event.grace), key=lambda e: e.x)
                # khuông hai bè: xét thêm từng bè (theo hướng đuôi, dấu lặng thuộc bè nào cũng được)
                voices = [line] + [[e for e in line if e.stem_up is up or e.rest] for up in (True, False)]
                voices += [[e for e in voice if e.base < Fraction(1, 2)] for voice in voices]  # bỏ nốt giữ của bè kia
                for voice in voices:
                    for first in range(len(voice)):
                        for last in range(first + 2, len(voice) + 1):
                            window = voice[first:last]
                            total = sum((e.base * (2 - Fraction(1, 2**e.dots)) for e in window), Fraction(0))
                            unit = total / count
                            if unit.numerator != 1 or unit.denominator & (unit.denominator - 1):
                                continue
                            centre = (window[0].x + window[-1].x) / 2
                            # khung liên ba phủ cả chỗ của nốt cuối: số có thể lệch phải khỏi giữa hai nốt đầu-cuối
                            if not -1.2 * il <= mx - centre <= (2.6 if window[-1].base > window[0].base else 1.2) * il:
                                continue
                            near = [
                                abs(self.beams[k].y_at(mx) - my) for e in window for k in e.beams
                            ] + [abs(n.y - my) for e in window for n in e.notes]
                            if not near or min(near) > 4.5 * il:
                                continue
                            spread = len({e.base for e in window}) - 1
                            inner = {k for e in window for k in e.beams}
                            cut = any(e not in window and inner & set(e.beams) for e in voice)  # xé đôi nhóm gạch nối
                            score = abs(centre - mx) + 0.3 * min(near) + spread * 0.1 * il + (1.0 * il if cut else 0.0)
                            key = tuple(id(e) for e in window)
                            if key not in options or score < options[key][0]:
                                options[key] = (score, window)
            if options:
                ranked = sorted(options.values(), key=lambda o: o[0])
                choices.append([(_TUPLETS[count], window, score) for score, window in ranked[:4]])
        return choices

    def arrange(self, measure: Measure, groups: list[_Group], inside: list[_Symbol]) -> None:
        """Chọn cách đọc liên ba và khuông nhà của nhóm vắt khuông sao cho mọi bè đủ phách và khớp vị trí ngang."""
        choices = self.tuplet_choices(groups, inside, measure.x0, measure.x1)
        crossing = [g for g in groups if g.cross is not None]
        clusters: list[list[_Group]] = []
        for group in crossing:
            linked = [c for c in clusters if any(set(group.event.beams) & set(g.event.beams) for g in c)]
            merged = [group] + [g for c in linked for g in c]
            clusters = [c for c in clusters if c not in linked] + [merged]
        if len(clusters) > 4:
            raise self.fail("quá nhiều nhóm vắt khuông trong một ô")
        homes = [sorted({g.event.staff for g in c}, key=lambda s: -sum(1 for g in c if g.event.staff == s))
                 for c in clusters]
        original = {id(g): g.event.staff for g in groups}
        total = Fraction(*measure.time)
        if len(choices) <= 4:
            readings = list(itertools.product(*[list(range(len(c))) + [None] for c in choices]))
        else:  # nhiều liên ba (đệm rải): mỗi số lấy nhóm khớp nhất chưa bị số khác lấy, không thử tổ hợp
            picks: list[Optional[int]] = [None] * len(choices)
            used: set[int] = set()
            for _score, c, k in sorted((o[2], c, k) for c, options in enumerate(choices) for k, o in enumerate(options)):
                if picks[c] is None and not used & {id(e) for e in choices[c][k][1]}:
                    picks[c] = k
                    used |= {id(e) for e in choices[c][k][1]}
            readings = [tuple(picks)]
            # một hai con số trong đó có thể không phải số liên ba (số ngón): thử bỏ bớt
            for dropped in (1, 2):
                for group in itertools.combinations(range(len(choices)), dropped):
                    readings.append(tuple(None if c in group else k for c, k in enumerate(picks)))
        for short in (False, True):
            for picked in readings:
                for group in groups:
                    group.event.tuplet = Fraction(1)
                for choice, index in zip(choices, picked):
                    if index is not None:
                        factor, window, _score = choice[index]
                        for event in window:
                            event.tuplet = factor
                for staffs in itertools.product(*homes):
                    for group in groups:
                        group.event.staff = original[id(group)]
                        group.event.full_measure = False
                    for cluster, staff in zip(clusters, staffs):
                        for group in cluster:
                            group.event.staff = staff
                    voices = self.voices(groups, total, short)
                    if voices is not None:
                        measure.staves = voices
                        measure.padded = any(e.padded for staff in voices for voice in staff for e in voice)
                        return
        raise self.fail(f"ô ở x={measure.x0:.0f} không đủ/thừa phách")

    def voices(self, groups: list[_Group], total: Fraction, short: bool) -> Optional[list[list[list[Event]]]]:
        """Bè của từng khuông, hoặc None nếu không đạt. ``short``: chấp nhận ô thiếu phách (lấy đà, ô bị chia đôi) khi mọi
        khuông cùng thiếu như nhau."""
        il = self.il
        per_staff: list[list[_Group]] = [
            sorted((g for g in groups if g.event.staff == s), key=lambda g: g.event.x) for s in range(len(self.staves))
        ]
        length = total
        if short:
            sums = []
            for items in per_staff:
                events = [g.event for g in items if not g.event.grace]
                if len(events) == 1 and events[0].rest and events[0].base == 1:
                    continue
                sums.append(sum((e.duration for e in events), Fraction(0)))
            if not sums or len(set(sums)) != 1 or not 0 < sums[0] < total:
                return None
            length = sums[0]
        # bù dấu lặng ẩn chỉ khi có khuông khác đủ ô (ô lấy đà/chia đôi thì mọi khuông cùng thiếu: để nhánh ``short`` lo)
        full_staff = any(
            sum((g.event.duration for g in items if not g.event.grace), Fraction(0)) == length for items in per_staff
        )
        out: list[list[list[Event]]] = []
        for items in per_staff:
            events = [g.event for g in items]
            timed = [e for e in events if not e.grace]
            if not timed:
                return None
            if len(timed) == 1 and timed[0].rest and timed[0].base == 1:
                timed[0].full_measure = True
                timed[0].onset = Fraction(0)
                out.append([events])
                continue
            single = self.one_voice(events, length)
            if single is None and self.lenient and not short and full_staff:
                single = self.pad_tail(events, length)
            if single is not None:
                out.append([single])
                continue
            double = self.two_voices(items, length) or self.split_tail(items, length)
            if double is None:
                return None
            out.append(double)
        # thời điểm phải tăng theo x và trùng x giữa mọi bè, mọi khuông
        points = sorted(
            ((e.onset, e.x) for voices in out for voice in voices for e in voice if not e.full_measure and not e.grace)
        )
        for (t0, x0), (t1, x1) in zip(points, points[1:]):
            if t0 == t1 and abs(x1 - x0) > 2.2 * il:
                return None
        latest: dict[Fraction, float] = {}
        for onset, x in points:
            latest[onset] = max(latest.get(onset, x), x)
        ordered = sorted(latest)
        for earlier, later in zip(ordered, ordered[1:]):
            # hai thời điểm sát nhau (liên ba bên này, móc kép bên kia) được vẽ gần như cùng cột
            margin = 0.3 * il if later - earlier >= Fraction(1, 16) else -0.3 * il
            if min(x for t, x in points if t == later) <= min(x for t, x in points if t == earlier) + margin:
                return None
        return out

    def one_voice(self, events: list[Event], length: Fraction) -> Optional[list[Event]]:
        onset = Fraction(0)
        previous: Optional[Event] = None
        for event in events:
            event.onset = onset
            if event.grace:
                continue
            if previous is not None and event.x - previous.x < 0.4 * self.il:
                return None  # hai nốt cùng lúc: hai bè
            previous = event
            onset += event.duration
        if onset == length:
            return list(events)
        return None

    def pad_tail(self, events: list[Event], length: Fraction) -> Optional[list[Event]]:
        """Khuông thiếu đúng một dấu lặng cuối ô (nhiều bản Encore ẩn dấu lặng đó): bù dấu lặng ẩn nếu phần thiếu là một giá trị
        nhịp gọn (1/4, 1/8...) và không vượt một phần tư ô. Ô được đánh dấu để người dùng kiểm lại."""
        timed = [e for e in events if not e.grace]
        onset = Fraction(0)
        for previous, event in zip([None] + timed, timed):
            if previous is not None and event.x - previous.x < 0.4 * self.il:
                return None  # hai nốt cùng lúc: hai bè, không bù
            event.onset = onset
            onset += event.duration
        missing = length - onset
        if not timed or missing <= 0 or missing > length / 4 or missing.numerator != 1 or missing.denominator & (missing.denominator - 1):
            return None
        pad = Event(timed[0].staff, max(e.x for e in timed) + self.il, missing, padded=True)
        pad.onset = onset
        return list(events) + [pad]

    def two_voices(self, items: list[_Group], length: Fraction) -> Optional[list[list[Event]]]:
        free = [g for g in items if g.event.stem_up is None and not g.event.grace]
        if len(free) > 6:
            return None
        for sides in itertools.product((True, False), repeat=len(free)):
            side = {id(g): up for g, up in zip(free, sides)}
            voices: list[list[Event]] = [[], []]
            for group in items:
                up = group.event.stem_up if group.event.stem_up is not None else side.get(id(group), True)
                voices[0 if up else 1].append(group.event)
            if not all(voices):
                continue
            sums = [sum((e.duration for e in v), Fraction(0)) for v in voices]
            if max(sums) != length:
                continue
            main = 0 if sums[0] == length else 1
            if sums[1 - main] < length and self.lenient:
                shared = self.share_rests(voices[main], voices[1 - main], length - sums[1 - main])
                if shared is not None:
                    voices[1 - main] = sorted(voices[1 - main] + shared, key=lambda e: e.x)
                    sums[1 - main] = length
            onset = Fraction(0)
            for event in voices[main]:
                event.onset = onset
                onset += event.duration
            other = voices[1 - main]
            if sums[1 - main] == length:
                start: Optional[Fraction] = Fraction(0)
            else:  # bè phụ bắt đầu giữa ô: thời điểm theo nốt cùng cột của bè chính
                start = next((e.onset for e in voices[main] if abs(e.x - other[0].x) <= 1.5 * self.il), None)
            if start is None or start + sums[1 - main] > length:
                continue
            for event in other:
                event.onset = start
                start += event.duration
            return voices
        return None

    def share_rests(self, main: list[Event], other: list[Event], missing: Fraction) -> Optional[list[Event]]:
        """Hai bè dùng chung một dấu lặng (Encore chỉ vẽ một dấu lặng ở giữa, bè kia ẩn dấu lặng của mình): các dấu lặng của bè
        chính lẻ loi (không có nốt bè kia cùng cột) có tổng trường độ đúng bằng phần bè kia còn thiếu thì chép sang bè kia."""
        alone = [
            e for e in main
            if e.rest and e.stem_up is None and not any(abs(o.x - e.x) <= 1.5 * self.il for o in other)
        ]
        for size in range(1, len(alone) + 1):
            for combo in itertools.combinations(alone, size):
                if sum((e.duration for e in combo), Fraction(0)) == missing:
                    return [Event(e.staff, e.x, e.base, dots=e.dots, tuplet=e.tuplet) for e in combo]
        return None

    def split_tail(self, items: list[_Group], length: Fraction) -> Optional[list[list[Event]]]:
        """Một bè (hợp âm chung đuôi) rồi tách hai bè tới hết ô: từ cột đầu tiên có hai nốt, chia theo hướng đuôi."""
        events = [g.event for g in items]
        timed = [e for e in events if not e.grace]
        split = next((a.x for a, b in zip(timed, timed[1:]) if b.x - a.x < 1.3 * self.il), None)
        if split is None:
            return None
        head = [e for e in events if e.x < split - 1.3 * self.il or (e.grace and e.x < split)]
        tail = [e for e in events if e not in head]
        upper = [e for e in tail if e.stem_up is not False]
        lower = [e for e in tail if e.stem_up is False]
        onset = Fraction(0)
        for event in head:
            event.onset = onset
            onset += event.duration
        ends = []
        for voice in (upper, lower):
            at = onset
            for event in voice:
                event.onset = at
                at += event.duration
            ends.append(at)
        if not lower or ends != [length, length]:
            return None
        return [head + upper, lower]

    # ------------------------------------------------------------ vạch nhịp, khung, ký hiệu điều hướng

    def barline_kind(self, measure: Measure, left, right) -> None:
        il = self.il

        def thick(group) -> bool:
            return any(s.width >= 0.3 * il for s in group)

        def dotted(x_from: float, x_to: float) -> bool:
            return any(s.kind == "repeat_dot" and x_from <= s.x <= x_to for s in self.symbols)

        if left is not None and dotted(left[1], left[1] + 2.0 * il):
            measure.repeat_start = True
        if dotted(right[0] - 2.0 * il, right[0]):
            measure.repeat_end = True
        elif dotted(right[1], right[1] + 2.0 * il):
            pass  # vạch dày của dấu mở lặp ô sau
        elif thick(right[2]):
            measure.final = True
        elif right[1] - right[0] > 0.3 * il:
            measure.double = True

    def volta_and_marks(self, measures: list[Measure]) -> None:
        il = self.il
        if not measures:
            return
        top = self.staves[0].top
        low = self.band[0]

        def at(x: float) -> Measure:
            return min(measures, key=lambda m: max(0.0, m.x0 - x, x - m.x1))

        for symbol in self.symbols:
            if symbol.kind in ("segno", "coda") and symbol.y < top:
                at(symbol.x + il).marks.append((symbol.kind, ""))
        for span in self.page.spans:
            if not (low <= span.y1 and span.y0 < top):
                continue
            text = " ".join(span.text.split())
            if re.fullmatch(r"(?i)to coda|d\.?\s?[sc]\.?(\s+al\s+(coda|fine))?|da capo.*|dal segno.*|fine", text):
                at((span.x0 + span.x1) / 2).marks.append(("words", text))
                continue
            number = re.fullmatch(r"(\d(?:\s*[,-]\s*\d)*)\s*\.", text)
            if number is None:
                continue
            lines = [
                s for s in self.page.shapes
                if s.kind == "line" and abs(s.points[0][1] - s.points[-1][1]) < 0.3
                and span.y0 - 2 * il <= s.points[0][1] <= span.y1 and abs(min(s.points[0][0], s.points[-1][0]) - span.x0) <= 2 * il
            ]
            if not lines:
                continue
            end = max(max(s.points[0][0], s.points[-1][0]) for s in lines)
            inside = [m for m in measures if m.x0 >= at(span.x0).x0 and m.x0 < end - il]
            if inside:
                inside[0].ending = re.sub(r"\s", "", number.group(1))
                inside[-1].ending_stop = True

    # ------------------------------------------------------------ dấu nối, dấu luyến

    def curves(self, measures: list[Measure]) -> None:
        il, state = self.il, self.state
        events = [
            (e.staff, m, v, e) for m, measure in enumerate(measures) for staff in measure.staves
            for v, voice in enumerate(staff) for e in voice if e.notes
        ]
        events.sort(key=lambda item: (item[0], item[1], item[3].onset, item[3].x))
        following: dict[int, Event] = {}
        for (s0, _m0, _v0, a), (s1, _m1, _v1, b) in zip(events, events[1:]):
            if s0 == s1 and not a.grace:
                following.setdefault(id(a), b)
        notes = [(item[3], n) for item in events for n in item[3].notes]
        measure_of = {id(item[3]): item[1] for item in events}

        def continues(a: Event, b: Event) -> bool:
            """``b`` bắt đầu đúng lúc ``a`` hết ngân (cùng ô, hoặc đầu ô sau khi ``a`` ngân tới cuối ô), ở bè nào cũng được:
            hai bè cùng khuông chia nhau nốt nên "nốt kế tiếp cùng khuông" có thể là nốt của bè kia."""
            if a.grace or b.grace:
                return False
            ma, mb = measure_of[id(a)], measure_of[id(b)]
            end = a.onset + a.duration
            if mb == ma:
                return b.onset == end
            return mb == ma + 1 and b.onset == 0 and end >= Fraction(*measures[ma].time)

        voice_of = {id(item[3]): (item[0], item[2], item[1]) for item in events}  # (khuông, bè, ô)

        def near(x: float, y: float) -> list[tuple[float, Event, Note]]:
            options = [
                (abs(n.x - x) + abs(n.y - y), i) for i, (e, n) in enumerate(notes)
                if abs(n.x - x) <= 1.4 * il and abs(n.y - y) <= (1.6 * il if e.stem_up is None else 5.0 * il)
            ]
            return [(cost, *notes[i]) for cost, i in sorted(options)[:6]]

        def nearest(x: float, y: float) -> Optional[tuple[Event, Note]]:
            found = near(x, y)
            return (found[0][1], found[0][2]) if found else None

        def twins(event: Event, note: Note) -> list[tuple[Event, Note]]:
            """Bè đồng âm dùng chung đầu nốt với ``note`` (Encore vẽ một đầu nốt cho hai thân và chỉ MỘT dấu nối): chỉ trang
            font hình dạng."""
            if not self.lenient:
                return []
            return [
                (e, n) for e, n in notes
                if e is not event and not e.grace and e.staff == event.staff and n.degree == note.degree
                and abs(n.x - note.x) <= 0.5 * il
            ]

        first_x = min((e.x for _s, m, _v, e in events if m == 0), default=self.left)
        pending = list(state.open_ties)
        state.open_ties = []
        low, high = self.band
        unique = {  # Sibelius vẽ mỗi dấu nối hai lần (tô và viền)
            tuple(round(c) for point in s.points for c in point): s
            for s in self.page.shapes
            if s.kind == "curve" and low <= s.points[0][1] < high and s.points[1][0] - s.points[0][0] >= 0.8 * il
        }
        for curve in sorted(unique.values(), key=lambda s: s.points[0][0]):
            (ax, ay), (bx, by) = curve.points
            pairs = []
            for cost_a, a, na in near(ax, ay):
                for cost_b, b, nb in near(bx, by):
                    if na is nb or a is b or a.staff != b.staff:
                        continue
                    (_s0, va, ma), (_s1, vb, mb) = voice_of[id(a)], voice_of[id(b)]
                    other = va != vb and (ma == mb or va + vb > 0)  # khác bè: chỉ khi không còn cặp cùng bè
                    pairs.append((cost_a + cost_b + (10 * il if other else 0.0), len(pairs), a, na, b, nb))
            start, stop = nearest(ax, ay), nearest(bx, by)
            if pairs:
                _cost, _k, a, na, b, nb = min(pairs)
                start, stop = (a, na), (b, nb)
            if start is not None and stop is not None and start[1] is not stop[1]:
                tied = following.get(id(start[0])) is stop[0] or (self.lenient and continues(start[0], stop[0]))
                if start[1].degree == stop[1].degree and tied:
                    start[1].tie_start = stop[1].tie_stop = True
                    if stop[1].accidental is None:
                        stop[1].alter = start[1].alter
                    ends = twins(*stop)
                    for twin, twin_note in twins(*start):
                        match = next((pair for pair in ends if continues(twin, pair[0])), None)
                        if match is not None:
                            ends.remove(match)
                            twin_note.tie_start = match[1].tie_stop = True
                            if match[1].accidental is None:
                                match[1].alter = twin_note.alter
                elif start[0] is not stop[0]:
                    start[0].slur_start += 1
                    stop[0].slur_stop += 1
            elif start is not None and bx >= self.right - 2 * il:
                key = (start[0].staff, start[1].degree)
                for _event, note in [start, *twins(*start)]:
                    note.tie_start = True
                    state.open_ties.append(key)
                state.open_tie_alters[key] = start[1].alter
            elif stop is not None and ax <= first_x:
                key = (stop[0].staff, stop[1].degree)
                if key not in pending:
                    raise self.fail("dấu nối sang hệ không có nốt bắt đầu")
                for index, (_event, note) in enumerate([stop, *twins(*stop)]):
                    if index and key not in pending:
                        break
                    pending.remove(key)
                    note.tie_stop = True
                    if note.accidental is None:
                        note.alter = state.open_tie_alters[key]
        if pending:
            raise self.fail("dấu nối từ hệ trước không có nốt kết thúc")
