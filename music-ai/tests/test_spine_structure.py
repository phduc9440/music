"""Sửa cấu trúc spine của kern do model sinh (merge.repair_spine_structure): kern hỏng cấu trúc làm music21 báo "Could not
determine spineType" và cả job thất bại; sau khi sửa job ra bản có cảnh báo."""

from __future__ import annotations

from app.omr import kern_check, merge

TAB = "\t"


def _lines(*rows: str) -> list[str]:
    return [row.replace(" | ", TAB) for row in rows]


def test_valid_structure_is_untouched():
    rows = _lines(
        "*clefG2 | *clefG2", "*k[b-] | *k[b-]", "*M2/4 | *M2/4",
        "4c | 4e", "4d | 4f", "=1 | =1",
        "* | *^", "4c | 4e | 4g", "=2 | =2 | =2", "* | *v | *v",
        "2c | 2e", "== | ==",
    )
    fixed, count = merge.repair_spine_structure(rows, 2)
    assert count == 0
    assert fixed == rows


def test_lone_join_is_neutralised_and_widths_are_aligned():
    rows = _lines(
        "*clefG2 | *clefG2",
        "* | *v",  # gộp khi chưa từng tách
        "4c | 4e",
        "4d",  # thiếu cột
        "4e | 4g | 4b",  # thừa cột
        "=1 | =1",
    )
    fixed, count = merge.repair_spine_structure(rows, 2)
    assert count == 3
    assert fixed[1] == "*" + TAB + "*"
    assert fixed[3] == "4d" + TAB + "."
    assert fixed[4] == "4e" + TAB + "4g"
    assert all(len(line.split(TAB)) == 2 for line in fixed)


def test_barline_is_repeated_when_a_column_is_missing():
    fixed, _ = merge.repair_spine_structure(_lines("4c | 4e", "=3"), 2)
    assert fixed[1] == "=3" + TAB + "=3"


def test_invented_interpretations_are_dropped_but_known_ones_kept():
    rows = _lines("*stria6 | *", "*clefTAB5 | *clefG2", "*clefX | *Ivox", "*k[b-] | *M4/4", "4c | 4e")
    fixed, _ = merge.repair_spine_structure(rows, 2)
    assert fixed[0] == "*" + TAB + "*"
    assert fixed[1] == "*" + TAB + "*clefG2"
    assert fixed[2] == "*" + TAB + "*Ivox"
    assert fixed[3] == rows[3]


def test_split_then_proper_join_survives_and_width_changes_are_followed():
    rows = _lines("* | *^", "4c | 4e | 4g", "* | *v | *v", "4c | 4e")
    fixed, count = merge.repair_spine_structure(rows, 2)
    assert count == 0 and fixed == rows


def test_repaired_page_with_broken_structure_parses_in_music21():
    header = "**kern\t**kern\t**kern"
    body = _lines(
        "*stria6 | * | *", "*clefG2 | *clefG2 | *clefG2", "*M2/4 | *M2/4 | *M2/4",
        "4c | 4e | 4g", "* | *v | *v | *", "4d | 4f", "=1 | =1 | =1",
        "* | *^ | *", "4c | 4e", "* | *v | *v | *v", "8c | 8e | 8g", "=2 | =2 | =2",
    )
    fixed, _ = merge.repair_spine_structure(body, 3)
    import pathlib
    import tempfile

    path = pathlib.Path(tempfile.mkdtemp()) / "x.krn"
    # đóng nốt các spine còn tách ở cuối để chỉ kiểm tra phần giữa
    path.write_text("\n".join([header, *fixed, TAB.join(["*-"] * 3)]) + "\n", encoding="utf-8")
    status, detail = kern_check.parse_check(path)
    assert status in ("ok", "unavailable"), detail


def test_invented_meter_is_reverted_when_measures_prove_the_old_one():
    lines = _lines(
        "*clefG2 | *clefG2", "*M2/4 | *M2/4",
        "4c | 4e", "4d | 4f", "=1 | =1",
        "4c | 4e", "4d | 4f", "=2 | =2",
        "*M4/4 | *M4/4",  # model bịa: các ô vẫn 2/4
        "8c | 8e", "8d | 8f", "4e | 4g", "=3 | =3",
        "4c | 4e", "4d | 4f", "=4 | =4",
        "4c | 4e", "4d | 4f", "=5 | =5",
    )
    fixed = merge.repair_invented_meters(lines, 2)
    assert fixed == 1
    assert lines[8] == "*M2/4" + TAB + "*M2/4"


def test_real_meter_change_is_kept():
    lines = _lines(
        "*M2/4 | *M2/4", "4c | 4e", "4d | 4f", "=1 | =1",
        "*M3/4 | *M3/4",
        "4c | 4e", "4d | 4f", "4e | 4g", "=2 | =2",
        "4c | 4e", "4d | 4f", "4e | 4g", "=3 | =3",
    )
    before = list(lines)
    assert merge.repair_invented_meters(lines, 2) == 0
    assert lines == before


def test_measures_that_lose_extra_columns_are_reported():
    """Cột thừa bị cắt là mất nốt: ô chứa dòng đó phải được báo để người dùng kiểm lại, không chỉ cảnh báo chung cả trang."""
    rows = _lines("4c | 4e", "4d | 4f", "=1 | =1", "4e | 4g | 4b", "4f | 4a", "=2 | =2", "2c | 2e", "== | ==")
    dropped: list[int] = []
    merge.repair_spine_structure(rows, 2, dropped)
    assert dropped == [3]
    header = TAB.join(["**kern"] * 2)
    first = merge.PageKern(number=1, header=header, body=_lines("*clefG2 | *clefG2", "*M2/4 | *M2/4") + rows)
    result = merge.merge_pages([first], lenient=True)
    assert result.dropped_measures == [2]
    assert any("ô 2" in warning for warning in result.warnings)


def test_padding_a_short_row_is_not_reported_as_lost_notes():
    rows = _lines("4c | 4e", "4d", "=1 | =1")
    dropped: list[int] = []
    merge.repair_spine_structure(rows, 2, dropped)
    assert dropped == []


def test_dropped_measure_numbers_follow_split_measures():
    from app.omr.pipeline import _after_split

    # ô 2 bị tách làm hai (một vạch chèn), ô 5 sau đó dời thành ô 6
    assert _after_split([5], [2]) == {6}
    assert _after_split([2], [2]) == {2, 3}
    assert _after_split([1], [2]) == {1}
