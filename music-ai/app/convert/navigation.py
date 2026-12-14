"""Đưa khung lặp 1./2., Segno, Coda, "D.S. al Coda"... vào MusicXML.

Humdrum/music21 không chở được các ký hiệu này, nên bước đọc thẳng PDF (:mod:`app.omr.score_kern`) ghi chúng vào kern
thành dòng chú thích ``!!omr-nav: <số thứ tự ô, từ 1> <loại> [giá trị]``; ở đây đọc lại và thêm vào MusicXML đã chuẩn hóa.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from typing import Optional

NAV_PREFIX = "!!omr-nav:"
VECTOR_MARK = "!!omr-vector"
"""Kern do :mod:`app.omr.score_kern` ghi: gạch nối nhiều tầng và dấu rải được dựng lại đúng như ghi trong kern."""

_DOCTYPE = re.compile(rb"^\s*(<\?xml[^>]*\?>)?\s*(<!DOCTYPE[^>]*>)?\s*", re.S)


def read_marks(kern: str) -> list[tuple[int, str, str]]:
    """``[(ô, loại, giá trị)]`` từ các dòng chú thích của kern."""
    marks = []
    for line in kern.splitlines():
        if line.startswith(NAV_PREFIX):
            parts = line[len(NAV_PREFIX):].split(None, 2)
            if len(parts) >= 2 and parts[0].isdigit():
                marks.append((int(parts[0]), parts[1], parts[2] if len(parts) > 2 else ""))
    return marks


def apply(xml: bytes, marks: list[tuple[int, str, str]]) -> bytes:
    """MusicXML có thêm ``marks``; không có gì để thêm thì trả nguyên."""
    if not marks:
        return xml
    head = _DOCTYPE.match(xml)
    prefix = head.group(0) if head else b""
    root = ET.fromstring(xml[len(prefix):])
    parts = root.findall("part")
    endings: dict[int, str] = {}
    number: Optional[str] = None
    for index, part in enumerate(parts):
        measures = part.findall("measure")
        for at, kind, value in marks:
            if not 1 <= at <= len(measures):
                continue
            measure = measures[at - 1]
            if kind == "ending-start":
                number = endings[at] = value
                _ending(measure, "left", value, "start")
            elif kind == "ending-stop":
                number = number or endings.get(at, "1")
                right = _barline(measure, "right")
                _ending(measure, "right", number, "stop" if right.find("repeat") is not None else "discontinue")
                number = None
            elif kind == "final":
                barline = _barline(measure, "right")
                style = barline.find("bar-style")
                if style is None:
                    style = ET.Element("bar-style")
                    barline.insert(0, style)
                style.text = "light-heavy"
            elif index == 0 and kind in ("segno", "coda"):
                _direction(measure, ET.Element(kind), {kind: kind}, at_start=True)
            elif index == 0 and kind == "words":
                words = ET.Element("words")
                words.text = value
                _direction(measure, words, _sound(value), at_start=False)
    return prefix + ET.tostring(root, encoding="utf-8")


def _sound(text: str) -> dict[str, str]:
    lower = text.lower()
    if lower.startswith("to coda"):
        return {"tocoda": "coda"}
    if lower.startswith(("d.s", "d. s", "dal segno", "ds")):
        return {"dalsegno": "segno"}
    if lower.startswith(("d.c", "d. c", "da capo", "dc")):
        return {"dacapo": "yes"}
    return {"fine": "yes"} if lower == "fine" else {}


def _barline(measure: ET.Element, location: str) -> ET.Element:
    for barline in measure.findall("barline"):
        if barline.get("location", "right") == location:
            return barline
    barline = ET.Element("barline", {"location": location})
    if location == "right":
        measure.append(barline)
    else:
        children = list(measure)
        position = next((i for i, c in enumerate(children) if c.tag not in ("print", "attributes")), len(children))
        measure.insert(position, barline)
    return barline


def _ending(measure: ET.Element, location: str, number: str, kind: str) -> None:
    barline = _barline(measure, location)
    ending = ET.Element("ending", {"number": number.replace("-", ","), "type": kind})
    children = list(barline)
    position = next((i for i, c in enumerate(children) if c.tag == "repeat"), len(children))
    barline.insert(position, ending)


def _direction(measure: ET.Element, content: ET.Element, sound: dict[str, str], at_start: bool) -> None:
    direction = ET.Element("direction", {"placement": "above"})
    ET.SubElement(direction, "direction-type").append(content)
    if sound:
        ET.SubElement(direction, "sound", sound)
    children = list(measure)
    if at_start:
        position = next(
            (i for i, c in enumerate(children) if c.tag not in ("print", "attributes", "barline")), len(children)
        )
    else:
        position = next(
            (i for i, c in enumerate(children) if c.tag == "barline" and c.get("location", "right") == "right"),
            len(children),
        )
    measure.insert(position, direction)
