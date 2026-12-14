"""Sửa trường độ một ô theo ký hiệu của PDF vector (:mod:`app.omr.glyph_fix`)."""

from fractions import Fraction

from app.omr.glyph_fix import repair_measure

# Khóa Sol: vị trí khuông 0 = Mi4 (dòng kẻ dưới), Sol4 = 2, Đô5 = 5, Rê5 = 6, Mi5 = 7, Rê4 = -1
WHOLE = Fraction(1)


def _notes(repair):
    return [line for line in repair.lines if not line.startswith(("*", "="))]


def test_extra_dot_and_missing_note_are_restored_from_the_pdf():
    # Ngược dòng Hương Giang ô 14: PDF Mi. Rê Đô Mi Sol Sol Sol, model đọc "4.ee 8g 8g" (thêm chấm, mất một Sol)
    evidence = {"heads": 7, "dots": 1, "staves": [[7, 6, 5, 7, 2, 2, 2]], "dotted": [[1, 0, 0, 0, 0, 0, 0]]}
    repair = repair_measure(["8.eeL", "16ddJk", "8cc", "4.ee", "8g", "8g", "=14"], 1, "*clefG2", {}, WHOLE, evidence, set())
    assert repair is not None
    assert _notes(repair) == ["8.ee", "16dd", "8cc", "4ee", "8g", "8g", "8g"]
    assert repair.lines[-1] == "=14"
    assert (repair.dots_changed, repair.added, repair.removed) == (1, 1, 0)


def test_missing_dot_with_an_extra_note_beside_it():
    # PDF: Rê. Rê Rê Rê Sol Si Si; model mất chấm và thêm một Rê móc đơn ngay sau cho đủ phách
    evidence = {"heads": 7, "dots": 1, "staves": [[-1, -1, -1, -1, 2, 4, 3]], "dotted": [[1, 0, 0, 0, 0, 0, 0]]}
    lines = ["4d", "8d", "16d", "16d", "8d", "8g", "8b-", "8a", "=5"]
    repair = repair_measure(lines, 1, "*clefG2", {"b": -1, "e": -1}, WHOLE, evidence, set())
    assert repair is not None and _notes(repair) == ["4.d", "16d", "16d", "8d", "8g", "8b-", "8a"]


def test_added_note_takes_the_key_signature_and_clef_inside_the_measure():
    # Ô đầu bài (khóa, hóa biểu nằm trong ô): PDF Si. Si Si, model mất chấm của nốt đầu và mất một nốt Si
    evidence = {"heads": 3, "dots": 1, "staves": [[4, 4, 4]], "dotted": [[1, 0, 0]]}
    lines = ["*clefG2", "*k[b-]", "*M3/4", "4b-", "4b-", "=1"]
    repair = repair_measure(lines, 1, None, {"b": -1}, Fraction(3, 4), evidence, set())
    assert repair is not None
    assert repair.lines[:3] == ["*clefG2", "*k[b-]", "*M3/4"]
    assert _notes(repair) == ["4.b-", "8b-", "4b-"]  # nốt thêm đặt ngay sau nốt đổi chấm


def test_merged_notes_without_a_dot_change_are_not_guessed():
    # Model gộp hai nốt đen thành nốt trắng: thêm nốt đen thì ô dài 5/4, không có trường độ nào cho nốt thêm → giữ nguyên
    evidence = {"heads": 3, "dots": 0, "staves": [[4, 4, 4]], "dotted": [[0, 0, 0]]}
    assert repair_measure(["2b-", "4b-", "=1"], 1, "*clefG2", {"b": -1}, Fraction(3, 4), evidence, set()) is None


def test_measure_already_matching_the_pdf_is_left_alone():
    evidence = {"heads": 3, "dots": 1, "staves": [[2, 3, 4]], "dotted": [[1, 0, 0]]}
    assert repair_measure(["4.g", "8a", "2b", "=1"], 1, "*clefG2", {}, WHOLE, evidence, set()) is None


def test_unsafe_measures_are_not_touched():
    evidence = {"heads": 7, "dots": 1, "staves": [[7, 6, 5, 7, 2, 2, 2]], "dotted": [[1, 0, 0, 0, 0, 0, 0]]}
    lines = ["8.ee", "16dd", "8cc", "4.ee", "8g", "8g", "=14"]
    assert repair_measure(lines, 2, "*clefG2", {}, WHOLE, evidence, set()) is None  # nhiều bè
    assert repair_measure(lines, 1, "*clefG2", {}, None, evidence, set()) is None  # không biết số chỉ nhịp
    assert repair_measure(lines, 1, "*clefG2", {}, WHOLE, evidence, {0}) is None  # 8va
    assert repair_measure(lines, 1, "*clefG2", {}, WHOLE, {**evidence, "dotted": None}, set()) is None
    chord = ["8.ee 8.gg", "16dd", "8cc", "4.ee", "8g", "8g", "=14"]
    assert repair_measure(chord, 1, "*clefG2", {}, WHOLE, evidence, set()) is None  # hợp âm
    tied = ["8.ee", "16dd", "8cc", "[4.ee", "8g]", "8g", "=14"]
    assert repair_measure(tied, 1, "*clefG2", {}, WHOLE, evidence, set()) is None  # dấu nối


def test_too_many_edits_or_no_whole_duration_are_rejected():
    # PDF có 7 nốt, model chỉ đọc ra 3: phải thêm 4 nốt, quá :data:`MAX_EDITS`
    evidence = {"heads": 7, "dots": 0, "staves": [[2, 3, 4, 5, 6, 7, 8]], "dotted": [[0] * 7]}
    assert repair_measure(["2g", "4a", "4b", "=1"], 1, "*clefG2", {}, WHOLE, evidence, set()) is None
    # Thiếu 3/16 cho một nốt: không có trường độ đơn nào vừa (3/16 cần chấm dôi mà PDF không có chấm)
    evidence = {"heads": 4, "dots": 0, "staves": [[2, 3, 4, 5]], "dotted": [[0, 0, 0, 0]]}
    assert repair_measure(["2g", "4a", "16b", "=1"], 1, "*clefG2", {}, WHOLE, evidence, set()) is None
