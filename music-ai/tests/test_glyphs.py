"""Ký hiệu nhạc đọc từ PDF vector (app/omr/glyphs.py): phân loại mã font, đặt lên ảnh trang, kiểm lại trên ảnh, đối chiếu
từng ô với kern (review.compare_glyphs) và sửa cao độ theo PDF (pitch_check.fix_from_glyphs).

Trang tổng hợp (tests/synth.py) được coi như ảnh vẽ từ một trang PDF ở 144 dpi (``ZOOM`` = 2 pixel mỗi điểm PDF); ký hiệu
"PDF" là các ký tự font nhạc đặt đúng chỗ các đầu nốt đã vẽ.
"""

from __future__ import annotations

from dataclasses import replace

import cv2
import numpy as np
import pytest

from app.omr import glyphs, merge, pitch_check, review
from app.omr.layout import analyze_layout
from app.omr.preprocess import PreprocessOptions, process_page
from app.omr.vector_pdf import Glyph, PageText
from tests.synth import make_melody_page

ZOOM = 2.0
SPACING = 16  # khoảng dòng kẻ của make_melody_page (pixel ảnh gốc)


def _glyph(char: str, x: float, y: float, font: str = "ABCDEF+Leland", width: float = 20.0) -> Glyph:
    return Glyph(font, char, (x - width / 2) / ZOOM, (x + width / 2) / ZOOM, y / ZOOM, 20.0)


def _kinds(marks):
    return [(m.kind, m.detail) for m in marks]


def test_smufl_and_sonata_codes_are_classified_in_every_encoding():
    page = PageText(
        600,
        800,
        [],
        [
            # MuseScore (SMuFL): đầu nốt đen, chấm dôi, thăng, khóa Sol; ký hiệu khác (dầm, số chỉ nhịp) bỏ qua
            *[Glyph("Leland", c, 10, 16, 100, 20) for c in ("", "", "", "", "")],
            # Sibelius "Opus": byte Sonata hiện ra ở vùng U+F0xx
            *[Glyph("Opus", c, 10, 16, 100, 20) for c in ("", "", "", "")],
            # Sibelius "OpusStd": byte Sonata đọc theo MacRoman ("œ" = 0xCF, "˙" = 0xFA)
            *[Glyph("OpusStd", c, 10, 16, 100, 20) for c in ("œ", "˙", "b", "&")],
            # font Sonata mà thư viện đọc theo Latin-1 ("Ï" = 0xCF)
            *[Glyph("F9", c, 10, 16, 100, 20) for c in ("Ï", "Ï", "w", "?")],
        ],
    )
    assert _kinds(glyphs.classify(page)) == [
        ("head", "black"), ("dot", ""), ("accidental", "sharp"), ("clef", "G"),
        ("head", "black"), ("head", "half"), ("dot", ""), ("rest", ""),
        ("head", "black"), ("head", "half"), ("accidental", "flat"), ("clef", "G"),
        ("head", "black"), ("head", "black"), ("head", "whole"), ("clef", "F"),
    ]  # fmt: skip


def test_sibelius_augmentation_dot_lives_in_the_special_font_in_both_encodings():
    # "Thánh Vịnh 137": OpusStd "." là chấm staccato dưới nốt; chấm dôi là byte 0xAA của OpusSpecialStd, đọc ra "™"
    # (MacRoman) hoặc U+F0AA tùy cách nhúng font
    page = PageText(
        600,
        800,
        [],
        [Glyph("OpusSpecialStd", c, 10, 12, 100, 20) for c in ("\u2122", "\uf0aa", "\u00b0")]
        + [Glyph("OpusStd", "\u2122", 10, 12, 100, 20)],
    )
    assert _kinds(glyphs.classify(page)) == [("dot", ""), ("dot", "")]


def test_chord_symbol_font_is_text_not_music():
    from app.omr.vector_pdf import is_music_font  # noqa: PLC0415

    # tên hợp âm "Bb", "C7" in bằng OpusChordsStd: "B" và "b" là khóa Đô và dấu giáng trong bảng Sonata, "7" là số chỉ nhịp
    assert not is_music_font("ABCDEF+OpusChordsStd", "Bb C7")
    assert is_music_font("OpusStd", "œ") and is_music_font("OpusTextStd", "q")


def _melody(measures=(3, 2), shift_y: float = 0.0):
    """Trang giai điệu tổng hợp + lớp ký hiệu "PDF" tương ứng: đầu nốt, một chấm dôi sau nốt đen ô đầu và một chấm
    staccato trên nốt móc đơn ô đầu (cả hai chấm đều vẽ lên ảnh)."""
    notes: list = []
    gray = make_melody_page(measures=measures, notes=notes)
    marks = [_glyph("" if kind == "black" else "", x, y + shift_y) for _s, _m, kind, x, y, _st in notes]
    first = [n for n in notes if n[0] == 0 and n[1] == 0]
    quarter, eighth = first[1], first[2]
    dot = (quarter[3] + int(1.3 * SPACING), quarter[4] - (SPACING // 2 if quarter[5] % 2 == 0 else 0))
    staccato = (eighth[3], eighth[4] - int(1.5 * SPACING))
    for x, y in (dot, staccato):
        cv2.circle(gray, (x, y), 3, 0, -1)
    marks.append(_glyph("", dot[0], dot[1] + shift_y, width=6))
    marks.append(_glyph("", staccato[0], staccato[1] + shift_y, font="Opus", width=6))  # Sonata: cùng mã chấm dôi
    text = PageText(gray.shape[1] / ZOOM, gray.shape[0] / ZOOM, [], marks)
    result = process_page(gray, PreprocessOptions(source_type="SCAN"), 1)
    layout = analyze_layout(result.image)
    placed = glyphs.to_image(glyphs.classify(text), text, gray.shape, result.transform)
    return notes, layout, glyphs.build_page(placed, layout, result.image)


def test_heads_are_placed_on_their_staff_position_and_measures_are_counted():
    notes, layout, page = _melody()
    assert page is not None and layout.measure_counts == [3, 2]
    assert len(page.heads) == len(notes)
    by_system = {}
    for head in page.heads:
        by_system.setdefault(head.system, []).append(head)
    for system, heads in by_system.items():
        expected = [n[5] for n in sorted((n for n in notes if n[0] == system), key=lambda n: n[3])]
        assert [h.step for h in sorted(heads, key=lambda h: h.x)] == expected

    measures = []
    for index, system in enumerate(layout.systems):
        edges = [system.left] + system.barlines
        measures += [page.measure(index, a, b) for a, b in zip(edges, edges[1:])]
    assert [m["heads"] for m in measures] == [3] * 5
    assert [m["dots"] for m in measures] == [1, 0, 0, 0, 0]  # chấm staccato không phải chấm dôi
    assert measures[0]["staves"][0][0] == 0  # nốt trắng trên dòng kẻ dưới


def test_glyphs_that_do_not_fit_the_image_are_dropped():
    # lệch nửa khoảng dòng kẻ (đọc sai tọa độ/mã font): đầu nốt rơi vào giữa dòng kẻ và khe, không dùng PDF cho trang này
    _notes, _layout, page = _melody(shift_y=SPACING / 4)
    assert page is None


def _kern(*body: str) -> merge.MergeResult:
    width = len(body[0].split("\t"))
    return merge.merge_pages([merge.PageKern(1, "\t".join(["**kern"] * width), list(body))])


def test_measure_is_compared_with_the_pdf_heads_dots_and_pitches():
    result = _kern("*clefG2", "*M3/4", "4e", "4g", "4.b", "8cc", "=")
    piece = review.slice_measures(result)[0]
    same = {"heads": 4, "dots": 1, "staves": [[0, 2, 4, 5]]}
    findings, confirmed = review.compare_glyphs(same, piece, result, set())
    assert findings == [] and confirmed

    findings, confirmed = review.compare_glyphs({"heads": 5, "dots": 0, "staves": [[0, 2, 4, 5, 6]]}, piece, result, set())
    assert not confirmed
    assert [f.reason for f in findings] == [
        "Bản PDF gốc có 5 đầu nốt ở ô này, bản số có 4: có nốt thừa hoặc thiếu",
        "Bản PDF gốc có 0 chấm dôi ở ô này, bản số có 1: kiểm tra trường độ",
    ]
    findings, _ = review.compare_glyphs({"heads": 4, "dots": 1, "staves": [[0, 2, 4, 6]]}, piece, result, set())
    assert [f.reason for f in findings] == ["Cao độ ở ô này khác ký hiệu nhạc trong PDF gốc"]
    # spine có 8va: không so cao độ (cao độ kern khác vị trí ghi trên khuông), vẫn so số nốt
    findings, confirmed = review.compare_glyphs({"heads": 4, "dots": 1, "staves": [[9, 9, 9, 9]]}, piece, result, {0})
    assert findings == [] and not confirmed


def test_pdf_confirmed_measure_drops_melodic_guess_flags():
    # nhảy hai quãng tám rồi quay lại: luật LEAP gắn cờ, nhưng PDF xác nhận đúng từng nốt
    result = _kern("*clefG2", "*M4/4", "4e", "4eee", "4e", "4f", "=", "4e", "4f", "4g", "4a", "=")
    entries = [
        {"measure": 1, "page": 1, "flags": [], "_glyph": {"heads": 4, "dots": 0, "staves": [[0, 14, 0, 1]]}},
        {"measure": 2, "page": 1, "flags": []},
    ]
    plain = review.annotate([{k: v for k, v in e.items() if k != "_glyph"} for e in entries], result)
    assert review.FLAG_LEAP in plain[0]["flags"]
    checked = review.annotate(entries, result)
    assert checked[0]["flags"] == [] and checked[0]["confidence"] == 1.0
    entries[0]["_glyph"]["heads"] = 5
    checked = review.annotate(entries, result)
    assert review.FLAG_PDF in checked[0]["flags"] and checked[0]["confidence"] < review.REVIEW_THRESHOLD


def _token(step: int, duration: str) -> str:
    degree = 30 + step  # khóa Sol: dòng kẻ dưới là Mi4
    letter, octave = "cdefgab"[degree % 7], degree // 7
    return duration + (letter * (octave - 3) if octave >= 4 else letter.upper() * (4 - octave))


def test_pitches_are_fixed_from_the_pdf_heads_measure_by_measure():
    notes, layout, page = _melody(measures=(3, 3))
    assert page is not None
    body = ["*clefG2", "*M4/4"]
    for system in range(2):
        for measure in range(3):
            own = [n for n in notes if n[0] == system and n[1] == measure]
            body += [_token(own[0][5], "2"), _token(own[1][5], "4"), _token(own[2][5], "8"), "="]
    wrong = list(body)
    wrong[2] = _token(notes[0][5] + 7, "2")  # sai quãng tám
    wrong[7] = _token(notes[4][5] + 1, "4")  # sai tên nốt
    fixed, count, reason = pitch_check.fix_from_glyphs(wrong, 1, page.heads, layout)
    assert reason is None and count == 2
    assert fixed == body


def test_pitch_check_uses_pdf_heads_instead_of_the_image():
    notes, layout, page = _melody(measures=(3, 3))
    body = ["*clefG2", "*M4/4"]
    for system in range(2):
        for measure in range(3):
            own = [n for n in notes if n[0] == system and n[1] == measure]
            body += [_token(own[0][5], "2"), _token(own[1][5], "4"), _token(own[2][5], "8"), "="]
    wrong = list(body)
    wrong[3] = _token(notes[1][5] - 1, "4")
    result = merge.merge_pages([merge.PageKern(1, "**kern", wrong)])
    fixed, report = pitch_check.apply(result, {1: layout}, {}, {1: page.heads})
    assert report.fixed == 1 and report.notes == ["Trang 1: sửa cao độ 1 nốt theo ký hiệu nhạc của PDF gốc"]
    notes_only = [line for line in fixed.lines if merge.is_data_line(line)]
    assert notes_only == [line for line in body if merge.is_data_line(line)]


@pytest.mark.parametrize("clef, bottom", [("*clefG2", 30), ("*clefF4", 18), ("*clefC3", 24), ("*clefGv2", 23)])
def test_clef_bottom_line(clef, bottom):
    assert review.clef_bottom(clef) == bottom


def test_each_augmentation_dot_is_attached_to_the_head_on_its_left():
    from app.omr.glyphs import _dots_per_head  # noqa: PLC0415
    from app.omr.pitch_check import Head  # noqa: PLC0415

    il = 10.0
    heads = [Head(system=0, staff=0, x=100, step=7), Head(system=0, staff=0, x=160, step=6),
             Head(system=0, staff=0, x=300, step=7), Head(system=1, staff=0, x=100, step=2)]
    head_y = [50.0, 55.0, 50.0, 400.0]
    anchors = [(0, 230.0, 60.0, False)]  # dấu lặng
    points = [
        (0, 112.0, 50.0),  # sau đầu nốt 1
        (0, 312.0, 50.0), (0, 320.0, 50.0),  # chấm dôi kép của đầu nốt 3
        (0, 240.0, 60.0),  # chấm của dấu lặng: không tính cho đầu nốt nào
    ]
    assert _dots_per_head(heads, head_y, points, anchors, il) == [1, 0, 2, 0]


def test_each_staff_keeps_its_own_line_spacing():
    """PDF vẽ ở 150 dpi: khoảng dòng kẻ lẻ (10,25 px) nên trung vị cả trang (10 hoặc 11) lệch với từng khuông; nốt
    nhiều dòng kẻ phụ phải vẫn đúng vị trí."""
    spacing, tops, width = 10.25, (80, 200, 320, 440), 800
    gray = np.full((560, width), 255, np.uint8)
    for top in tops:
        for line in range(5):
            y = int(round(top + line * spacing))
            gray[y, 40 : width - 40] = 0
    steps = [0, 2, 4, 6, 8, 10, 12, 14]
    heads = []
    for index, step in enumerate(steps):
        x, y = 100 + 60 * index, tops[1] + 4 * spacing - step * spacing / 2
        cv2.ellipse(gray, (x, int(round(y))), (6, 4), 0, 0, 360, 0, -1)
        heads.append(glyphs.Mark(glyphs.HEAD, "black", float(x), float(y)))

    layout = analyze_layout(gray)
    page = glyphs.build_page(heads, layout, gray)
    assert page is not None
    assert [head.step for head in page.heads] == steps


def test_accidentals_printed_in_the_pdf_are_added_and_carried_to_the_end_of_the_measure():
    """Model hay bỏ sót dấu thăng/giáng/bình bất thường; kern ghi cao độ thật nên nốt cùng vị trí sau đó trong ô cũng nhận."""
    notes, layout, page = _melody(measures=(3, 3))
    body = ["*clefG2", "*M4/4"]
    for system in range(2):
        for measure in range(3):
            own = [n for n in notes if n[0] == system and n[1] == measure]
            second = own[0] if (system, measure) == (0, 0) else own[1]
            body += [_token(own[0][5], "2"), _token(second[5], "4"), _token(own[2][5], "8"), "="]
    heads = [replace(h) for h in page.heads]
    first = sorted((h for h in heads if h.system == 0), key=lambda h: h.x)[:3]
    first[1].step = first[0].step  # hai nốt đầu ô cùng cao độ
    first[0].alter = "#"
    fixed, count, reason = pitch_check.fix_from_glyphs(body, 1, heads, layout)
    assert reason is None and count == 2
    assert fixed[2:4] == [body[2] + "#", body[3] + "#"]
    assert fixed[4:] == body[4:]


def test_accidental_glyph_is_attached_to_the_head_on_its_right():
    notes: list = []
    gray = make_melody_page(measures=(3, 2), notes=notes)
    heads = [glyphs.Mark(glyphs.HEAD, kind, float(x), float(y)) for _s, _m, kind, x, y, _st in notes]
    target = heads[3]
    sharp = glyphs.Mark(glyphs.ACCIDENTAL, "sharp", target.x - 1.2 * SPACING, target.y)
    page = glyphs.build_page(heads + [sharp], analyze_layout(gray), gray)
    assert page is not None
    assert [h.alter for h in page.heads] == ["", "", "", "#"] + [""] * (len(heads) - 4)


def test_pages_after_the_first_keep_the_clef_of_the_previous_page():
    """Kern đã ghép chỉ ghi khóa ở đầu bài; trang sau vẫn phải được sửa cao độ theo đầu nốt PDF."""
    notes, layout, page = _melody(measures=(3, 3))
    body = []
    for system in range(2):
        for measure in range(3):
            own = [n for n in notes if n[0] == system and n[1] == measure]
            body += [_token(own[0][5], "2"), _token(own[1][5], "4"), _token(own[2][5], "8"), "="]
    wrong = list(body)
    wrong[1] = _token(notes[1][5] - 1, "4")
    header = ["**kern", "*clefG2", "*M4/4"]
    pages = [merge.clean_page(n, "\n".join([*header, *lines, "*-"]))[0] for n, lines in ((1, body), (2, wrong))]
    result = merge.merge_pages(pages)
    assert sum(line.startswith("*clef") for line in result.lines) == 1
    fixed, report = pitch_check.apply(result, {1: layout, 2: layout}, {}, {1: page.heads, 2: page.heads})
    assert report.fixed == 1
    second = [line for line, number in zip(fixed.lines, fixed.line_pages) if number == 2 and merge.is_data_line(line)]
    assert second == [line for line in body if merge.is_data_line(line)]
    assert sum(line.startswith("*clef") for line in fixed.lines) == 1  # không chèn thêm dòng khóa vào kern
