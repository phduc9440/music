"""Dò vạch nhịp, đếm ô nhịp từng hệ (app/omr/barlines.py) trên trang tổng hợp đã qua tiền xử lý như trong pipeline."""

import json

from app.omr.layout import analyze_layout
from app.omr.preprocess import PreprocessOptions, process_page
from tests.synth import make_melody_page, make_score_page, make_vocal_page


def page_image(gray):
    result = process_page(gray, PreprocessOptions(source_type="SCAN"), 1)
    assert result.image is not None
    return result.image


def test_melody_page_counts_measures_per_system():
    layout = analyze_layout(page_image(make_melody_page(measures=(4, 5, 3))))
    assert layout.measure_counts == [4, 5, 3]
    assert layout.bars_confident
    assert layout.measure_count == 12


def test_stems_spanning_the_staff_clef_and_flags_are_not_barlines():
    # mỗi ô có một nốt trắng thân phủ kín khuông, một nốt móc đơn có cờ; hệ nào cũng có khóa Sol giả vượt khỏi khuông
    layout = analyze_layout(page_image(make_melody_page(measures=(2, 6))))
    assert layout.measure_counts == [2, 6]
    for system in layout.systems:
        assert len(system.barlines) == system.measures
        assert system.barlines == sorted(system.barlines)


def test_final_double_barline_counts_once():
    single = analyze_layout(page_image(make_melody_page(measures=(3,), final_double=False)))
    double = analyze_layout(page_image(make_melody_page(measures=(3,), final_double=True)))
    assert single.measure_counts == double.measure_counts == [3]


def test_system_without_closing_barline_is_not_trusted():
    layout = analyze_layout(page_image(make_melody_page(measures=(4, 3), close_last=False)))
    assert layout.measure_counts == [4, 3]  # vẫn đếm (thêm 1 cho ô chưa đóng)
    assert not layout.systems[1].bars_closed
    assert not layout.bars_confident
    assert layout.measure_count is None


def test_vocal_and_piano_systems_agree_across_staves():
    layout = analyze_layout(page_image(make_vocal_page(bars=4)))
    assert layout.staff_counts == [3, 3, 3, 3]
    assert layout.measure_counts == [4, 4, 4, 4]
    assert layout.measure_count == 16


def test_grand_staff_barlines():
    layout = analyze_layout(page_image(make_vocal_page(staves=2, bars=3)))
    assert layout.measure_counts == [3, 3, 3, 3]
    assert layout.bars_confident


def test_pages_without_barlines_keep_old_behaviour():
    for gray in (make_vocal_page(), make_score_page()):
        layout = analyze_layout(page_image(gray))
        assert layout.confident  # bố cục khuông vẫn tin được như trước
        assert not layout.bars_confident
        assert layout.measure_count is None


def test_layout_json_has_measure_fields():
    data = json.loads(analyze_layout(page_image(make_melody_page(measures=(2, 3)))).to_json())
    assert data["measureCount"] == 5
    assert [s["measures"] for s in data["systems"]] == [2, 3]
    assert all(s["barsClosed"] for s in data["systems"])
    assert all(len(s["barlines"]) == s["measures"] for s in data["systems"])


def test_closing_barline_beyond_a_shortened_staff_is_kept():
    # bản quét cũ: dòng kẻ của một hệ đứt sớm hơn vạch kết; mép phải theo các hệ khác của trang
    image = page_image(make_melody_page(measures=(3, 3)))
    layout = analyze_layout(image)
    assert layout.measure_counts == [3, 3]
    system = layout.systems[1]
    top, bottom = int(system.top), int(system.bottom)
    last = system.barlines[-1]
    broken = image.copy()
    broken[top - 2 : bottom + 3, last - 40 : last - 4] = 0 if image.max() == 1 else 255  # xóa đoạn dòng kẻ cuối hệ
    after = analyze_layout(broken)
    assert after.measure_counts == [3, 3]
    assert after.systems[1].bars_closed


def _grand_staff_geometry():
    """Tọa độ của :func:`tests.synth.make_vocal_page` (mặc định, ``staves=2, bars=3``): đáy dòng kẻ trên của từng khuông,
    khoảng dòng kẻ, vạch nhịp giữa hệ, mép phải."""
    width, height, spacing = 1700, 2400, 16
    left, right = int(width * 0.08), int(width * 0.94)
    top = int(height * 0.06)
    system_height = int((height * 0.88) / 4)
    staff_gap = int(system_height / 2.6)
    step = (right - left - 140) // 12
    spots = [left + 90 + int((k + 0.5) * step) for k in range(12)]
    xs = [spots[round((i + 1) * 12 / 3) - 1] for i in range(2)]
    bases = [(top + s * system_height, top + s * system_height + staff_gap) for s in range(4)]
    return bases, spacing, xs, right


def test_grand_staff_barlines_with_notes_touching_both_sides():
    # piano dày nốt: đầu nốt in sát cả hai bên vạch ở cả hai khuông, mực ở các góc làm mọi ứng viên thành "yếu"/bị loại;
    # vạch nối liền qua khe giữa hai khuông vẫn phải được đếm
    import cv2  # noqa: PLC0415

    gray = make_vocal_page(staves=2, bars=3)
    bases, spacing, xs, _right = _grand_staff_geometry()
    for pair in bases:
        for base in pair:
            for x in xs:
                cv2.ellipse(gray, (x + 15, base + 4 * spacing), (10, 7), -20, 0, 360, 0, -1)
                cv2.ellipse(gray, (x - 15, base), (10, 7), -20, 0, 360, 0, -1)
                cv2.ellipse(gray, (x + 15, base), (10, 7), -20, 0, 360, 0, -1)
    layout = analyze_layout(page_image(gray))
    assert layout.measure_counts == [3, 3, 3, 3]


def test_start_line_of_facing_page_is_not_a_barline():
    # ảnh scan hai trang sách: nét dọc đầu hệ của trang bên cạnh nối liền grand staff nhưng bên trái là khoảng trắng
    import cv2  # noqa: PLC0415

    gray = make_vocal_page(staves=2, bars=3)
    bases, spacing, xs, right = _grand_staff_geometry()
    edge = (xs[1] + right) // 2
    for upper, lower in bases:
        gray[upper - 6 : lower + 4 * spacing + 6, edge - 160 : edge - 2] = 255
        cv2.line(gray, (edge, upper), (edge, lower + 4 * spacing), 0, 3)
    layout = analyze_layout(page_image(gray))
    assert layout.measure_counts == [3, 3, 3, 3]


def test_vertical_stroke_right_after_a_barline_is_not_an_extra_measure():
    # Silent Night (bản hợp xướng có đệm): ngoặc "[" đánh dấu đoạn đệm tùy chọn chỉ ở hai khuông piano, sát vạch nhịp
    from app.omr.barlines import _drop_slivers  # noqa: PLC0415

    bar = {"first": 318, "last": 318, "staves": {0, 1, 2, 3}}
    bracket = {"first": 336, "last": 336, "staves": {2, 3}}
    nxt = {"first": 484, "last": 484, "staves": {0, 1, 2, 3}}
    assert _drop_slivers([bar, bracket, nxt], 10.5) == [bar, nxt]
    assert _drop_slivers([bracket, bar, nxt], 10.5) == [bar, nxt]  # giữ vạch có ở nhiều khuông hơn
    real = {"first": 345, "last": 345, "staves": {0, 1, 2, 3}}  # cách 2,6 khoảng dòng kẻ: ô hẹp nhưng có thật
    assert _drop_slivers([bar, real], 10.5) == [bar, real]


def _with_courtesy_tail(gray, length_interlines, double=True):
    """Hệ cuối kéo dài khuông thêm ``length_interlines`` khoảng dòng kẻ sau vạch cuối, có vài "dấu giáng" (hóa biểu
    nhắc trước khi đổi giọng ở cuối hệ). ``double=False``: xóa nét dày của vạch kết, chỉ còn vạch đơn."""
    import cv2  # noqa: PLC0415

    import numpy as np  # noqa: PLC0415

    spacing, right = 16, int(gray.shape[1] * 0.94)
    page = np.hstack([gray, np.full((gray.shape[0], 260), 255, np.uint8)])  # chỗ cho đoạn khuông kéo dài
    rows = [y for y in range(page.shape[0]) if (page[y, right - 40 : right - 20] < 128).all()]
    base = rows[-10] if len(rows) >= 10 else rows[0]
    lines = sorted({y for y in rows if y >= base - 1})[:10]
    top = min(lines)
    if not double:
        page[top - 2 : top + 4 * spacing + 3, right - 12 : right + 8] = 255
    end = right + int(length_interlines * spacing)
    for k in range(5):
        cv2.line(page, (right, top + k * spacing), (end, top + k * spacing), 0, 2)
    for j in range(3):  # dấu giáng: thân dọc + bụng nhỏ
        x = right + 22 + j * 14
        cv2.line(page, (x, top + spacing // 2), (x, top + 3 * spacing), 0, 2)
        cv2.ellipse(page, (x + 5, top + 3 * spacing - 5), (5, 5), 0, 0, 360, 0, 2)
    return page


def test_courtesy_key_signature_after_a_double_barline_does_not_open_a_measure():
    base = make_melody_page(measures=(4, 3), final_double=True)
    layout = analyze_layout(page_image(_with_courtesy_tail(base, 4.5)))
    assert layout.measure_counts == [4, 3] and layout.systems[1].bars_closed and layout.bars_confident


def test_short_tail_after_a_single_barline_or_a_long_tail_stays_open():
    base = make_melody_page(measures=(4, 3), final_double=True)
    single = analyze_layout(page_image(_with_courtesy_tail(base, 4.5, double=False)))
    assert not single.systems[1].bars_closed  # sau vạch đơn: có thể là ô thật chưa có vạch đóng
    long_tail = analyze_layout(page_image(_with_courtesy_tail(base, 12)))
    assert not long_tail.systems[1].bars_closed


def test_time_signature_stroke_on_one_staff_of_a_grand_staff_is_not_a_barline():
    # "Proud of you" (ảnh): nét dọc của hai số 4 chồng nhau ở khuông trên phủ kín khuông như một vạch mảnh, hệ đầu thành 5 ô
    import cv2  # noqa: PLC0415

    gray = make_vocal_page(staves=2, bars=3)
    bases, spacing, _xs, _right = _grand_staff_geometry()
    upper, _lower = bases[0]
    x = int(gray.shape[1] * 0.08) + 45
    cv2.line(gray, (x, upper), (x, upper + 4 * spacing), 0, 2)
    layout = analyze_layout(page_image(gray))
    assert layout.measure_counts == [3, 3, 3, 3]


def test_unlinked_barlines_of_separate_staves_are_kept():
    # hệ hai khuông hát riêng (vạch không nối qua khe): giữ cả vạch chỉ dò được ở một khuông
    from app.omr.barlines import _drop_strays  # noqa: PLC0415

    a = {"first": 300, "last": 300, "staves": {0, 1}, "linked": False}
    b = {"first": 500, "last": 500, "staves": {0}, "linked": False}
    c = {"first": 700, "last": 700, "staves": {0, 1}, "linked": False}
    assert _drop_strays([a, b, c], 2) == [a, b, c]
    linked = [dict(a, linked=True), b, dict(c, linked=True)]
    assert _drop_strays(linked, 2) == [linked[0], linked[2]]
