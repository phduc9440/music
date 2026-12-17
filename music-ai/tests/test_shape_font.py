"""Nhận font nhạc theo hình dạng glyph (app/omr/shape_font.py): font Encore in qua Adobe PS có mã ký tự là thứ tự glyph nên
không có bảng mã nào dùng được. Font ở đây dựng tổng hợp bằng fontTools (đầu nốt, chấm, khóa, dấu lặng, dấu giáng vẽ bằng
đa giác) để không phải nhúng font thương mại vào kho mã."""

from __future__ import annotations

import io
import math

import pytest

fontbuilder = pytest.importorskip("fontTools.fontBuilder")
ttglyphpen = pytest.importorskip("fontTools.pens.ttGlyphPen")

from app.omr import glyphs, shape_font  # noqa: E402
from app.omr.vector_pdf import Glyph, PageText, TextSpan, _looks_glyph_indexed  # noqa: E402

UNIT = 256  # một khoảng dòng kẻ = chiều cao đầu nốt đen


def _ellipse(cx, cy, rx, ry, clockwise=True, n=24):
    points = [(cx + rx * math.cos(2 * math.pi * i / n), cy + ry * math.sin(2 * math.pi * i / n)) for i in range(n)]
    return points if clockwise else points[::-1]


def _rect(x0, y0, x1, y1):
    return [(x0, y0), (x0, y1), (x1, y1), (x1, y0)]


def _glyphs() -> dict[int, list[list[tuple[float, float]]]]:
    """Mã (thứ tự glyph, như file thật) -> các đường viền."""
    head = _ellipse(150, 0, 150, 128)
    return {
        0x08: [head],  # đầu nốt đen
        0x0B: [_ellipse(150, 0, 150, 134), _ellipse(150, 0, 90, 60, clockwise=False)],  # đầu nốt trắng
        0x15: [_ellipse(47, 0, 47, 47)],  # chấm dôi
        0x14: [_rect(0, 0, 312, 126)],  # lặng trắng
        0x13: [[(0, -350), (120, -100), (250, 400), (130, 100)]],  # lặng đen (nét cao)
        0x03: [  # dấu giáng: thân dọc dài, bầu ở nửa dưới
            _rect(0, -150, 40, 460),
            _ellipse(110, -20, 90, 130),
            _ellipse(110, -20, 40, 70, clockwise=False),
        ],
        0x02: [  # khóa Sol: cao hơn 5 khoảng, nhiều đường viền
            _rect(180, -400, 220, 1400),
            _ellipse(300, 300, 300, 300),
            _ellipse(300, 300, 200, 200, clockwise=False),
            _ellipse(300, 900, 120, 200),
        ],
        0x07: [_rect(0, 0, 400, 20)],  # glyph lạ: không phân loại
    }


def _font() -> bytes:
    builder = fontbuilder.FontBuilder(1000, isTTF=True)
    order = [".notdef"] + [f"g{code:02X}" for code in _glyphs()]
    builder.setupGlyphOrder(order)
    builder.setupCharacterMap({0xE000 + code: f"g{code:02X}" for code in _glyphs()})
    pen_glyphs = {".notdef": ttglyphpen.TTGlyphPen(None).glyph()}
    for code, contours in _glyphs().items():
        pen = ttglyphpen.TTGlyphPen(None)
        for contour in contours:
            pen.moveTo(contour[0])
            for point in contour[1:]:
                pen.lineTo(point)
            pen.closePath()
        pen_glyphs[f"g{code:02X}"] = pen.glyph()
    builder.setupGlyf(pen_glyphs)
    builder.setupHorizontalMetrics({name: (500, 0) for name in order})
    builder.setupHorizontalHeader(ascent=900, descent=-500)
    builder.setupNameTable({"familyName": "Synthetic", "styleName": "Regular"})
    builder.setupOS2()
    builder.setupPost()
    buffer = io.BytesIO()
    builder.save(buffer)
    return buffer.getvalue()


def test_font_is_recognised_by_glyph_shapes():
    table = shape_font.classify_font(_font(), "ttf")
    kinds = {chr(0xE000 + code): table.get(chr(0xE000 + code)) for code in _glyphs()}
    assert kinds[chr(0xE008)] == ("head", "black")
    assert kinds[chr(0xE00B)] == ("head", "half")
    assert kinds[chr(0xE015)] == ("dot", "")
    assert kinds[chr(0xE014)] == ("rest", "h")  # thanh dẹt ngồi trên dòng kẻ: lặng trắng
    assert kinds[chr(0xE013)] == ("rest", "q")
    assert kinds[chr(0xE003)] == ("accidental", "flat")
    assert kinds[chr(0xE002)] == ("clef", "G")
    assert kinds[chr(0xE007)] is None  # thanh mảnh nằm ngang (dòng kẻ phụ/gạch nối): không phải ký hiệu cần đọc


def test_text_font_without_note_heads_is_rejected():
    """Font chữ: không có đầu nốt đen (khối đặc một đường viền, dẹt, kín ~78%) nên không phải font nhạc."""
    builder = fontbuilder.FontBuilder(1000, isTTF=True)
    order = [".notdef", "A", "o", "i"]
    builder.setupGlyphOrder(order)
    builder.setupCharacterMap({ord("A"): "A", ord("o"): "o", ord("i"): "i"})
    shapes = {
        "A": [[(0, 0), (250, 700), (500, 0)]],
        "o": [_ellipse(250, 250, 250, 260), _ellipse(250, 250, 120, 150, clockwise=False)],
        "i": [_rect(0, 0, 90, 500)],
    }
    pen_glyphs = {".notdef": ttglyphpen.TTGlyphPen(None).glyph()}
    for name, contours in shapes.items():
        pen = ttglyphpen.TTGlyphPen(None)
        for contour in contours:
            pen.moveTo(contour[0])
            for point in contour[1:]:
                pen.lineTo(point)
            pen.closePath()
        pen_glyphs[name] = pen.glyph()
    builder.setupGlyf(pen_glyphs)
    builder.setupHorizontalMetrics({name: (500, 0) for name in order})
    builder.setupHorizontalHeader(ascent=900, descent=-500)
    builder.setupNameTable({"familyName": "Text", "styleName": "Regular"})
    builder.setupOS2()
    builder.setupPost()
    buffer = io.BytesIO()
    builder.save(buffer)
    assert shape_font.classify_font(buffer.getvalue(), "ttf") == {}


class _FakeDocument:
    def __init__(self, data: bytes) -> None:
        self.data = data

    def extract_font(self, xref):
        return "F", "ttf", "TrueType", self.data


class _FakePage:
    def __init__(self, data: bytes) -> None:
        self.parent = _FakeDocument(data)

    def get_fonts(self, full=False):
        return [(7, "ttf", "TrueType", "ABCDEF+MSTT31938a4864o505053S00", "T1_0", "", 0)]


def test_page_tables_are_keyed_by_font_name_and_survive_broken_fonts():
    tables = shape_font.tables_for_page(_FakePage(_font()))
    assert set(tables) == {"MSTT31938a4864o505053S00"}  # bỏ tiền tố font con như tên font trong lớp chữ
    assert tables["MSTT31938a4864o505053S00"][chr(0xE008)] == ("head", "black")
    assert shape_font.tables_for_page(_FakePage(b"not a font")) == {}  # font hỏng: như không có, không ném lỗi


def test_glyph_indexed_text_is_detected():
    assert _looks_glyph_indexed("\x08\x0c\x09\x0d\x01\x11\x02\x03 " * 5)
    assert not _looks_glyph_indexed("Hang Belem, Chúa giáng sinh " * 3)


def test_page_with_shape_table_is_a_music_page_and_marks_are_classified():
    font = "MSTT31938a4864o505053S00"
    table = {"\x08": ("head", "black"), "\x15": ("dot", ""), "\x02": ("clef", "G")}
    chars = ["\x02"] + ["\x08", "\x15"] * 15 + ["\x09"] * 5  # \x09 (thân nốt) không có trong bảng
    items = [Glyph(font, c, 10.0 + i * 8, 14.0 + i * 8, 100.0, 22.0) for i, c in enumerate(chars)]
    page = PageText(600, 800, [TextSpan(font, "".join(chars), 22.0, 0, 90, 300, 110)], items, shape_codes={font: table})
    assert page.is_music
    kinds = [(m.kind, m.detail) for m in glyphs.classify(page)]
    assert kinds.count(("head", "black")) == 15
    assert kinds.count(("dot", "")) == 15
    assert ("clef", "G") in kinds
    assert len(kinds) == 31  # \x09 bị bỏ, không nhận nhầm theo bảng Sonata


def test_font_without_shape_table_keeps_code_tables():
    page = PageText(600, 800, [], [Glyph("Leland", "\ue0a4", 10, 20, 100, 20)])
    assert [(m.kind, m.detail) for m in glyphs.classify(page)] == [("head", "black")]


def test_time_signature_digits_are_read_from_their_shape():
    """Chữ số nhịp (Encore vẽ bằng glyph của font nhạc) được nhận theo mẫu chữ số đậm có chân."""
    import os

    import matplotlib
    from fontTools.pens.recordingPen import RecordingPen
    from fontTools.ttLib import TTFont

    path = os.path.join(os.path.dirname(matplotlib.__file__), "mpl-data", "fonts", "ttf", "DejaVuSerif-Bold.ttf")
    font = TTFont(path)
    cmap, glyph_set = font.getBestCmap(), font.getGlyphSet()
    for digit in (2, 3, 4, 6, 8):
        pen = RecordingPen()
        glyph_set[cmap[ord(str(digit))]].draw(pen)
        contours = shape_font._flatten(pen.value)
        measured = shape_font._measure(contours)
        height = measured[1][3] - measured[1][1]
        shape, _scale = shape_font._normalise(measured, height / 1.9)  # chữ số nhịp cao gần hai khoảng dòng kẻ
        assert shape_font._digit_value(shape) == digit
