"""Đọc thẳng bản nhạc từ PDF vector (:mod:`app.omr.score_reader`), trên trang dựng từ ký tự và nét vẽ."""

from fractions import Fraction

import numpy as np
import pytest

from app.convert import navigation
from app.convert.kern import kern_file_to_musicxml_file
from app.omr import score_kern, score_reader, vector_score
from app.omr.vector_pdf import Glyph, PageText, Shape, TextSpan

IL = 6.0
TOPS = (100.0, 160.0)  # khuông Sol, khuông Fa
LEFT, RIGHT = 40.0, 560.0
HEAD_W = 1.25 * IL
BLACK, HALF, WHOLE, FLAG, DOT = 0xE0A4, 0xE0A3, 0xE0A2, 0xE240, 0xE1E7
G_CLEF, F_CLEF, SHARP, SEGNO, CODA, REPEAT_DOT = 0xE050, 0xE062, 0xE262, 0xE047, 0xE048, 0xE044
QUARTER_REST, HALF_REST, WHOLE_REST = 0xE4E5, 0xE4E4, 0xE4E3


class Page:
    """Một hệ piano hai khuông; ``step`` là vị trí theo nửa khoảng dòng kẻ, 0 = dòng dưới cùng."""

    def __init__(self, bars=(300.0, RIGHT), time=(4, 4)):
        self.glyphs, self.shapes, self.spans = [], [], []
        for top in TOPS:
            for line in range(5):
                self.line(LEFT, top + line * IL, RIGHT, top + line * IL, 0.6)
        self.line(LEFT, TOPS[0], LEFT, TOPS[1] + 4 * IL, 0.6)
        for x in bars:
            self.line(x, TOPS[0], x, TOPS[1] + 4 * IL, 1.0)
        self.glyph(G_CLEF, LEFT + 2, self.y(0, 2))
        self.glyph(F_CLEF, LEFT + 2, self.y(1, 6))
        for staff in (0, 1):
            self.glyph(0xE080 + time[0], LEFT + 22, self.y(staff, 6))
            self.glyph(0xE080 + time[1], LEFT + 22, self.y(staff, 2))

    @staticmethod
    def y(staff, step):
        return TOPS[staff] + 4 * IL - step * IL / 2

    def line(self, x0, y0, x1, y1, width):
        self.shapes.append(Shape("line", ((x0, y0), (x1, y1)), width))

    def glyph(self, code, x, y, size=22.0, font="Leland"):
        self.glyphs.append(Glyph(font, chr(code), x, x + HEAD_W, y, size))

    def text(self, text, x, y, size=10.0):
        self.spans.append(TextSpan("Edwin", text, size, x - 3, y - 6, x + 3, y + 2))

    def note(self, staff, x, step, code=BLACK, up=True, stem=True, to_y=None):
        """Đầu nốt ở mép trái ``x``; trả ``(x đuôi, y đầu đuôi)``."""
        y = self.y(staff, step)
        self.glyph(code, x, y)
        if not stem or code == WHOLE:
            return None
        sx = x + HEAD_W - 0.2 if up else x + 0.2
        tip = to_y if to_y is not None else y - 3.5 * IL if up else y + 3.5 * IL
        self.line(sx, min(y, tip), sx, max(y, tip), 0.6)
        return sx, tip

    def beam(self, start, end):
        (x0, y0), (x1, y1) = start, end
        half = 1.5
        self.shapes.append(Shape("poly", ((x0, y0 - half), (x1, y1 - half), (x1, y1 + half), (x0, y0 + half))))

    def eighths(self, staff, xs, steps, up=True):
        """Nhóm móc đơn chung một gạch nối nằm ngang."""
        ys = [self.y(staff, s) for s in steps]
        tip = min(ys) - 3.5 * IL if up else max(ys) + 3.5 * IL
        stems = [self.note(staff, x, s, up=up, to_y=tip) for x, s in zip(xs, steps)]
        self.beam(stems[0], stems[-1])

    def whole_rest(self, staff, x):
        self.glyph(WHOLE_REST, x, self.y(staff, 6))

    def build(self):
        return PageText(600.0, 800.0, self.spans, self.glyphs, 0.0, self.shapes)


def read(page):
    return score_reader.read_score([(1, page.build())])


def durations(events):
    return [e.duration for e in events]


def pitches(events):
    return [tuple("cdefgab"[n.degree % 7] + str(n.degree // 7) for n in e.notes) for e in events]


def two_bar_page():
    page = Page()
    page.eighths(0, [90, 115, 140, 165], [2, 3, 4, 5])
    page.note(0, 200, 4, HALF)
    page.note(1, 90, 3, WHOLE)
    page.note(0, 320, 2, WHOLE)
    page.whole_rest(1, 420)
    return page


def test_beams_give_eighths_and_clef_gives_pitch():
    score = read(two_bar_page())
    assert score.staff_count == 2 and len(score.measures) == 2
    upper, lower = score.measures[0].staves
    assert durations(upper[0]) == [Fraction(1, 8)] * 4 + [Fraction(1, 2)]
    assert pitches(upper[0])[:4] == [("g4",), ("a4",), ("b4",), ("c5",)]
    assert pitches(lower[0]) == [("c3",)]
    assert score.measures[1].staves[1][0][0].full_measure


def test_measure_that_does_not_add_up_is_rejected():
    page = Page(bars=(RIGHT,))
    page.note(0, 100, 2, HALF)  # khuông trên chỉ có nửa ô, khuông dưới đủ ô
    page.note(1, 100, 3, WHOLE)
    with pytest.raises(score_reader.Unsupported):
        read(page)


def test_digit_above_a_beam_makes_a_triplet():
    page = Page(bars=(RIGHT,))
    page.note(0, 100, 2, HALF)
    page.note(0, 220, 2)
    page.eighths(0, [320, 345, 370], [4, 5, 6])
    page.text("3", 348, page.y(0, 4) - 28)
    page.note(1, 100, 3, WHOLE)
    upper = read(page).measures[0].staves[0][0]
    assert durations(upper)[-3:] == [Fraction(1, 12)] * 3


def test_beam_across_staves_stays_in_one_voice():
    """Tay trái chạy lên khuông trên trong cùng một nhóm gạch nối: cả nhóm thuộc khuông dưới."""
    page = Page(bars=(RIGHT,))
    beam_y = TOPS[0] + 6 * IL  # gạch nối nằm giữa hai khuông
    stems = []
    for k, (x, staff, step) in enumerate([(100, 1, 1), (125, 1, 3), (150, 1, 5), (175, 1, 7)]):
        stems.append(page.note(staff, x, step, up=True, to_y=beam_y))
    for x, step in [(200, 3), (225, 4), (250, 5), (275, 6)]:
        stems.append(page.note(0, x, step, up=False, to_y=beam_y))
    page.beam(stems[0], stems[-1])
    page.note(0, 101, 9, WHOLE)
    upper, lower = read(page).measures[0].staves
    assert durations(upper[0]) == [Fraction(1)]
    assert durations(lower[0]) == [Fraction(1, 8)] * 8


def test_sibelius_dot_and_printed_accidental():
    page = Page(bars=(RIGHT,))
    page.glyph(SHARP, 90, page.y(0, 1))
    page.note(0, 100, 1, HALF)
    page.glyph(0xF0AA, 111, page.y(0, 1), font="OpusSpecial")
    page.note(0, 300, 1)
    page.note(1, 100, 3, WHOLE)
    upper = read(page).measures[0].staves[0][0]
    assert durations(upper) == [Fraction(3, 4), Fraction(1, 4)]
    assert [n.alter for e in upper for n in e.notes] == [1, 1]  # dấu thăng giữ tới hết ô


def test_tie_repeat_volta_and_marks_reach_musicxml(tmp_path):
    page = two_bar_page()
    tied_y = page.y(0, 4) + 4
    page.shapes.append(Shape("curve", ((204.0, tied_y), (240.0, tied_y))))  # không có nốt cuối: không phải dấu nối
    for y in (page.y(0, 3), page.y(0, 5)):
        page.glyph(REPEAT_DOT, 292, y)
    page.glyph(SEGNO, 90, TOPS[0] - 20)
    page.text("To Coda", 420, TOPS[0] - 12)
    page.line(305, TOPS[0] - 30, 450, TOPS[0] - 30, 0.6)
    page.text("1.", 310, TOPS[0] - 24)
    score = read(page)
    assert score.measures[0].repeat_end and score.measures[1].ending == "1"

    kern, _lines, _pages = score_kern.write(score, 60)
    assert ":|!" in kern and navigation.VECTOR_MARK in kern
    (tmp_path / "a.krn").write_text(kern, encoding="utf-8")
    result = kern_file_to_musicxml_file(tmp_path / "a.krn", tmp_path / "a.musicxml", 60)
    xml = (tmp_path / "a.musicxml").read_text(encoding="utf-8")
    assert result.measure_count == 2
    for expected in ("<segno", "To Coda", '<ending number="1" type="start"', 'direction="backward"'):
        assert expected in xml, expected


def test_eighth_and_two_sixteenths_keep_one_beam_group(tmp_path):
    page = Page(bars=(RIGHT,))
    y = page.y(0, 4) - 3.5 * IL
    stems = [page.note(0, x, 4, to_y=y) for x in (100, 130, 150)]
    page.beam(stems[0], stems[2])
    page.beam((stems[1][0], y + 5), (stems[2][0], y + 5))
    page.note(0, 200, 4)
    page.note(0, 300, 4, HALF)
    page.note(1, 100, 3, WHOLE)
    kern, _lines, _pages = score_kern.write(read(page))
    (tmp_path / "b.krn").write_text(kern, encoding="utf-8")
    kern_file_to_musicxml_file(tmp_path / "b.krn", tmp_path / "b.musicxml", 60)
    from music21 import converter

    part = converter.parse(str(tmp_path / "b.musicxml"))
    beams = [[b.type for b in n.beams.beamsList] for n in part.flatten().notes if n.duration.quarterLength <= 0.5]
    assert beams == [["start"], ["continue", "start"], ["stop", "stop"]]


def test_vector_score_builds_measure_boxes():
    frame = vector_score.PageFrame(two_bar_page().build(), (800, 600), number=1,
                                   transform=np.array([[1.0, 0, 0], [0, 1.0, 0]]))
    reading = vector_score.read({1: frame}, 72)
    assert [m["measure"] for m in reading.measures] == [1, 2]
    x0, y0, x1, y1 = reading.measures[0]["box"]
    assert (x0, x1) == (40, 300) and y0 < TOPS[0] and y1 > TOPS[1] + 4 * IL
    assert "*MM72" in reading.text and reading.result.line_pages[0] == 1


def test_page_dropped_by_preprocessing_falls_back_to_model():
    assert vector_score.read({1: vector_score.PageFrame(two_bar_page().build(), (800, 600))}, None) is None


def test_melody_only_page_after_two_staff_page_is_padded_with_rests():
    # "Thánh Vịnh 137" (Sibelius): điệp khúc hai bè rồi phần câu xướng chỉ còn khuông giai điệu. PDF thường (không phải font
    # nhận theo hình dạng) cũng phải đọc được: khuông vắng mặt thành dấu lặng cả ô, như đường model
    first = Page(bars=(RIGHT,))
    first.note(0, 100, 4, WHOLE)
    first.note(1, 100, 3, WHOLE)
    second = Page(bars=(RIGHT,))
    second.shapes = [s for s in second.shapes if min(p[1] for p in s.points) < TOPS[1] - IL]  # bỏ khuông Fa
    second.shapes.append(Shape("line", ((RIGHT, TOPS[0]), (RIGHT, TOPS[0] + 4 * IL)), 1.0))
    second.glyphs = [g for g in second.glyphs if g.y < TOPS[1] - IL]
    second.note(0, 100, 6, WHOLE)
    score = score_reader.read_score([(1, first.build()), (2, second.build())])
    assert len(score.measures) == 2 and score.staff_count == 2
    melody, padded = score.measures[1].staves
    assert melody[0][0].notes and not melody[0][0].rest
    assert padded[0][0].full_measure and padded[0][0].rest
