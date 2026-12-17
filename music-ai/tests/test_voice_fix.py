"""Sửa cao độ ô nhiều bè theo đầu nốt PDF (pitch_check.fix_voices_from_glyphs và các hàm con)."""

from __future__ import annotations

from app.omr import pitch_check as pc

TAB = "\t"


def _lines(*rows: str) -> list[str]:
    return [r.replace(" | ", TAB) for r in rows]


def test_voice_measures_group_notes_by_staff_and_skip_unsplit_measures():
    lines = _lines(
        "*clefF4 | *clefG2", "4c | 4e", "4d | 4f", "=1 | =1",  # ô không tách bè: hàm cũ lo
        "* | *^", "4c | 4e | 4g", "4d | 4f | 4a", "* | *v | *v", "=2 | =2",
    )
    result = pc._voice_measure_notes(lines, 2)
    assert result[0] is None
    bottom, top = result[1]
    assert len(bottom) == 2
    assert len(top) == 4  # hai bè của khuông trên gộp lại
    assert {n.column for n in top} == {1, 2}


def test_substitution_fixes_a_duplicated_voice_read_a_third_too_high():
    """Hai bè cùng giọng trên một khuông: bè thứ hai bị đọc cao hơn bè đầu hai bậc (cc cc dd cc thay vì a a b- a)."""
    kern = [3, 3, 4, 3, 5, 5, 6, 5]
    notes = [pc._Note(i, 0 if i < 4 else 1, 0, 28 + step, 28) for i, step in enumerate(kern)]
    plan = pc._voice_substitutions(notes, [3, 3, 4, 3, 3, 3, 4, 3])
    assert plan is not None and len(plan) == 4
    assert all(note.column == 1 for note, _ in plan)
    assert sorted((n.degree - n.bottom, s) for n, s in plan) == [(5, 3), (5, 3), (5, 3), (6, 4)]
    assert pc._voice_substitutions(notes, kern) == []


def test_substitution_rejects_far_pitch_gaps_and_too_many_wrong_notes():
    notes = [pc._Note(i, 0, 0, 28 + step, 28) for i, step in enumerate([2, 1, 2, -3])]
    assert pc._voice_substitutions(notes, [2, -2, 2, -3]) is None  # lệch 3 bậc: không phải đọc nhầm cao độ
    octave = [pc._Note(0, 0, 0, 28 + 9, 28)]
    plan = pc._voice_substitutions(octave, [2])  # lệch đúng một quãng tám: nhận
    assert plan is not None and plan[0][1] == 2
    many = [pc._Note(i, 0, 0, 28 + 5, 28) for i in range(4)]
    assert pc._voice_substitutions(many, [3, 3, 3, 3]) is None  # sai cả bốn nốt (> nửa)


def test_key_signature_alterations():
    assert pc._key_alterations("*k[b-e-]", []) == {"b": "-", "e": "-"}
    assert pc._key_alterations(None, ["*k[f#]"]) == {"f": "#"}
    assert pc._key_alterations("*k[]", []) == {}
