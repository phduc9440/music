"""Ghi bản nhạc đọc thẳng từ PDF (:class:`app.omr.score_reader.Score`) thành kern.

Ký hiệu kern không chở được (khung 1/2, Segno, Coda, "D.S. al Coda"...) ghi thành dòng chú thích
``!!omr-nav: <ô> <loại> <giá trị>``; :mod:`app.convert.navigation` đưa chúng vào MusicXML.
"""

from __future__ import annotations

from fractions import Fraction
from typing import Optional

from app.convert.navigation import NAV_PREFIX, VECTOR_MARK
from app.omr.score_reader import LETTERS, Event, Measure, Note, Score

TAB = "\t"
_SHARPS, _FLATS = "fcgdaeb", "beadgcf"
_ALTERS = {-2: "--", -1: "-", 0: "", 1: "#", 2: "##"}


def recip(value: Fraction) -> str:
    """Trường độ (theo nốt tròn, chưa tính chấm) thành số của kern: 1/8 -> "8", 1/12 -> "12", 3/16 -> "16%3"."""
    if value.numerator == 1:
        return str(value.denominator)
    return f"{value.denominator}%{value.numerator}"


def _pitch(note: Note) -> str:
    octave, index = divmod(note.degree, 7)
    letter = LETTERS[index]
    name = letter * (octave - 3) if octave >= 4 else letter.upper() * (4 - octave)
    accidental = _ALTERS[note.alter] or ("n" if note.natural else "")
    return name + accidental


def token(event: Event, beam: str = "") -> str:
    duration = recip(event.base * event.tuplet) + "." * event.dots
    if event.full_measure:
        raise ValueError("dấu lặng cả ô ghi bằng _rest")
    if event.rest:
        return f"{duration}r" + ("yy" if event.padded else "")  # dấu lặng bộ đọc tự bù: bản gốc không vẽ
    marks = ("q" if event.grace else "") + ("'" if event.staccato else "") + ("^" if event.accent else "")
    parts = []
    for note in event.notes:
        tie = "_" if note.tie_start and note.tie_stop else "[" if note.tie_start else "]" if note.tie_stop else ""
        opening = "[" if tie == "[" else ""
        closing = tie if tie in ("]", "_") else ""
        parts.append(f"{opening}{duration}{_pitch(note)}{marks}{closing}")
    parts[0] = "(" * event.slur_start + parts[0] + ")" * event.slur_stop
    parts[-1] += beam
    if event.arpeggio and len(parts) > 1:
        parts = [part + ":" for part in parts]
    return " ".join(parts)


def _rests(length: Fraction, invisible: bool = False) -> list[tuple[Fraction, str]]:
    """Dấu lặng lấp ``length``: ``[(trường độ, token)]`` từ lớn tới nhỏ."""
    out: list[tuple[Fraction, str]] = []
    for base in (Fraction(1, 2**k) for k in range(0, 8)):
        for dots in (1, 0):
            value = base * (2 - Fraction(1, 2**dots))
            while length >= value:
                out.append((value, f"{recip(base)}{'.' * dots}r" + ("yy" if invisible else "")))
                length -= value
    if length:
        raise ValueError(f"không chia được dấu lặng {length}")
    return out


def _beam_marks(voice: list[Event]) -> dict[int, str]:
    """``L``/``J`` (và ``K``/``k``) theo số gạch nối của từng nốt trong mỗi nhóm nốt chung gạch."""
    groups: list[list[Event]] = []
    previous: Optional[Event] = None
    for event in voice:
        if event.grace:
            continue
        if event.beams:
            if previous is not None and set(previous.beams) & set(event.beams):
                groups[-1].append(event)
            else:
                groups.append([event])
            previous = event
        elif not event.rest:
            previous = None
    marks: dict[int, str] = {}
    for group in groups:
        if len(group) < 2:
            continue
        levels = [max(1, (Fraction(1, 4) / e.base).numerator.bit_length() - 1) for e in group]
        for i, event in enumerate(group):
            level = levels[i]
            left = min(level, levels[i - 1]) if i else 0
            right = min(level, levels[i + 1]) if i + 1 < len(group) else 0
            text = "L" * max(0, right - left) + "J" * max(0, left - right)
            hooks = level - max(left, right)
            text += ("K" if i == 0 else "k") * hooks
            marks[id(event)] = text
    return marks


def _voice_cells(voice: list[Event], length: Fraction, rest_length: Fraction) -> list[tuple[Fraction, int, str]]:
    """``(thời điểm, thứ tự nốt hoa mỹ (âm) hoặc 0, token)`` của một bè, lấp chỗ trống cho đủ ``length``."""
    cells: list[tuple[Fraction, int, str]] = []
    if len(voice) == 1 and voice[0].full_measure:
        return [(Fraction(0), 0, _rests(rest_length)[0][1])]
    beams = _beam_marks(voice)
    graces: list[str] = []
    cursor = Fraction(0)

    def fill(until: Fraction) -> None:
        nonlocal cursor
        for value, text in _rests(until - cursor, invisible=True):
            cells.append((cursor, 0, text))
            cursor += value

    for event in voice:
        if event.grace:
            graces.append(token(event))
            continue
        if event.onset > cursor:
            fill(event.onset)
        for k, text in enumerate(graces):
            cells.append((event.onset, k - len(graces), text))
        graces = []
        cells.append((event.onset, 0, token(event, beams.get(id(event), ""))))
        cursor = event.onset + event.duration
    if cursor < length:
        fill(length)
    for k, text in enumerate(graces):  # nốt hoa mỹ cuối ô (đứng trước nốt đầu ô sau): ghi ở cuối ô thay vì bỏ mất
        cells.append((length, k - len(graces), text))
    return cells


def _key_token(key: dict[str, int]) -> str:
    sharps = "".join(f"{c}#" for c in _SHARPS if key.get(c) == 1)
    flats = "".join(f"{c}-" for c in _FLATS if key.get(c) == -1)
    return f"*k[{sharps}{flats}]"


def _length(measure: Measure) -> Fraction:
    ends = [e.onset + e.duration for staff in measure.staves for voice in staff for e in voice
            if not e.grace and not e.full_measure]
    return max(ends, default=Fraction(*measure.time))


def _barline(number: str, closing: Optional[Measure], opening: Optional[Measure]) -> str:
    end = closing is not None and closing.repeat_end
    start = opening is not None and opening.repeat_start
    if end and start:
        style = ":|!|:"
    elif end:
        style = ":|!"
    elif start:
        style = "!|:"
    elif closing is not None and closing.double and opening is not None:
        style = "||"
    else:
        style = ""
    return f"={number}{style}"


def write(score: Score, tempo: Optional[int] = None) -> tuple[str, list[str], list[int]]:
    """``(kern, các dòng phần thân, số trang của từng dòng)``. Spine trái nhất là khuông dưới cùng."""
    count = score.staff_count
    order = list(range(count - 1, -1, -1))  # spine -> khuông
    header = TAB.join(["**kern"] * count)
    lines: list[str] = []
    pages: list[int] = []

    def add(line: str, page: int) -> None:
        lines.append(line)
        pages.append(page)

    def row(values: list[str]) -> str:
        return TAB.join(values)

    first = score.measures[0]
    add(row([f"*staff{staff + 1}" for staff in order]), first.page)
    previous: Optional[Measure] = None
    for index, measure in enumerate(score.measures, start=1):
        clefs = [
            f"*clef{measure.clefs[s][0]}{measure.clefs[s][1]}"
            if previous is None or measure.clefs[s] != _closing_clef(previous, s) else "*"
            for s in order
        ]
        if previous is None:
            add(row(clefs), measure.page)
            add(row([_key_token(measure.keys[s]) for s in order]), measure.page)
            add(row([f"*M{measure.time[0]}/{measure.time[1]}"] * count), measure.page)
            if tempo:
                add(row([f"*MM{tempo}"] * count), measure.page)
            # luôn có vạch đầu bài: thiếu nó music21 bỏ kiểu của vạch nhịp đầu tiên (dấu lặp ở cuối ô 1)
            add(row([_barline("1", None, measure)] * count), measure.page)
        else:
            add(row([_barline(str(index), previous, measure)] * count), previous.page)
            if any(c != "*" for c in clefs):
                add(row(clefs), measure.page)
            keys = [_key_token(measure.keys[s]) if measure.keys[s] != previous.keys[s] else "*" for s in order]
            if any(k != "*" for k in keys):
                add(row(keys), measure.page)
            if measure.time != previous.time:
                add(row([f"*M{measure.time[0]}/{measure.time[1]}"] * count), measure.page)
        _write_measure(measure, order, add)
        previous = measure
    last = score.measures[-1]
    add(row(["==:|!" if last.repeat_end else "=="] * count), last.page)
    nav = []
    for index, measure in enumerate(score.measures, start=1):
        if measure.ending:
            nav.append(f"{NAV_PREFIX} {index} ending-start {measure.ending}")
        if measure.ending_stop:
            nav.append(f"{NAV_PREFIX} {index} ending-stop")
        if measure.final and index == len(score.measures):
            nav.append(f"{NAV_PREFIX} {index} final")  # music21 ghi "==" thành vạch đôi mảnh
        for kind, value in measure.marks:
            nav.append(f"{NAV_PREFIX} {index} {kind} {value}".rstrip())
    text = "\n".join([header, *lines, row(["*-"] * count), VECTOR_MARK, *nav]) + "\n"
    return text, lines, pages


def _closing_clef(measure: Measure, staff: int) -> tuple[str, int]:
    changes = [(at, letter, line) for s, at, letter, line in measure.clef_changes if s == staff]
    if not changes:
        return measure.clefs[staff]
    _at, letter, line = max(changes)
    return letter, line


def _write_measure(measure: Measure, order: list[int], add) -> None:
    length = _length(measure)
    widths = [len(measure.staves[staff]) for staff in order]
    for position, width in enumerate(widths):
        for extra in range(width - 1):  # tách từng khuông một dòng
            current = [widths[p] if p < position else 1 + (extra if p == position else 0) for p in range(len(order))]
            values: list[str] = []
            for p, size in enumerate(current):
                values.extend(["*^" if p == position and k == size - 1 else "*" for k in range(size)])
            add(TAB.join(values), measure.page)
    columns: list[list[tuple[Fraction, int, str]]] = []
    owners: list[int] = []
    for staff in order:
        for voice in measure.staves[staff]:
            columns.append(_voice_cells(voice, length, Fraction(*measure.time)))
            owners.append(staff)
    moments = sorted({(onset, rank) for column in columns for onset, rank, _t in column})
    pending = sorted(measure.clef_changes, key=lambda change: change[1])
    tables = [{(onset, rank): text for onset, rank, text in column} for column in columns]
    for moment in moments:
        while pending and pending[0][1] <= moment[0]:
            staff, _at, letter, line = pending.pop(0)
            add(TAB.join(f"*clef{letter}{line}" if owner == staff else "*" for owner in owners), measure.page)
        add(TAB.join(table.get(moment, ".") for table in tables), measure.page)
    for staff, _at, letter, line in pending:
        add(TAB.join(f"*clef{letter}{line}" if owner == staff else "*" for owner in owners), measure.page)
    for position in range(len(order)):
        for extra in range(widths[position] - 1, 0, -1):  # gộp từng khuông một dòng
            values = []
            for p in range(len(order)):
                size = 1 if p < position else (extra + 1 if p == position else widths[p])
                values.extend(["*v" if p == position and k >= size - 2 else "*" for k in range(size)])
            add(TAB.join(values), measure.page)
