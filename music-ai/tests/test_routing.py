"""Nhận diện lại theo hệ (app/omr/routing.py) với model giả: cắt trang ảo, thử lại, ghép, chọn ứng viên."""

from types import SimpleNamespace

import numpy as np

from app.omr import merge, routing
from app.omr.layout import analyze_layout
from app.omr.preprocess import TARGET_H, TARGET_W, PreprocessOptions, process_page
from tests.kern_samples import PAGE_1, PIANO_ONLY, SYSTEM_3, VOICE_ONLY, kern
from tests.synth import make_vocal_page


CHOIR_CHORDS = (
    "**kern\t**kern\t**kern\t**kern\n*clefF4\t*clefG2\t*clefF4\t*clefG2\n*M3/4\t*M3/4\t*M3/4\t*M3/4\n"
    + "2.C\t2.c\t2.C 2.E\t2.cc 2.ee\n=\t=\t=\t=\n" * 3
)
"""SATB + piano: cột 2 (khuông Tenor/Bass) và cột 3 (Soprano/Alto) đều là hợp âm hai bè."""


def vocal_page(**kwargs):
    image = process_page(make_vocal_page(**kwargs), PreprocessOptions(source_type="SCAN"), 1).image
    return image, analyze_layout(image)


def test_bands_cover_each_system_without_overlap_and_virtual_pages_keep_scale():
    image, layout = vocal_page()
    bands = routing.system_bands(layout)
    assert len(bands) == len(layout.systems) == 4
    for (y0, y1), system in zip(bands, layout.systems):
        assert y0 < system.top and y1 > system.bottom
    assert all(a[1] <= b[0] + 1 for a, b in zip(bands, bands[1:]))
    page = routing.virtual_page(image, bands[1])
    assert page.shape == (TARGET_H, TARGET_W) and page.dtype == np.uint8
    y0, y1 = bands[1]
    # dán nguyên tỉ lệ ở gần đầu trang, phần dưới trắng
    assert np.array_equal(page[24 : 24 + (y1 - y0)], image[y0:y1])
    assert page[24 + (y1 - y0) :].min() == 255


def test_needs_fallback_by_mode_and_spines():
    _, layout = vocal_page(systems=2)
    good = merge.clean_page(1, SYSTEM_3)[0]
    bad = merge.clean_page(1, PAGE_1)[0]
    assert routing.needs_fallback("fallback", layout, bad)
    assert routing.needs_fallback("fallback", layout, None)
    assert not routing.needs_fallback("fallback", layout, good)
    assert routing.needs_fallback("always", layout, good)
    assert not routing.needs_fallback("off", layout, bad)
    _, irregular = vocal_page(system_staves=[3, 3, 3, 2])  # hệ thiếu khuông ở cuối trang: bố cục dò sai
    assert not irregular.confident
    assert not routing.needs_fallback("fallback", irregular, bad)  # bố cục không tin cậy thì không đòi hỏi


def test_recognize_by_systems_stitches_systems_in_order():
    image, layout = vocal_page(systems=3)
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((index, beams))
        return SYSTEM_3, False

    page, results, warnings = routing.recognize_by_systems(1, image, layout, recognize, 3, lambda: True)
    assert calls == [(0, None), (1, None), (2, None)]
    assert warnings == [] and all(r.attempts == 1 for r in results)
    assert page.spines == 3
    merged = merge.merge_pages([page])
    assert merge.extract_metadata(merged).measure_count == 3  # vạch nhịp trùng ở chỗ nối hệ bị bỏ
    assert merge.measure_stats(merged) == (3, 0)


def test_wrong_system_is_retried_with_beam_search_then_padded_with_warning():
    image, layout = vocal_page(systems=2)
    calls = []

    def recognize(img, index, beams, tag=None):
        if tag is None:  # bỏ qua các lần đọc riêng từng nhóm khuông (kiểm ở test riêng)
            calls.append((index, beams))
        if index == 0 and beams is None:
            return PAGE_1, False  # lần đầu mất khuông giọng
        if index == 1:
            return PAGE_1, False  # hệ 2 sai cả khi thử lại
        return SYSTEM_3, False

    page, results, warnings = routing.recognize_by_systems(1, image, layout, recognize, 3, lambda: True)
    assert calls == [(0, None), (0, 3), (1, None), (1, 3)]
    assert all(r.attempts >= 2 for r in results)
    assert page.spines == 3
    assert any("hệ 2" in w and "khuông trống" in w for w in warnings)


def test_no_retry_when_out_of_time():
    image, layout = vocal_page(systems=1)
    calls = []

    def recognize(img, index, beams, tag=None):
        if tag is None:
            calls.append(beams)
        return PAGE_1, False

    routing.recognize_by_systems(1, image, layout, recognize, 3, lambda: False)
    assert calls == [None]


def test_choose_prefers_correct_structure_but_never_an_all_padded_candidate():
    good = merge.clean_page(1, SYSTEM_3)[0]
    bad = merge.clean_page(1, PAGE_1)[0]
    padded = merge.fit_page_spines(bad, 3)
    assert routing.choose(bad, good, 3, systems_ok=1.0)[0] == routing.SOURCE_SYSTEMS
    assert routing.choose(bad, padded, 3, systems_ok=0.0)[0] == routing.SOURCE_PAGE
    assert routing.choose(None, padded, 3, systems_ok=0.0)[0] == routing.SOURCE_SYSTEMS
    assert routing.choose(good, good, 3, systems_ok=1.0)[0] == routing.SOURCE_PAGE  # hòa thì giữ cả trang


def test_role_bands_split_voice_and_piano_without_overlap():
    _, layout = vocal_page(systems=2)
    groups = routing.role_groups(layout.systems[0])
    assert groups == [(0, 0, "SINGLE"), (1, 2, "PIANO")]
    bands = routing.role_bands(layout, 0)
    assert [(width, role) for width, _, role in bands] == [(1, "SINGLE"), (2, "PIANO")]
    (_, voice, _), (_, piano, _) = bands
    system = layout.systems[0]
    assert voice[0] < system.staves[0].top and voice[1] > system.staves[0].bottom
    assert voice[1] <= system.staves[1].top and piano[0] >= system.staves[0].bottom  # không lấn sang khuông khác
    assert piano[0] < system.staves[1].top and piano[1] > system.staves[2].bottom


def test_system_missing_voice_is_read_by_roles_and_combined():
    image, layout = vocal_page(systems=2)
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((index, beams, tag))
        if tag == "r2-piano":
            return PIANO_ONLY, False
        if tag == "r1-single":
            return VOICE_ONLY, False
        return PAGE_1, False  # cả hệ: mất khuông giọng, kể cả khi thử lại

    page, results, warnings = routing.recognize_by_systems(1, image, layout, recognize, 3, lambda: True)
    assert [r.method for r in results] == ["roles", "roles"]
    assert page.spines == 3
    assert any("đã đọc riêng từng nhóm khuông" in w for w in warnings)
    assert [t for _, _, t in calls if t][:2] == ["r2-piano", "r1-single"]  # piano (khuông dưới) đọc trước
    merged = merge.merge_pages([page])
    assert merge.measure_stats(merged) == (2, 0)


BAD_MEASURE = SYSTEM_3.replace("4dd", "8dd")  # đúng 3 spine nhưng ô nhịp của khuông giọng thiếu trường độ


def test_system_with_wrong_measure_is_read_by_roles_and_skips_beam_search():
    image, layout = vocal_page(systems=2)  # hệ 1 (chỉ số 0) ở trang 2: không được nới ô nhịp đầu/cuối
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((index, beams, tag))
        if tag == "r2-piano":
            return PIANO_ONLY, False
        if tag == "r1-single":
            return VOICE_ONLY, False
        return (BAD_MEASURE if index == 0 else SYSTEM_3), False

    page, results, _ = routing.recognize_by_systems(2, image, layout, recognize, 3, lambda: True)
    assert [r.method for r in results] == ["roles", "system"]
    assert [c for c in calls if c[0] == 0] == [(0, None, None), (0, None, "r2-piano"), (0, None, "r1-single")]
    assert not any(c[1] == 3 for c in calls)  # không tốn lần beam search
    assert merge.measure_stats(merge.merge_pages([page]), False, False)[1] == 0


def test_system_without_meter_line_is_judged_by_the_known_meter():
    image, layout = vocal_page(systems=2)
    no_meter = "\n".join(line for line in BAD_MEASURE.split("\n") if not line.startswith("*M"))
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((index, beams, tag))
        if tag == "r2-piano":
            return PIANO_ONLY, False
        if tag == "r1-single":
            return VOICE_ONLY, False
        return (no_meter if index == 0 else SYSTEM_3), False

    routing.recognize_by_systems(2, image, layout, recognize, 3, lambda: True)
    assert [c for c in calls if c[0] == 0] == [(0, None, None)]  # không biết số chỉ nhịp: không kiểm được ô nhịp

    calls.clear()
    routing.recognize_by_systems(2, image, layout, recognize, 3, lambda: True, meter="*M3/4")
    assert (0, None, "r1-single") in calls  # biết 3/4: phát hiện ô nhịp thiếu và đọc riêng
    assert routing.page_meter(merge.clean_page(1, no_meter)[0]) is None
    assert routing.page_meter(merge.clean_page(1, SYSTEM_3)[0]) == "*M3/4"


def test_roles_that_lose_a_measure_are_followed_by_beam_search():
    image, layout = vocal_page(systems=2)
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((index, beams, tag))
        if tag == "r2-piano":
            return PIANO_ONLY, False
        if tag == "r1-single":
            return VOICE_ONLY.replace("2b", "4b"), False  # lệch trường độ: ô giọng bị thay bằng dấu lặng
        if index == 0 and beams is None:
            return PAGE_1, False  # greedy mất khuông giọng
        return SYSTEM_3, False

    page, results, _ = routing.recognize_by_systems(2, image, layout, recognize, 3, lambda: True)
    assert (0, 3, None) in calls  # không dừng ở kết quả đã mất nốt
    assert results[0].method == "system" and "4b" in "\n".join(page.body)


def test_good_system_is_read_once():
    image, layout = vocal_page(systems=1)
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((beams, tag))
        return SYSTEM_3, False

    _, results, _ = routing.recognize_by_systems(1, image, layout, recognize, 3, lambda: True)
    assert calls == [(None, None)] and results[0].attempts == 1


def test_first_and_last_measures_of_the_piece_are_not_treated_as_wrong():
    image, layout = vocal_page(systems=1)  # trang 1, hệ duy nhất: có thể là ô lấy đà / ô cuối bài
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((beams, tag))
        return BAD_MEASURE, False

    routing.recognize_by_systems(1, image, layout, recognize, 3, lambda: True)
    assert calls == [(None, None)]


def test_roles_that_would_replace_a_measure_with_rests_do_not_beat_a_whole_system_with_right_spines():
    image, layout = vocal_page(systems=2)
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((index, beams, tag))
        if tag == "r2-piano":
            return PIANO_ONLY, False
        if tag == "r1-single":
            return VOICE_ONLY.replace("2b", "4b"), False  # trường độ khác khuông piano: sẽ bị thay bằng dấu lặng
        return (BAD_MEASURE if index == 0 else SYSTEM_3), False

    page, results, _ = routing.recognize_by_systems(2, image, layout, recognize, 3, lambda: True)
    assert results[0].method == "system"
    assert (0, 3, None) in calls  # thử beam search sau cùng
    assert "8dd" in "\n".join(page.body)  # vẫn giữ nốt đã đọc, không bị thay bằng dấu lặng


def test_measure_check_triggers_page_fallback_only_when_enabled():
    _, layout = vocal_page(systems=1)
    long_measure = merge.clean_page(1, SYSTEM_3.replace("4dd", "2dd"))[0]  # ô nhịp dài hơn số chỉ nhịp: sai cả ở rìa
    assert not routing.needs_fallback("fallback", layout, long_measure)
    assert routing.needs_fallback("fallback", layout, long_measure, check_measures=True)
    assert not routing.needs_fallback("fallback", layout, merge.clean_page(1, SYSTEM_3)[0], check_measures=True)


def test_role_split_failure_falls_back_to_padding_with_reason():
    image, layout = vocal_page(systems=1)

    def recognize(img, index, beams, tag=None):
        return (PIANO_ONLY if tag == "r2-piano" else PAGE_1), False  # khuông giọng đọc ra 2 spine

    page, results, warnings = routing.recognize_by_systems(1, image, layout, recognize, 0, lambda: True)
    assert results[0].method == "system" and page.spines == 3
    assert any("đọc riêng nhóm khuông SINGLE ra 2 spine, cần 1" in w for w in warnings)
    assert any("khuông trống" in w for w in warnings)


# ------------------------------------------------------------------ số ô nhịp theo vạch nhịp trên ảnh


def melody_page(measures=(4, 5, 3)):
    from tests.synth import make_melody_page

    image = process_page(make_melody_page(measures=measures), PreprocessOptions(source_type="SCAN"), 1).image
    return image, analyze_layout(image)


def test_page_with_extra_measures_needs_fallback_even_with_right_spines():
    from tests.kern_samples import melody

    _, layout = melody_page()
    assert routing.expected_measures(layout) == 12
    looped = merge.clean_page(1, melody(20))[0]
    right = merge.clean_page(1, melody(12))[0]
    one_off = merge.clean_page(1, melody(13))[0]  # bộ dò có thể sót một vạch: chưa đủ để nhận diện lại
    assert looped.spines == 1 and routing.page_measures(looped) == 20
    assert routing.needs_fallback("fallback", layout, looped)
    assert not routing.needs_fallback("fallback", layout, right)
    assert not routing.needs_fallback("fallback", layout, one_off)
    missing_one = merge.clean_page(1, melody(11))[0]  # thiếu ô thì không phải lỗi của bộ dò
    assert routing.needs_fallback("fallback", layout, missing_one)
    assert not routing.needs_fallback("fallback", layout, looped, check_bars=False)


def test_measures_off_needs_two_measures_and_ten_percent():
    assert not routing.measures_off(None, 12) and not routing.measures_off(12, None)
    assert routing.measures_off(14, 12) and routing.measures_off(10, 12)
    assert not routing.measures_off(13, 12)
    assert routing.measures_off(11, 12)  # thiếu một ô là đủ để đọc lại
    assert not routing.measures_off(12, 12)
    assert not routing.measures_off(62, 60) and routing.measures_off(66, 60)


def test_system_with_looped_measures_is_retried_with_beams_and_the_right_count_wins():
    from tests.kern_samples import melody

    image, layout = melody_page()
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((index, beams))
        wanted = layout.systems[index].measures
        if index == 1 and beams is None:
            return melody(wanted * 2), False  # đọc greedy lặp cả hệ
        return melody(wanted), False

    page, results, warnings = routing.recognize_by_systems(1, image, layout, recognize, 3, lambda: True)
    assert calls == [(0, None), (1, None), (1, 3), (2, None)]
    assert [routing.page_measures(r.page) for r in results] == [4, 5, 3]
    assert routing.page_measures(page) == 12
    assert warnings == []


def test_bars_can_be_ignored_for_comparison():
    from tests.kern_samples import melody

    image, layout = melody_page()
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((index, beams))
        return melody(layout.systems[index].measures * 2), False

    _, _, warnings = routing.recognize_by_systems(1, image, layout, recognize, 3, lambda: True, use_bars=False)
    assert calls == [(0, None), (1, None), (2, None)]  # không biết số ô thì không thử lại
    assert warnings == []


def test_system_still_off_after_retries_is_reported():
    from tests.kern_samples import melody

    image, layout = melody_page(measures=(4, 3))

    from tests.kern_samples import kern

    pitches = "cdefgabcd"
    distinct = kern("**kern", "*clefG2", "*M3/4", *[r for i, p in enumerate(pitches) for r in (f"2.{p}", f"={i + 1}")], "*-")

    def recognize(img, index, beams, tag=None):
        return (distinct if index == 0 else melody(3)), False  # 9 ô khác nhau: không có khối lặp để bỏ

    page, results, warnings = routing.recognize_by_systems(1, image, layout, recognize, 3, lambda: True)
    assert results[0].attempts >= 2  # 2 lần đọc cả hệ (+ các lần đọc lại từng ô nếu có)
    assert any("hệ 1: đọc ra 9 ô nhịp trong khi ảnh có 4 ô" in w for w in warnings)


def test_off_by_one_is_tolerated_when_ranking_but_big_gaps_are_not():
    from tests.kern_samples import melody

    page = lambda n: merge.clean_page(1, melody(n))[0]  # noqa: E731
    assert routing.score_page(page(5), 1, measures_expected=5).key() == routing.score_page(
        page(6), 1, measures_expected=5
    ).key()
    assert routing.score_page(page(5), 1, measures_expected=5).key() > routing.score_page(
        page(10), 1, measures_expected=5
    ).key()


def test_choose_prefers_systems_when_the_page_has_looped_measures():
    from tests.kern_samples import melody

    looped = merge.clean_page(1, melody(20))[0]
    systems = merge.clean_page(1, melody(12))[0]
    assert routing.choose(looped, systems, 1, systems_ok=1.0, measures=12)[0] == routing.SOURCE_SYSTEMS
    assert routing.choose(looped, systems, 1, systems_ok=1.0)[0] == routing.SOURCE_PAGE  # không biết số ô: như cũ


def test_loops_left_after_all_retries_are_trimmed():
    from tests.kern_samples import kern

    image, layout = melody_page(measures=(4, 3))
    looped = kern("**kern", "*clefG2", "*M3/4", *("2f|4g|=1|2a|4f|=2".split("|") * 4), "*-")

    def recognize(img, index, beams, tag=None):
        if index == 0:
            return looped, False  # 8 ô = khối (2 ô) lặp 4 lần; ảnh có 4 ô
        from tests.kern_samples import melody

        return melody(3), False

    page, results, warnings = routing.recognize_by_systems(1, image, layout, recognize, 3, lambda: True)
    assert routing.page_measures(results[0].page) == 4
    assert any("hệ 1: model đọc lặp, đã bỏ 4 ô nhịp" in w for w in warnings)
    assert routing.page_measures(page) == 7


def _bar_layout(measures: int):
    from types import SimpleNamespace

    system = SimpleNamespace(measures=measures, bars_closed=True, barlines=[100 * (i + 1) for i in range(measures)])
    return SimpleNamespace(systems=[system])


def _page_of(text: str) -> merge.PageKern:
    return merge.clean_page(1, text)[0]


def test_bad_measures_are_reread_by_cutting_the_image_at_each_barline():
    layout = _bar_layout(4)
    gray = np.full((TARGET_H, TARGET_W), 255, dtype=np.uint8)
    # Model đọc cả hệ bị rơi nốt a lặp ở ô 2 -> ô 2 dài 3 phách và mất một ô
    whole = _page_of("*clefG2\n*M2/4\n4r\n8eeL\n8eeJ\n=\n4cc\n4a\n8dd\n8dd\n=\n4b\n4g\n4e\n=\n4g\n8e\n8g\n=\n")
    truth = {
        1: "*clefG2\n*M2/4\n4r\n8eeL\n8eeJ\n=\n",
        2: "*clefG2\n*M2/4\n4r\n8eeL\n8eeJ\n=\n4cc\n4a\n=\n",
        3: "*clefG2\n*M2/4\n4r\n8eeL\n8eeJ\n=\n4cc\n4a\n=\n4a\n8dd\n8dd\n=\n",
        4: "*clefG2\n*M2/4\n4r\n8eeL\n8eeJ\n=\n4cc\n4a\n=\n4a\n8dd\n8dd\n=\n4b\n4g\n=\n",
    }
    tags = []

    def recognize(img, index, beams, tag=None):
        tags.append(tag)
        return truth[int(tag[1:])], False

    judge = routing.Judge(False, False, "*M2/4", 4)
    band = (0, 200)
    fixed, reads = routing.reread_by_measures(
        1, 0, gray, layout, band, whole, recognize, lambda: True, 24, judge
    )
    assert reads > 0 and tags[0] == "m2"  # ô 1 đã đủ trường độ nên giữ nguyên
    assert merge.count_measures(fixed.body) == 4
    assert routing._is_good(fixed, 1, judge)


def test_reread_keeps_the_original_when_nothing_gets_better():
    layout = _bar_layout(4)
    gray = np.full((TARGET_H, TARGET_W), 255, dtype=np.uint8)
    whole = _page_of("*clefG2\n*M2/4\n4r\n8eeL\n8eeJ\n=\n4cc\n4a\n8dd\n8dd\n=\n4b\n4g\n4e\n=\n4g\n8e\n8g\n=\n")

    def recognize(img, index, beams, tag=None):
        return "*clefG2\n*M2/4\n4cc\n4a\n8dd\n8dd\n=\n", False  # vẫn sai: không đủ k ô

    judge = routing.Judge(False, False, "*M2/4", 4)
    fixed, _ = routing.reread_by_measures(1, 0, gray, layout, (0, 200), whole, recognize, lambda: True, 24, judge)
    assert fixed is whole


def test_reread_does_nothing_when_the_system_is_already_good():
    layout = _bar_layout(2)
    gray = np.full((TARGET_H, TARGET_W), 255, dtype=np.uint8)
    good = _page_of("*clefG2\n*M2/4\n4a\n4b\n=\n2c\n=\n")

    def recognize(img, index, beams, tag=None):
        raise AssertionError("không được gọi model")

    judge = routing.Judge(False, False, "*M2/4", 2)
    assert routing.reread_by_measures(1, 0, gray, layout, (0, 200), good, recognize, lambda: True, 24, judge) == (good, 0)


def test_reread_recovers_a_missing_last_measure():
    layout = _bar_layout(4)
    gray = np.full((TARGET_H, TARGET_W), 255, dtype=np.uint8)
    whole = _page_of("*clefG2\n*M2/4\n4dd\n4dd\n=\n8ff\n8ee\n8dd\n8bb\n=\n2cc\n=\n")  # thiếu ô cuối
    full = "*clefG2\n*M2/4\n4dd\n4dd\n=\n8ff\n8ee\n8dd\n8bb\n=\n2cc\n=\n4.cc\n=\n"

    def recognize(img, index, beams, tag=None):
        k = int(tag[1:])
        bars = full.split("=\n")[:k]
        return "=\n".join(bars) + "=\n", False

    judge = routing.Judge(False, True, "*M2/4", 4)
    fixed, _ = routing.reread_by_measures(1, 0, gray, layout, (0, 200), whole, recognize, lambda: True, 24, judge)
    assert fixed is not whole and merge.count_measures(fixed.body) == 4


def test_whole_page_tail_replaces_wrong_system_reads_but_keeps_good_ones():
    from types import SimpleNamespace

    counts = [2, 2, 2]
    layout = SimpleNamespace(systems=[SimpleNamespace(staves=[1], measures=c) for c in counts])
    judges = [routing.Judge(i == 0, i == 2, "*M2/4", c) for i, c in enumerate(counts)]

    def system(text):
        return routing.SystemResult(_page_of(text), 1)

    good1 = system("*clefG2\n*M2/4\n4a\n4b\n=\n2c\n=\n")
    lost2 = system("*clefG2\n4d\n4e\n4f\n=\n2g\n=\n")  # rơi nốt ở ô đầu: ô 3/4
    short3 = system("*clefG2\n4a\n4a\n=\n")  # chỉ 1 ô, ảnh có 2
    results = [good1, lost2, short3]
    whole = _page_of(
        "*clefG2\n*M2/4\n4a\n4b\n=\n2c\n=\n2c\n=\n4d\n4e\n=\n2g\n=\n4a\n4a\n=\n2b\n=\n"  # thừa 1 ô ở đầu (lặp)
    )
    routing.graft_whole_tail(results, layout, judges, whole)
    assert results[0] is good1  # hệ đúng rồi thì giữ nguyên
    assert [r.method for r in results[1:]] == ["whole", "whole"]
    assert [routing.page_measures(r.page) for r in results] == [2, 2, 2]


def test_whole_page_tail_stops_when_a_slice_is_not_good():
    from types import SimpleNamespace

    layout = SimpleNamespace(systems=[SimpleNamespace(staves=[1], measures=2) for _ in range(2)])
    judges = [routing.Judge(False, True, "*M2/4", 2) for _ in range(2)]
    broken = routing.SystemResult(_page_of("*clefG2\n*M2/4\n4a\n=\n"), 1)
    results = [broken, broken]
    whole = _page_of("*clefG2\n*M2/4\n4a\n4b\n4c\n=\n2c\n=\n4a\n4b\n=\n2c\n=\n")
    routing.graft_whole_tail(results, layout, judges, whole)
    assert [r.method for r in results] == ["system", "whole"]


def test_whole_page_tail_is_not_used_when_the_page_is_a_runaway_loop():
    from types import SimpleNamespace

    layout = SimpleNamespace(systems=[SimpleNamespace(staves=[1], measures=2) for _ in range(2)])
    judges = [routing.Judge(False, True, "*M2/4", 2) for _ in range(2)]
    short = routing.SystemResult(_page_of("*clefG2\n*M2/4\n4a\n4b\n=\n"), 1)
    results = [short, short]
    loop = "*clefG2\n*M2/4\n" + "4a\n4b\n=\n" * 8  # một ô lặp 8 lần
    routing.graft_whole_tail(results, layout, judges, _page_of(loop))
    assert [r.method for r in results] == ["system", "system"]


def test_system_read_as_all_rests_is_reread_together_with_the_first_system():
    image, layout = vocal_page(systems=3, staves=1, bars=3)
    assert layout.confident and layout.systems[0].measures == 3
    rests = "**kern\n*clefG2\n*k[b-]\n" + "1r\n=\n" * 3
    context_calls = []

    def recognize(img, index, beams, tag=None):
        if index == 0:
            return "**kern\n*clefG2\n*k[b-]\n*M2/4\n" + "4cc\n4dd\n=\n" * 3, False
        # lần đầu (hệ cắt riêng) toàn dấu lặng; lần đọc kèm hệ đầu có 3 ô hệ đầu + 3 ô của hệ này
        if not context_calls:
            context_calls.append(index)
            return rests, False
        return "**kern\n*clefG2\n*k[b-]\n*M2/4\n" + "4cc\n4dd\n=\n" * 3 + "4ee\n4ff\n=\n" * 3, False

    page, results, warnings = routing.recognize_by_systems(1, image, layout, recognize, 0, lambda: True)
    second = results[1].page
    assert second is not None and not routing._is_empty(second)
    assert [line for line in second.body if line.startswith("4")][:2] == ["4ee", "4ff"]
    assert any("kèm hệ đầu" in w for w in warnings)


# ------------------------------------------------------------------ khuông giọng: bản sao, im lặng, lẫn hợp âm piano

VOICE_TWICE = "\n".join(
    "\t".join([line, line]) if line and not line.startswith("**") else ("**kern\t**kern" if line else line)
    for line in VOICE_ONLY.split("\n")
)
"""Khuông giọng đọc riêng mà Transcoda trả hai spine giống hệt nhau (hay gặp: model chỉ được train trên piano)."""


def test_voice_read_returned_twice_is_collapsed_and_combined():
    image, layout = vocal_page(systems=1)

    def recognize(img, index, beams, tag=None):
        if tag == "r2-piano":
            return PIANO_ONLY, False
        if tag == "r1-single":
            return VOICE_TWICE, False
        return PAGE_1, False  # cả hệ: mất một khuông

    page, results, warnings = routing.recognize_by_systems(1, image, layout, recognize, 0, lambda: True)
    assert results[0].method == "roles" and page.spines == 3
    assert not any("khuông trống" in w for w in warnings)  # không còn độn khuông trống đẩy giai điệu sang cột piano
    rows = [line.split("\t") for line in page.body if merge.is_data_line(line)]
    assert [r[2] for r in rows if r[2] != "."] == ["2b", "4cc"]  # giai điệu nằm ở cột khuông giọng (phải nhất)


def test_silent_voice_staff_read_alone_is_combined_as_rests():
    image, layout = vocal_page(systems=1)
    rests = kern("**kern", "*clefG2", "*M3/4", "=1", "2.r", "=2", "*-")

    def recognize(img, index, beams, tag=None):
        if tag == "r2-piano":
            return PIANO_ONLY, False
        if tag == "r1-single":
            return rests, False
        return PAGE_1, False

    page, results, _ = routing.recognize_by_systems(1, image, layout, recognize, 0, lambda: True)
    assert results[0].method == "roles"
    assert [line.split("\t")[2] for line in page.body if merge.is_data_line(line)][0] == "2.r"


CHORDS_IN_VOICE = SYSTEM_3.replace("4G\t4g\t4b", "4G\t4g\t4b 4dd").replace("4A\t4a\t4cc", "4A\t4a\t4cc 4ee")
"""Đúng 3 spine, đúng trường độ, nhưng khuông giọng có hợp âm (model chép tay phải piano sang)."""


def test_voice_spine_with_piano_chords_is_detected_and_reread_by_roles():
    image, layout = vocal_page(systems=2)
    assert routing.page_voice_columns(layout) == (2,)
    bad = merge.clean_page(1, CHORDS_IN_VOICE)[0]
    assert routing.voice_chord_measures(bad.body, 3, (2,)) == (1, 1)
    assert routing.score_page(bad, 3, voice=(2,)).voice_ok == 0.0
    assert routing.choose(bad, merge.clean_page(1, SYSTEM_3)[0], 3, 1.0, voice=(2,))[0] == routing.SOURCE_SYSTEMS
    two_bad = merge.merge_pages([bad, bad])
    page = merge.PageKern(number=1, header=two_bad.header, body=two_bad.lines)
    assert routing.needs_fallback("fallback", layout, page)  # 2 ô giọng có hợp âm: nhận diện lại theo hệ
    calls = []

    def recognize(img, index, beams, tag=None):
        calls.append((index, tag))
        if tag == "r2-piano":
            return PIANO_ONLY, False
        if tag == "r1-single":
            return VOICE_ONLY, False
        return CHORDS_IN_VOICE, False

    page, results, _ = routing.recognize_by_systems(2, image, layout, recognize, 0, lambda: True)
    assert [r.method for r in results] == ["roles", "roles"]
    assert routing.voice_chord_measures(page.body, 3, (2,))[1] == 0


def test_melody_only_scores_are_not_checked_for_voice_chords():
    _, layout = melody_page()
    assert routing.page_voice_columns(layout) == ()  # bản một khuông có thể có hợp âm hai nốt hợp lệ


# ------------------------------------------------------------------ trang hỗn hợp: điệp khúc 2 khuông, phần lời 1 khuông

TWO_STAVES = "**kern\t**kern\n*clefF4\t*clefG2\n*k[f#]\t*k[f#]\n*M4/4\t*M4/4\n" + "1G\t1g\n=\t=\n" * 3
ONE_STAFF = "**kern\n*clefG2\n*k[f#]\n" + "2b\n2a\n=\n" * 3


def mixed_page():
    image = process_page(
        make_vocal_page(staves=2, system_staves=[2, 2, 1, 1, 1], bars=3), PreprocessOptions(source_type="SCAN"), 1
    ).image
    return image, analyze_layout(image)


def test_mixed_page_is_always_read_by_systems():
    _, layout = mixed_page()
    assert layout.mixed and routing.expected_staves(layout) == 2
    whole = merge.clean_page(1, TWO_STAVES)[0]
    assert routing.needs_fallback("fallback", layout, whole)
    assert not routing.needs_fallback("off", layout, whole)


def test_single_staff_systems_of_a_mixed_page_keep_the_melody_on_the_upper_staff():
    image, layout = mixed_page()
    contexts = []

    def recognize(img, index, beams, tag=None):
        return (TWO_STAVES if len(layout.systems[index].staves) == 2 else ONE_STAFF), False

    page, results, warnings = routing.recognize_by_systems(
        1, image, layout, recognize, 0, lambda: True, meter="*M4/4"
    )
    assert [r.page.spines for r in results] == [2, 2, 1, 1, 1]
    assert page.spines == 2
    assert not any("khuông trống" in w for w in warnings)  # độn theo bố cục, không phải đọc thiếu khuông
    merged = merge.merge_pages([page])
    assert merge.extract_metadata(merged).measure_count == 15
    rows = [line.split("\t") for line in merged.lines if line[:1].isdigit()]
    # 3 hệ cuối: giai điệu ở cột phải (khuông trên), khuông dưới là dấu lặng cả ô
    assert ["1r", "2b"] in rows and ["1G", "1g"] in rows
    assert not any(row[0] == "2b" for row in rows)
    clefs = [line for line in merged.lines if line.startswith("*clef")]
    assert clefs[0].split("\t") == ["*clefF4", "*clefG2"]


def test_context_for_a_single_staff_system_is_the_first_single_staff_system():
    _, layout = mixed_page()
    assert routing.context_index(layout, 1) == 0
    assert routing.context_index(layout, 2) is None  # không có hệ 1 khuông nào trước nó
    assert routing.context_index(layout, 4) == 2


def test_short_last_measure_with_every_notehead_read_is_half_of_a_split_measure():
    # Cuối phiên khúc rơi đúng chỗ xuống dòng: ô cuối hệ chỉ có một nốt trắng (2 phách của ô 4/4, nửa kia ở đầu hệ sau)
    layout = _bar_layout(2)
    gray = np.full((TARGET_H, TARGET_W), 255, dtype=np.uint8)
    page = _page_of("*clefG2\n*M4/4\n4a\n4b\n4a\n4g\n=\n2a\n=\n")

    def recognize(img, index, beams, tag=None):
        raise AssertionError("ô đọc đủ số đầu nốt trên ảnh: không đọc lại")

    judge = routing.Judge(False, False, "*M4/4", 2, (), (4, 1))
    assert routing._is_good(page, 1, judge)
    assert routing.reread_by_measures(1, 0, gray, layout, (0, 200), page, recognize, lambda: True, 24, judge) == (page, 0)
    # thiếu đầu nốt (ảnh có 2 nốt, kern chỉ 1) hoặc không biết số đầu nốt: vẫn là ô sai như trước
    assert not routing._is_good(page, 1, routing.Judge(False, False, "*M4/4", 2, (), (4, 2)))
    assert not routing._is_good(page, 1, routing.Judge(False, False, "*M4/4", 2))
    # ô ngắn ở giữa hệ không được nới
    middle = _page_of("*clefG2\n*M4/4\n4a\n4b\n4a\n4g\n=\n2a\n=\n1g\n=\n")
    assert not routing._is_good(middle, 1, routing.Judge(False, False, "*M4/4", 3, (), (4, 1)))


def test_judge_takes_the_edge_noteheads_of_its_own_system():
    from types import SimpleNamespace

    staff = SimpleNamespace(role="SINGLE")
    systems = [SimpleNamespace(staves=[staff], measures=2, bars_closed=True) for _ in range(2)]
    layout = SimpleNamespace(systems=systems, confident=True)
    heads = [(0, 6), (0, 1), (1, 2), (1, 8)]
    assert routing._judge(1, 1, layout, None, True, heads).edge_heads == (2, 8)
    assert routing._judge(1, 1, layout, None, False, heads).edge_heads == (None, None)
    assert routing._judge(1, 1, layout, None, True, [(0, 6), (1, 2)]).edge_heads == (None, None)  # lệch số ô


# ------------------------------------------------------------------ hợp xướng có piano, hệ piano dạo đầu


def _staves(*roles):
    return [SimpleNamespace(role=role) for role in roles]


def test_choir_staves_beside_piano_may_hold_chords_but_are_still_read_apart():
    solo = _staves("SINGLE", "PIANO", "PIANO")
    choir = _staves("SINGLE", "SINGLE", "PIANO", "PIANO")
    assert routing.voice_columns(solo) == (2,)
    assert routing.voice_columns(choir) == ()  # SATB chép gọn: mỗi khuông giọng hai bè, hợp âm là đúng
    assert routing.has_voice_and_piano(solo) and routing.has_voice_and_piano(choir)
    assert not routing.has_voice_and_piano(_staves("PIANO", "PIANO"))
    assert not routing.has_voice_and_piano(_staves("SINGLE", "SINGLE"))


def test_choir_page_with_two_part_chords_is_not_reread_for_voice_chords():
    page = merge.clean_page(1, CHOIR_CHORDS)[0]
    layout = SimpleNamespace(
        confident=True, mixed=False, staff_count=4, measure_count=None,
        systems=[SimpleNamespace(staves=_staves("SINGLE", "SINGLE", "PIANO", "PIANO"))],
    )
    assert routing.page_voice_columns(layout) == ()
    assert not routing.needs_fallback("fallback", layout, page, check_bars=False)
    # Bản giọng solo + piano: hợp âm trên khuông giọng là lỗi (model chép tay phải piano) nên vẫn đọc lại như cũ
    solo_kern = (
        "**kern\t**kern\t**kern\n*clefF4\t*clefG2\t*clefG2\n*M3/4\t*M3/4\t*M3/4\n"
        + "2.C\t2.c\t2.cc 2.ee\n=\t=\t=\n" * 3
    )
    solo = SimpleNamespace(
        confident=True, mixed=False, staff_count=3, measure_count=None,
        systems=[SimpleNamespace(staves=_staves("SINGLE", "PIANO", "PIANO"))],
    )
    assert routing.needs_fallback("fallback", solo, merge.clean_page(1, solo_kern)[0], check_bars=False)


def test_piano_intro_system_is_padded_with_voice_staves_above():
    layout = SimpleNamespace(systems=[
        SimpleNamespace(staves=_staves("PIANO", "PIANO")),
        SimpleNamespace(staves=_staves("SINGLE", "SINGLE", "PIANO", "PIANO")),
    ])
    assert routing.bottom_aligned(layout, 0) and not routing.bottom_aligned(layout, 1)
    piano = merge.clean_page(1, "**kern\t**kern\n*clefF4\t*clefG2\n*M3/4\t*M3/4\n2.C\t2.c\n=\t=\n")[0]
    padded = routing.pad_to_page(piano, 4, below=False)
    assert padded.spines == 4
    rows = [line.split("\t") for line in padded.body if line[:1].isdigit()]
    assert rows[0][:2] == ["2.C", "2.c"]  # piano vẫn ở hai cột dưới cùng
    # Mặc định (không chỉ định) vẫn theo khóa nhạc như cũ: hệ có khóa Sol thêm khuông ở dưới
    default = [line.split("\t") for line in routing.pad_to_page(piano, 4).body if line[:1].isdigit()]
    assert default[0][2:] == ["2.C", "2.c"]


def test_whole_page_tail_is_not_used_when_the_page_splits_a_staff_into_two_voices():
    """Cắt đuôi một trang có tách bè (``*^``) sẽ mất dòng tách, các dòng sau thành thừa cột và kern không đọc được."""
    from types import SimpleNamespace

    layout = SimpleNamespace(systems=[SimpleNamespace(staves=[1], measures=2)])
    judges = [routing.Judge(True, True, "*M4/4", 2)]
    broken = routing.SystemResult(_page_of("*clefG2\n*M4/4\n4a\n=\n"), 1)
    results = [broken]
    whole = _page_of(  # model đọc 4 ô trong khi ảnh chỉ đếm được 2 (bộ dò sót vạch nhịp)
        "*clefG2\n*M4/4\n*^\n4dd\t4g\n8dd\t2b\n8b\t.\n4g\t.\n4dd\t4dd\n=\t=\n4b\t4b\n8g\t2a\n8cc\t.\n4dd\t.\n4cc\t4cc\n=\t=\n"
        "4dd\t4g\n8b\t2cc\n8dd\t.\n4cc\t.\n4a\t4cc\n=\t=\n4b\t4b\n8a\t2cc\n8b\t.\n4a\t.\n4dd\t4dd\n==\t==\n"
    )
    routing.graft_whole_tail(results, layout, judges, whole)
    assert results[0] is broken
