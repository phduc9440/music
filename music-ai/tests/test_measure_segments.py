"""Ô vắt qua hai hệ và hệ một khuông của trang hỗn hợp: PageLayout.measure_segments, pitch_check.staff_columns và các
bước dùng chúng (sửa cao độ theo PDF, kiểm dấu nối, bản đồ ô nhịp, bằng chứng ký hiệu PDF)."""

from __future__ import annotations

import pytest

from app.omr import glyphs, measure_map, merge, pitch_check, tie_check
from app.omr.layout import PageLayout, Staff, System
from app.omr.pitch_check import Head, staff_columns
from tests.kern_samples import kern
from tests.test_glyphs import _melody, _token
from tests.test_tie_check import BASS, IL, MEASURE, TREBLE, _lines


def _staff(top: int, left: int = 30, right: int = 600) -> Staff:
    return Staff(top=top, bottom=top + 32, left=left, right=right, lines=5, role="PIANO")


def _page(*systems: System, confident: bool = True) -> PageLayout:
    return PageLayout(width=1050, height=1485, interline=IL, systems=list(systems), confident=confident)


# ====================================================================== measure_segments


def test_closed_systems_give_one_segment_per_measure():
    layout = _page(System([_staff(100)], barlines=[300, 600], measures=2, bars_closed=True),
                   System([_staff(300)], barlines=[600], measures=1, bars_closed=True))
    assert layout.measure_segments() == [[(0, 30.0, 300.0)], [(0, 300.0, 600.0)], [(1, 30.0, 600.0)]]
    assert layout.measure_segments(3) == layout.measure_segments()
    assert layout.measure_segments(2) is None


def test_open_system_is_either_a_missing_final_barline_or_a_measure_across_two_systems():
    layout = _page(System([_staff(100)], barlines=[300], measures=2, bars_closed=False),
                   System([_staff(300)], barlines=[200, 600], measures=2, bars_closed=True))
    assert layout.measure_segments() is None  # không biết số ô thì không đoán
    separate = layout.measure_segments(4)
    assert separate == [[(0, 30.0, 300.0)], [(0, 300.0, 601.0)], [(1, 30.0, 200.0)], [(1, 200.0, 600.0)]]
    joined = layout.measure_segments(3)
    assert joined == [[(0, 30.0, 300.0)], [(0, 300.0, 601.0), (1, 30.0, 200.0)], [(1, 200.0, 600.0)]]
    assert layout.measure_segments(5) is None


def test_untrusted_or_uncounted_layout_has_no_segments():
    open_page = _page(System([_staff(100)], barlines=[600], measures=1, bars_closed=True), confident=False)
    assert open_page.measure_segments(1) is None
    uncounted = _page(System([_staff(100)]))
    assert uncounted.measure_segments(1) is None


# ====================================================================== staff_columns


@pytest.mark.parametrize(
    ("staves", "spines", "filled", "expected"),
    [
        (2, 2, [True, True], [1, 0]),  # hệ đủ khuông: khuông trên là spine phải
        (1, 2, [False, True], [1]),  # giai điệu của phần lời, độn khuông dấu lặng ở dưới
        (1, 2, [True, False], [0]),  # bè trầm khóa Fa, độn khuông ở trên
        (1, 2, [False, False], [1]),  # ô trống: mặc định khuông trên
        (1, 2, [True, True], None),  # kern có nốt ở cả hai spine mà ảnh chỉ một khuông
        (3, 2, [True, True], None),
    ],
)
def test_staff_columns(staves, spines, filled, expected):
    assert staff_columns(staves, spines, filled) == expected


# ====================================================================== sửa cao độ theo PDF


def _pdf_body(notes, joined: bool) -> list[str]:
    """Kern 1 khuông của trang 2 hệ x 3 ô; ``joined``: ô cuối hệ 1 và ô đầu hệ 2 là một ô (bản in xuống dòng giữa ô)."""
    body = ["*clefG2", "*M4/4"]
    for system in range(2):
        for measure in range(3):
            own = [n for n in notes if n[0] == system and n[1] == measure]
            body += [_token(own[0][5], "2"), _token(own[1][5], "4"), _token(own[2][5], "8")]
            if not (joined and system == 0 and measure == 2):
                body.append("=")
    return body


def _open_first_system(layout: PageLayout) -> None:
    first = layout.systems[0]
    first.barlines = [b for b in first.barlines if first.right - b > 2 * layout.interline]
    first.bars_closed = False


def test_pdf_pitches_are_fixed_on_a_page_whose_first_system_has_no_final_barline():
    notes, layout, page = _melody(measures=(3, 3))
    assert page is not None
    _open_first_system(layout)
    body = _pdf_body(notes, joined=False)
    wrong = list(body)
    wrong[2] = _token(notes[0][5] + 7, "2")
    fixed, count, reason = pitch_check.fix_from_glyphs(wrong, 1, page.heads, layout)
    assert reason is None and count == 1 and fixed == body


def test_pdf_pitches_are_fixed_in_a_measure_printed_across_two_systems():
    notes, layout, page = _melody(measures=(3, 3))
    _open_first_system(layout)
    body = _pdf_body(notes, joined=True)
    assert sum(1 for line in body if line == "=") == 5
    second_part = [n for n in notes if n[0] == 1 and n[1] == 0]
    wrong = list(body)
    index = 2 + 4 + 4 + 3 + 1  # hai dòng đầu, ô 1 và ô 2 (3 nốt + vạch), 3 nốt cuối hệ 1, rồi nốt thứ hai của hệ 2
    assert body[index] == _token(second_part[1][5], "4")
    wrong[index] = _token(second_part[1][5] + 1, "4")
    fixed, count, reason = pitch_check.fix_from_glyphs(wrong, 1, page.heads, layout)
    assert reason is None and count == 1 and fixed == body


def test_pdf_check_explains_a_count_that_matches_no_reading():
    notes, layout, page = _melody(measures=(3, 3))
    body = _pdf_body(notes, joined=False)[:-4]  # thiếu ô cuối
    _fixed, count, reason = pitch_check.fix_from_glyphs(body, 1, page.heads, layout)
    assert count == 0 and "khác số ô kern (5)" in reason


# ====================================================================== dấu nối / dấu luyến


def _split_heads(treble, bass, first: int) -> list[Head]:
    """Đầu nốt của ô MEASURE in vắt qua hai hệ: ``first`` thời điểm đầu ở cuối hệ 1, phần còn lại ở đầu hệ 2."""
    heads = []
    for staff, onsets in ((0, treble), (1, bass)):
        for k, steps in enumerate(onsets):
            system, x = (0, 400.0 + 40 * k) if k < first else (1, 60.0 + 60 * (k - first))
            heads += [Head(system=system, staff=staff, x=x, step=s) for s in steps]
    return heads


def test_tie_check_reads_a_measure_printed_across_two_systems():
    layout = _page(System([_staff(100), _staff(200)], barlines=[], measures=1, bars_closed=False),
                   System([_staff(400), _staff(500)], barlines=[600], measures=1, bars_closed=True))
    lines = _lines(MEASURE)
    out, report = tie_check.fix_page(lines, 2, _split_heads(TREBLE, BASS, first=4), layout)
    assert report.slurs == 2
    assert any(line.startswith("8G)J\t.\t8e-) 8b-J") for line in out)


def test_tie_check_reads_the_single_staff_system_of_a_mixed_page():
    melody_only = kern(
        "**kern|**kern",
        "*clefF4|*clefG2",
        "*k[b-e-]|*k[b-e-]",
        "*M4/4|*M4/4",
        "=1|=1",
        "1r|8e- 8gL",
        ".|8g 8b-J",
        ".|8g 8b-L",
        ".|8g 8b-J",
        ".|8f[ 8aL",
        ".|8f] 8b-J",
        ".|8f 8aL",
        ".|8e- 8gJ",
        "==|==",
        "*-|*-",
    )
    lines = _lines(melody_only)
    layout = _page(System([_staff(100)], barlines=[600], measures=1, bars_closed=True))
    heads = [Head(system=0, staff=0, x=60.0 + 60 * k, step=s) for k, steps in enumerate(TREBLE) for s in steps]
    out, report = tie_check.fix_page(lines, 2, heads, layout)
    assert report.slurs == 1
    assert any(line == ".\t8e-) 8b-J" for line in out)


# ====================================================================== bản đồ ô nhịp + bằng chứng PDF


def test_measure_map_places_a_measure_across_two_systems_and_pools_its_pdf_evidence():
    layout = _page(System([_staff(100)], barlines=[300], measures=2, bars_closed=False),
                   System([_staff(300)], barlines=[200, 600], measures=2, bars_closed=True))
    text = kern("**kern", "*clefG2", "*M2/4", "2c", "=1", "4d", "4e", "=2", "2f", "=3", "*-")
    page = merge.clean_page(1, text)[0]
    merged = merge.merge_pages([page])
    entries, _check = measure_map.build(merged, [page], {1: layout}, {})
    assert [e["system"] for e in entries] == [1, 1, 2]
    assert all(e.get("_exact") for e in entries) and all(not e["flags"] for e in entries)
    assert entries[1]["box"][0] == 300 and entries[1]["_segments"] == [[0.0, 300.0, 601.0], [1.0, 30.0, 200.0]]

    pdf = glyphs.GlyphPage(
        heads=[Head(0, 0, 100.0, 0), Head(0, 0, 400.0, 1), Head(1, 0, 100.0, 2), Head(1, 0, 400.0, 3)],
        dots=[(1, 120.0)],
        system_staves=[1, 1],
    )
    assert glyphs.attach(entries, {1: pdf}, {1: layout}) == 3
    assert entries[1]["_glyph"] == {"heads": 2, "distinct": 2, "dots": 1, "staves": [[1, 2]]}
    assert entries[2]["_glyph"] == {"heads": 1, "distinct": 1, "dots": 0, "staves": [[3]]}


def test_pdf_evidence_is_not_pooled_across_systems_with_different_staff_counts():
    assert glyphs.combine([{"heads": 1, "dots": 0, "staves": [[0]]}, {"heads": 1, "dots": 0, "staves": [[0], [2]]}]) is None
    assert glyphs.combine([]) is None
