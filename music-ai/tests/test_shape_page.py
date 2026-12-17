"""Chuẩn hóa trang PDF font hình dạng (Encore in qua Adobe PS) cho bộ đọc cả bản (app/omr/shape_page.py).

Trang giả dựng như file thật: dòng kẻ là các đoạn năm dòng nối đuôi, thân nốt và vạch nhịp là các mẩu glyph xếp chồng, gốc khóa
ở dòng kẻ dưới cùng. Đơn vị font 1000/cỡ chữ, một khoảng dòng kẻ = 256 đơn vị."""

from __future__ import annotations

from fractions import Fraction

from app.omr import score_kern, score_reader, shape_page
from app.omr.shape_font import FontGeometry, GlyphInfo
from app.omr.vector_pdf import Glyph, PageText

FONT = "MSTT31938a4864o505053S00"
SIZE = 21.6
UNIT = 256.0
IL = UNIT * SIZE / 1000.0  # khoảng dòng kẻ, điểm PDF
LEFT = 40.0
CHUNK = 1006.0 * SIZE / 1000.0

GEOMETRY = FontGeometry(1000.0, UNIT, {
    "\x01": GlyphInfo("staff", "", (0, -9, 1006, 1017), parts=tuple((0, y - 9, 1006, y + 9) for y in (0, 252, 504, 756, 1008))),
    "\x02": GlyphInfo("clef", "G", (0, -401, 608, 1404)),
    "\x04": GlyphInfo("digit", "2", (0, -241, 370, 242)),
    "\x05": GlyphInfo("digit", "4", (0, -241, 376, 240)),
    "\x08": GlyphInfo("head", "black", (0, -128, 298, 128)),
    "\x09": GlyphInfo("stem", "up", (281, -1, 299, 259)),
    "\x0d": GlyphInfo("stem", "down", (0, -259, 18, 0)),
    "\x0a": GlyphInfo("flag", "up", (281, 125, 544, 874), flags=1),
    "\x11": GlyphInfo("bar", "", (0, -9, 25, 1008)),
    "\x13": GlyphInfo("rest", "q", (0, -355, 250, 400)),
    "\x07": GlyphInfo("rest", "8", (0, -384, 260, 78)),
})


class Page:
    def __init__(self, measures: int = 2, width: float = 3.5):
        self.glyphs: list[Glyph] = []
        self.bottom = 140.0
        self.right = LEFT + CHUNK * int(width * measures + 2)
        x = LEFT
        while x < self.right - 0.1:
            self.put("\x01", x, self.bottom)
            x += CHUNK
        self.right = x
        self.put("\x02", LEFT + 2, self.bottom)
        self.put("\x04", LEFT + 20, self.bottom - 3 * IL)
        self.put("\x05", LEFT + 20, self.bottom - IL)

    def put(self, char: str, x: float, y: float, size: float = SIZE) -> None:
        self.glyphs.append(Glyph(FONT, char, x, x + 10.0, y, size))

    def y(self, step: int) -> float:
        return self.bottom - step * IL / 2

    def note(self, x: float, step: int, up: bool = True, flag: bool = False) -> None:
        """Nốt đen (thân bốn mẩu xếp chồng) hoặc móc đơn có đuôi rời."""
        y = self.y(step)
        self.put("\x08", x, y)
        for k in range(4):
            if up:
                self.put("\x09", x, y - k * 259 * SIZE / 1000.0)
            else:
                self.put("\x0d", x, y + k * 259 * SIZE / 1000.0)
        if flag and up:
            self.put("\x0a", x, y - 3.5 * IL + 0.49 * IL)

    def bar(self, x: float) -> None:
        self.put("\x11", x, self.bottom)

    def page(self) -> PageText:
        return PageText(612.0, 792.0, [], self.glyphs, shape_geometry={FONT: GEOMETRY}, shape_codes={FONT: {}})


def test_normalise_rebuilds_staff_lines_stems_and_barlines():
    page = Page()
    page.note(100, 4)
    page.bar(160)
    page.bar(page.right - 1)
    out = shape_page.normalise(page.page())
    assert out is not None and out.lenient and not out.shape_geometry
    staves = score_reader._find_staves(out.shapes, out.width)
    assert len(staves) == 1 and abs(staves[0].bottom - page.bottom) < 0.5 and abs(staves[0].il - IL) < 0.1
    _h, vertical, _b = score_reader._segments(out.shapes, staves[0].il)
    stems = [v for v in vertical if v.y1 - v.y0 > 3 * IL and v.y1 < page.bottom + 1 and v.x0 > 100]
    assert any(abs(v.y1 - page.y(4)) < 0.6 for v in stems)  # bốn mẩu thân nối thành một nét dài từ đầu nốt
    clef = next(g for g in out.glyphs if g.char == "\ue050")
    assert abs(clef.y - (page.bottom - IL)) < 0.01  # gốc khóa Sol dời lên dòng 2


def test_whole_score_reads_from_shape_font_page():
    page = Page()
    page.note(100, 4)  # đô (khóa Sol: dòng dưới là mi, bậc 4 = si? -> tính theo bậc)
    page.note(130, 6)
    page.bar(165)
    page.note(185, 2)
    page.put("\x13", 215, page.y(4))  # lặng đen
    page.bar(page.right - 1)
    score = score_reader.read_score([(1, shape_page.normalise(page.page()))])
    assert len(score.measures) == 2
    assert all(m.time == (2, 4) for m in score.measures)
    first = [e for voice in score.measures[0].staves[0] for e in voice]
    assert [e.duration for e in first] == [Fraction(1, 4), Fraction(1, 4)]
    second = [e for voice in score.measures[1].staves[0] for e in voice]
    assert [e.rest for e in second] == [False, True]
    text, _lines, _pages = score_kern.write(score, None)
    assert "*M2/4" in text and "*clefG2" in text


def test_single_staff_short_measure_is_left_to_the_pickup_rule():
    """Một khuông thiếu phách không có khuông nào khác đủ ô: có thể là ô lấy đà, không bù dấu lặng ẩn."""
    page = Page()
    page.note(100, 4)
    page.put("\x07", 130, page.y(4))  # 3/8
    page.bar(165)
    page.note(185, 2)
    page.note(215, 2)
    page.bar(page.right - 1)
    score = score_reader.read_score([(1, shape_page.normalise(page.page()))])
    assert not any(m.padded for m in score.measures)


def test_page_without_shape_fonts_is_left_alone():
    assert shape_page.normalise(PageText(612.0, 792.0, [], [])) is None


def test_curve_halves_are_joined_into_one_curve():
    """Encore vẽ một dấu nối thành hai nửa gặp nhau ở đỉnh (mỗi đường viền một bộ)."""
    from app.omr.vector_pdf import Shape

    halves = [
        Shape("curve", ((100.0, 178.0), (130.0, 171.7)), 0.1),
        Shape("curve", ((130.0, 171.7), (160.0, 178.0)), 0.1),
        Shape("curve", ((100.0, 178.0), (130.0, 172.6)), 0.1),
        Shape("curve", ((130.0, 172.6), (160.0, 178.0)), 0.1),
        Shape("line", ((0.0, 0.0), (10.0, 0.0)), 0.5),
    ]
    joined = shape_page._join_curves(halves)
    curves = [s for s in joined if s.kind == "curve"]
    assert len(curves) == 2 and all(c.points == ((100.0, 178.0), (160.0, 178.0)) for c in curves)
    assert sum(1 for s in joined if s.kind == "line") == 1


def test_dot_straight_above_a_head_becomes_staccato():
    head = Glyph(FONT, "\ue0a4", 100.0, 106.4, 130.0, SIZE)
    above = Glyph(FONT, "\ue1e7", 102.0, 104.0, 130.0 - 2 * IL, SIZE)  # thẳng trên đầu nốt: staccato
    after = Glyph(FONT, "\ue1e7", 109.0, 111.0, 130.0, SIZE)  # bên phải cùng độ cao: chấm dôi
    page = PageText(612.0, 792.0, [], [], shape_geometry={FONT: GEOMETRY})
    out = shape_page._staccato_dots([head, above, after], page)
    assert [g.char for g in out] == ["\ue0a4", "\ue4a2", "\ue1e7"]


def test_trailing_grace_notes_are_kept_at_measure_end():
    from app.omr import score_kern
    from app.omr.score_reader import Event, Note

    main = Event(0, 10.0, Fraction(1, 2), notes=[Note(degree=33)])
    grace = Event(0, 40.0, Fraction(1, 16), notes=[Note(degree=35)], grace=True)
    main.onset = Fraction(0)
    cells = score_kern._voice_cells([main, grace], Fraction(1, 2), Fraction(1, 2))
    assert any("q" in text for _onset, _order, text in cells)  # trước đây nốt hoa mỹ cuối ô bị bỏ mất


def test_shared_rest_is_copied_to_the_other_voice():
    from app.omr.score_reader import Event, Note, _SystemReader

    reader = _SystemReader.__new__(_SystemReader)
    reader.il = IL
    rest = Event(0, 50.0, Fraction(1, 8))
    upper = [Event(0, 10.0, Fraction(1, 4), notes=[Note(degree=33)]), rest,
             Event(0, 80.0, Fraction(1, 8), notes=[Note(degree=33)])]
    lower = [Event(0, 10.0, Fraction(1, 4), notes=[Note(degree=28)]),
             Event(0, 80.0, Fraction(1, 8), notes=[Note(degree=28)])]
    shared = reader.share_rests(upper, lower, Fraction(1, 8))
    assert shared is not None and len(shared) == 1 and shared[0].rest and shared[0] is not rest
    assert reader.share_rests(upper, lower, Fraction(1, 4)) is None
