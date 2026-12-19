"""Chuẩn hóa trang PDF dùng font nhạc nhận theo hình dạng (:mod:`app.omr.shape_font`) về dạng bộ đọc cả bản hiểu
(:mod:`app.omr.score_reader`): ký hiệu là ký tự SMuFL chuẩn, dòng kẻ/thân nốt/vạch nhịp là nét vẽ.

Encore in qua trình điều khiển máy in của Adobe không vẽ dòng kẻ, thân nốt hay vạch nhịp bằng nét vẽ mà bằng glyph của font
nhạc: dòng kẻ là các đoạn năm dòng nối đuôi nhau, thân nốt và vạch nhịp là các mẩu glyph xếp chồng lên nhau. Bộ đọc cả bản
tìm khuông, thân nốt, vạch nhịp trong nét vẽ nên ở đây ta dựng lại chúng: nối các đoạn dòng kẻ thành năm dòng dài, nối các mẩu
thân/vạch xếp chồng thành một nét dọc, rồi đổi đầu nốt, dấu lặng, đuôi, khóa, dấu hóa, chấm dôi, chữ số thành mã SMuFL. Glyph
không nhận ra (nhấn, dấu hơi, chữ nhạc) bị bỏ: nếu chúng quan trọng thì phép tự kiểm của bộ đọc (đủ phách mọi ô) sẽ từ chối
và pipeline đọc bằng model như cũ.
"""

from __future__ import annotations

from dataclasses import replace
from typing import Optional

from app.omr import shape_font
from app.omr.vector_pdf import Glyph, PageText, Shape

_HEADS = {"black": "\ue0a4", "half": "\ue0a3", "whole": "\ue0a2"}
_RESTS = {"w": "\ue4e3", "h": "\ue4e4", "q": "\ue4e5", "8": "\ue4e6"}
_ACCIDENTALS = {"flat": "\ue260", "natural": "\ue261", "sharp": "\ue262"}
_CLEFS = {"G": "\ue050", "F": "\ue062"}
_FLAGS = {("up", 1): "\ue240", ("down", 1): "\ue241", ("up", 2): "\ue242", ("down", 2): "\ue243"}

_JOIN_GAP = 0.8
"""Hai mẩu thân nốt/vạch nhịp cách nhau không quá bấy nhiêu điểm PDF theo chiều dọc thì nối làm một."""

_SAME_X = 0.35
"""Hai mẩu thẳng hàng khi lệch ngang không quá bấy nhiêu điểm PDF."""


def normalise(page: PageText) -> Optional[PageText]:
    """Trang đã chuẩn hóa, hoặc None nếu trang không có font nhận theo hình dạng."""
    if not page.shape_geometry:
        return None
    glyphs: list[Glyph] = []
    extra: list[Shape] = []
    staff_pieces: list[tuple] = []  # (x0, x1, y gốc, độ cao từng dòng kẻ theo đơn vị font, tỉ lệ)
    vertical: list[tuple[str, float, float, float, float]] = []  # (hướng, x0, x1, y0, y1) điểm PDF
    seen_heads: list[tuple[float, float, str]] = []
    staff_il: dict[str, float] = {}  # khoảng dòng kẻ (điểm PDF) theo font, đo từ glyph đoạn năm dòng kẻ
    for glyph in page.glyphs:
        geo = page.shape_geometry.get(glyph.font)
        if geo is not None and glyph.font not in staff_il:
            info = geo.glyphs.get(glyph.char)
            if info is not None and info.kind == shape_font.STAFF:
                staff_il[glyph.font] = geo.unit * glyph.size / geo.em
    for glyph in page.glyphs:
        geometry = page.shape_geometry.get(glyph.font)
        if geometry is None:
            glyphs.append(glyph)  # font nhạc có bảng mã chuẩn trên cùng trang
            continue
        info = geometry.glyphs.get(glyph.char)
        if info is None:
            continue
        scale = glyph.size / geometry.em
        x0 = glyph.x0 + info.box[0] * scale
        x1 = glyph.x0 + info.box[2] * scale
        y_top = glyph.y - info.box[3] * scale
        y_bottom = glyph.y - info.box[1] * scale
        kind = info.kind
        if kind == shape_font.HEAD:
            duplicate = any(
                abs(x0 - sx) <= 0.35 * geometry.unit * scale and abs(glyph.y - sy) <= 0.2 * geometry.unit * scale
                and detail == info.detail for sx, sy, detail in seen_heads
            )
            if not duplicate:  # hai bè đồng âm: Encore vẽ hai đầu nốt chồng khít, bộ đọc cần một đầu nốt cho hai thân
                seen_heads.append((x0, glyph.y, info.detail))
                glyphs.append(replace(glyph, char=_HEADS[info.detail], x0=x0, x1=x1))
            if info.composite:
                _expand_composite(glyph, info, scale, glyphs, vertical)
        elif kind == shape_font.DOT:
            glyphs.append(replace(glyph, char="\ue1e7", x0=x0, x1=x1))
        elif kind == shape_font.ACCIDENTAL and info.detail in _ACCIDENTALS:
            glyphs.append(replace(glyph, char=_ACCIDENTALS[info.detail], x0=x0, x1=x1))
        elif kind == shape_font.CLEF and info.detail in _CLEFS:
            # gốc glyph khóa của Encore nằm ở dòng kẻ dưới cùng; SMuFL đặt gốc ở dòng khóa (Sol: dòng 2, Fa: dòng 4)
            lift = (1.0 if info.detail == "G" else 3.0) * staff_il.get(glyph.font, geometry.unit * scale)
            glyphs.append(replace(glyph, char=_CLEFS[info.detail], x0=x0, x1=x1, y=glyph.y - lift))
        elif kind == shape_font.REST:
            if info.detail not in _RESTS:
                continue
            glyphs.append(replace(glyph, char=_RESTS[info.detail], x0=x0, x1=x1))
        elif kind == shape_font.DIGIT:
            centre = (y_top + y_bottom) / 2.0
            glyphs.append(Glyph(glyph.font, chr(0xE080 + int(info.detail)), x0, x1, centre, glyph.size))
        elif kind == shape_font.FLAG:
            code = _FLAGS.get((info.detail, max(1, min(2, info.flags))))
            if code is not None:
                tip = y_top if info.detail == "up" else y_bottom  # chỗ đuôi dính vào đầu thân
                glyphs.append(Glyph(glyph.font, code, x0, x1, tip, glyph.size))
        elif kind in (shape_font.STEM, shape_font.BAR):
            _collect_vertical(info, glyph, scale, x0, x1, y_top, y_bottom, vertical, extra)
        elif kind == shape_font.STAFF:
            staff_pieces.append((x0, x1, glyph.y, [(part[1] + part[3]) / 2.0 for part in info.parts], scale))
    glyphs = _staccato_dots(glyphs, page)
    extra.extend(_staff_lines(staff_pieces))
    extra.extend(_join_vertical(vertical))
    shapes = [*_join_curves(page.shapes), *extra]
    return replace(page, glyphs=glyphs, shapes=shapes, shape_codes={}, shape_geometry={}, lenient=True)


_STEM_UNITS = 18.0
"""Bề rộng thân nốt của font Encore (đơn vị font)."""


def _expand_composite(glyph: Glyph, info, scale: float, glyphs: list[Glyph], vertical: list) -> None:
    """Nốt liền thân (đầu, thân, đuôi trong một glyph): thêm thân (mép trái nếu thân xuống, mép phải nếu thân lên) và đuôi."""
    x0 = glyph.x0 + info.box[0] * scale
    x1 = glyph.x0 + info.box[2] * scale
    half = 0.5 * _STEM_UNITS * scale
    down = info.composite == "down"
    stem_x = x0 + half if down else x1 - half
    if down:
        y0, y1 = glyph.y, glyph.y - info.box[1] * scale
    else:
        y0, y1 = glyph.y - info.box[3] * scale, glyph.y
    vertical.append(("down" if down else "up", stem_x - half, stem_x + half, y0, y1))
    if info.flags:
        code = _FLAGS[("down" if down else "up", min(2, info.flags))]
        glyphs.append(Glyph(glyph.font, code, stem_x - half, stem_x + 4 * half, y1 if down else y0, glyph.size))


def _collect_vertical(info, glyph, scale, x0, x1, y_top, y_bottom, vertical, extra) -> None:
    if info.kind == shape_font.BAR and len(info.parts) > 1:
        for part in info.parts:  # vạch nhịp kép/kết thúc: mỗi nét một hình chữ nhật
            px0, px1 = glyph.x0 + part[0] * scale, glyph.x0 + part[2] * scale
            extra.append(Shape("poly", ((px0, y_top), (px1, y_top), (px1, y_bottom), (px0, y_bottom))))
        return
    direction = info.detail if info.kind == shape_font.STEM else "bar"
    vertical.append((direction, x0, x1, y_top, y_bottom))


def _join_vertical(pieces: list[tuple[str, float, float, float, float]]) -> list[Shape]:
    """Nối các mẩu thân nốt/vạch nhịp xếp chồng (cùng hướng, thẳng hàng, chạm nhau) thành một nét dọc."""
    merged: list[list] = []
    for direction, x0, x1, y0, y1 in sorted(pieces, key=lambda p: (p[0], p[3])):
        for item in merged:
            if (
                item[0] == direction
                and abs((item[1] + item[2]) / 2 - (x0 + x1) / 2) <= _SAME_X
                and y0 <= item[4] + _JOIN_GAP
                and y1 >= item[3] - _JOIN_GAP
            ):
                item[3], item[4] = min(item[3], y0), max(item[4], y1)
                item[1], item[2] = min(item[1], x0), max(item[2], x1)
                break
        else:
            merged.append([direction, x0, x1, y0, y1])
    return [Shape("poly", ((x0, y0), (x1, y0), (x1, y1), (x0, y1))) for _d, x0, x1, y0, y1 in merged]


def _staff_lines(pieces: list[tuple]) -> list[Shape]:
    """Nối các đoạn năm dòng kẻ cùng hàng, liền nhau thành năm dòng dài; mỗi dòng một hình chữ nhật mảnh."""
    rows: dict[int, list[tuple]] = {}
    for piece in pieces:
        rows.setdefault(int(round(piece[2] * 4)), []).append(piece)
    out: list[Shape] = []
    for row in rows.values():
        row.sort(key=lambda p: p[0])
        runs: list[list[float]] = []
        for x0, x1, y, offsets, scale in row:
            if runs and x0 <= runs[-1][1] + 0.6 and abs(runs[-1][2] - y) < 0.3:
                runs[-1][1] = max(runs[-1][1], x1)
            else:
                runs.append([x0, x1, y, offsets, scale])
        for x0, x1, y, offsets, scale in runs:
            for offset in offsets:
                line_y = y - offset * scale
                out.append(Shape("poly", ((x0, line_y - 0.2), (x1, line_y - 0.2), (x1, line_y + 0.2), (x0, line_y + 0.2))))
    return out


def _staccato_dots(glyphs: list[Glyph], page: PageText) -> list[Glyph]:
    """Chấm nằm thẳng trên/dưới một đầu nốt (không có chấm dôi bên phải đầu nốt cùng độ cao) là chấm staccato: đổi sang mã
    staccato của SMuFL để bộ đọc không đòi gán nó làm chấm dôi."""
    heads = [g for g in glyphs if g.char in _HEADS.values()]
    geometry = next(iter(page.shape_geometry.values()), None)
    if not heads or geometry is None:
        return glyphs
    il = geometry.unit * max(g.size for g in heads) / geometry.em
    out: list[Glyph] = []
    for glyph in glyphs:
        if glyph.char != "\ue1e7":
            out.append(glyph)
            continue
        centre = (glyph.x0 + glyph.x1) / 2
        beside = any(0.4 * il <= glyph.x0 - head.x1 <= 3.0 * il and abs(glyph.y - head.y) <= 0.75 * il for head in heads)
        over = [
            head for head in heads
            if abs(centre - (head.x0 + head.x1) / 2) <= 0.7 * il and 0.8 * il <= abs(glyph.y - head.y) <= 6.0 * il
        ]
        if over and not beside:
            nearest = min(over, key=lambda h: abs(glyph.y - h.y))
            out.append(replace(glyph, char="\ue4a2" if glyph.y < nearest.y else "\ue4a3"))
        else:
            out.append(glyph)
    return out


def _join_curves(shapes: list[Shape]) -> list[Shape]:
    """Dấu nối/luyến của Encore gồm hai đường cong nối nhau ở đỉnh (nửa trái, nửa phải), mỗi đường viền một bộ: nối các nửa thành
    một đường cong từ đầu trái tới đầu phải (đường viền trên và dưới cho hai đường trùng đầu mút, bộ đọc tự bỏ bản trùng)."""
    curves = [[s.points[0], s.points[1], s.width] for s in shapes if s.kind == "curve"]
    others = [s for s in shapes if s.kind != "curve"]
    joined = True
    while joined:
        joined = False
        for first in curves:
            for second in curves:
                if first is second:
                    continue
                if abs(first[1][0] - second[0][0]) <= 0.6 and abs(first[1][1] - second[0][1]) <= 0.6:
                    first[1] = second[1]
                    curves.remove(second)
                    joined = True
                    break
            if joined:
                break
    return others + [Shape("curve", (c[0], c[1]), c[2]) for c in curves]
