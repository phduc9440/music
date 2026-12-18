import cv2
import numpy as np
import pytest

from app.omr import messages
from app.omr import preprocess as pp
from app.omr.layout import analyze_layout
from app.omr.model_input import to_model_array
from tests.synth import make_score_page

PHOTO = pp.PreprocessOptions(preprocess=True, binarize=True, source_type="PHOTO")


def test_output_has_transcoda_size_and_is_gray_uint8():
    # Trang có bóng đổ và nhiễu như ảnh chụp: không phải ảnh số sạch nên vẫn được nhị phân hóa
    result = pp.process_page(make_score_page(shade=True, noise=6), PHOTO, 1)
    assert not result.skipped
    assert result.image.shape == (1485, 1050)  # cao 1485 x rộng 1050
    assert result.image.dtype == np.uint8
    assert result.meta["width"] == 1050 and result.meta["height"] == 1485
    assert result.meta["binarized"] is True and result.meta["sourcePage"] == 1


@pytest.mark.parametrize("tilt", [-4.0, -1.8, 0.0, 2.0, 9.0])
def test_deskew_recovers_tilt(tilt):
    result = pp.process_page(make_score_page(tilt=tilt, noise=5), PHOTO, 1)
    # Góc phát hiện là góc nghiêng của dòng kẻ: ngược dấu với góc xoay cv2 dùng để tạo ảnh
    assert result.meta["deskewAngle"] == pytest.approx(-tilt, abs=0.2)
    # Sau khi căn thẳng, ước lượng lại trên ảnh đầu ra phải còn rất ít lệch
    residual = pp.estimate_skew(result.image)
    assert residual is not None and abs(residual) < 0.25


def test_too_tilted_is_not_rotated_and_warns():
    result = pp.process_page(make_score_page(tilt=20), PHOTO, 3)
    assert result.meta["deskewAngle"] == 0.0
    assert not result.skipped  # vẫn coi là có khuông nhạc
    assert any("vượt quá 15" in w and w.startswith("Trang 3") for w in result.warnings)


def test_blank_page_is_skipped_with_warning():
    result = pp.process_page(np.full((2400, 1700), 255, np.uint8), PHOTO, 4)
    assert result.skipped and result.image is None
    assert result.warnings == ["Trang 4 không có khuông nhạc, đã bỏ qua"]


def test_text_only_page_has_no_staff():
    page = np.full((2400, 1700), 255, np.uint8)
    for row in range(12):
        cv2.putText(page, "Lorem ipsum dolor sit amet consectetur", (100, 150 + row * 120), cv2.FONT_HERSHEY_SIMPLEX, 1.6, 0, 3)
    assert pp.process_page(page, PHOTO, 1).skipped


def test_illumination_gradient_is_flattened():
    result = pp.process_page(make_score_page(shade=True, noise=6), PHOTO, 1)
    # Nền (pixel trắng) bên trái và bên phải phải đều trắng dù ảnh gốc tối dần về bên phải
    left, right = result.image[:, 5:60], result.image[:, 900:1000]
    assert np.median(left) == 255 and np.median(right) == 255


def test_binarize_can_be_disabled():
    options = pp.PreprocessOptions(preprocess=True, binarize=False, source_type="SCAN")
    result = pp.process_page(make_score_page(tilt=1, noise=4), options, 1)
    assert result.meta["binarized"] is False
    assert len(np.unique(result.image)) > 20  # còn nhiều mức xám


def test_preprocess_false_only_resizes_and_pads():
    page = make_score_page()
    result = pp.process_page(page, pp.PreprocessOptions(preprocess=False), 1)
    assert result.image.shape == (1485, 1050)
    assert result.meta["preprocessed"] is False and result.meta["deskewAngle"] == 0.0
    # Không phát hiện khuông, không bỏ trang kể cả trang trắng
    assert not pp.process_page(np.full((500, 400), 255, np.uint8), pp.PreprocessOptions(preprocess=False), 1).skipped


def test_tall_page_is_shrunk_and_padded_right_without_cutting():
    tall = np.full((3000, 1000), 255, np.uint8)  # cao hơn tỉ lệ 1485/1050
    tall[0:10, 0:10] = 0
    tall[-10:, -10:] = 0  # góc dưới-phải
    out = pp.fit_to_canvas(tall)
    assert out.shape == (1485, 1050)
    rows, cols = np.where(out < 128)
    assert rows.max() >= 1485 - 6  # nội dung cuối trang không bị cắt
    assert cols.max() < 1050 // 2 + 50  # phần dư bên phải là nền trắng
    assert out[0, 0] == 0  # căn trên-trái


def test_short_page_is_padded_at_bottom():
    short = np.zeros((600, 1000), np.uint8)  # thấp hơn tỉ lệ -> vừa chiều rộng
    out = pp.fit_to_canvas(short)
    assert out.shape == (1485, 1050)
    assert out[0:5, :].max() == 0 and out[-5:, :].min() == 255
    assert out[:, -3:].min() == 0 or out[:, -3:].mean() < 40  # kín chiều rộng


def test_landscape_page_is_flagged():
    options = pp.PreprocessOptions(preprocess=False)
    result = pp.process_page(np.full((1000, 1500), 255, np.uint8), options, 2)
    assert result.image.shape == (1485, 1050)
    assert any("nằm ngang" in w for w in result.warnings)


def test_exif_orientation_is_applied(tmp_path):
    from PIL import Image

    image = Image.fromarray(np.full((200, 400), 255, np.uint8)).convert("RGB")
    exif = Image.Exif()
    exif[0x0112] = 6  # xoay 90° theo chiều kim đồng hồ khi hiển thị
    path = tmp_path / "photo.jpg"
    image.save(path, exif=exif)
    assert pp.load_image_gray(path).shape == (400, 200)


def test_transparent_png_is_composited_on_white(tmp_path):
    from PIL import Image

    rgba = np.zeros((300, 300, 4), np.uint8)  # toàn trong suốt (RGB đen)
    path = tmp_path / "t.png"
    Image.fromarray(rgba, "RGBA").save(path)
    assert pp.load_image_gray(path).min() == 255


def test_unreadable_image_raises(tmp_path):
    bad = tmp_path / "bad.png"
    bad.write_bytes(b"not an image")
    with pytest.raises(pp.UnreadablePage):
        pp.load_image_gray(bad)


def test_to_model_array_matches_transcoda_spec(tmp_path):
    img = np.full((1485, 1050), 255, np.uint8)
    img[0:10, 0:10] = 0
    path = tmp_path / "p.png"
    cv2.imwrite(str(path), img)
    array = to_model_array(path)
    assert array.shape == (1, 3, 1485, 1050) and array.dtype == np.float32
    assert array.min() == -1.0 and array.max() == 1.0  # đen -> -1, trắng -> 1
    assert array[0, 0, 0, 0] == -1.0 and array[0, 2, 1484, 1049] == 1.0
    assert np.array_equal(array[0, 0], array[0, 1])  # 3 kênh giống nhau


def test_to_model_array_fits_other_sizes(tmp_path):
    path = tmp_path / "small.png"
    cv2.imwrite(str(path), np.zeros((700, 500), np.uint8))
    assert to_model_array(path).shape == (1, 3, 1485, 1050)


def _screenshot_page():
    """Trang sạch có dải xám đều màu ở mép trên như ảnh chụp màn hình điện thoại."""
    page = make_score_page()
    page[:12, :] = 127
    return page


def test_strip_edge_bands_removes_uniform_gray_band_only():
    page = _screenshot_page()
    stripped = pp.strip_edge_bands(page)
    assert stripped.shape == (page.shape[0] - 12, page.shape[1])
    # Trang bình thường (có dòng kẻ khuông, nền trắng) không bị cắt gì
    clean_page = make_score_page()
    assert pp.strip_edge_bands(clean_page).shape == clean_page.shape


def test_process_page_strips_band_and_keeps_clean_source_unbinarized():
    result = pp.process_page(_screenshot_page(), PHOTO, 1)
    assert not result.skipped
    assert result.meta.get("edgeBandsStripped") is True and result.meta.get("cleanSource") is True
    assert result.meta["binarized"] is False
    assert any("dải viền" in w for w in result.warnings)
    # Không còn vạch đen sát mép trên
    assert result.image[:5, :].min() == 255


def test_is_clean_digital_rejects_shaded_photo():
    assert pp.is_clean_digital(make_score_page())
    assert not pp.is_clean_digital(make_score_page(shade=True, noise=6))


def test_is_clean_digital_accepts_jpeg_of_digital_page():
    import cv2

    page = make_score_page()
    ok, buf = cv2.imencode(".jpg", page, [cv2.IMWRITE_JPEG_QUALITY, 70])
    jpeg = cv2.imdecode(buf, cv2.IMREAD_GRAYSCALE)
    assert pp.is_clean_digital(jpeg)
    assert not pp.is_clean_digital(make_score_page(noise=6))


@pytest.mark.parametrize("tilt", [0.0, 1.5])
def test_transform_maps_input_pixels_to_output_image(tilt):
    """``PageResult.transform`` đặt một điểm của ảnh vào đúng chỗ trên ảnh 1050x1485 sau cắt viền, xoay, cắt lề, thu phóng
    (để đặt ký hiệu đọc từ PDF vector lên ảnh trang)."""
    gray = make_score_page(tilt=tilt)
    gray = np.vstack([np.full((40, gray.shape[1]), 200, np.uint8), gray])  # dải xám kiểu thanh trạng thái
    result = pp.process_page(gray, pp.PreprocessOptions(binarize=False), 1)
    assert result.transform is not None and result.transform.shape == (2, 3)

    # điểm đánh dấu: một chấm tròn đen ở khoảng trống giữa hệ 2 và hệ 3 (trong khung nội dung nên không đổi cách cắt lề)
    point = (int(gray.shape[1] * 0.5), 40 + int(2400 * (0.08 + 0.21 * 1.8)))
    marked = gray.copy()
    cv2.circle(marked, point, 9, 0, -1)
    after = pp.process_page(marked, pp.PreprocessOptions(binarize=False), 1)
    diff = (result.image.astype(int) - after.image.astype(int)) > 60
    ys, xs = np.nonzero(diff)
    expected = result.transform @ np.array([point[0], point[1], 1.0])
    assert abs(xs.mean() - expected[0]) < 2.0 and abs(ys.mean() - expected[1]) < 2.0


def test_transform_without_preprocessing_is_a_plain_scale():
    gray = make_score_page()
    result = pp.process_page(gray, pp.PreprocessOptions(preprocess=False), 1)
    scale = pp.TARGET_H / gray.shape[0] if gray.shape[0] / gray.shape[1] > pp.TARGET_H / pp.TARGET_W else pp.TARGET_W / gray.shape[1]
    assert np.allclose(result.transform[:, :2], np.diag([scale, scale]), atol=1e-3)


def test_short_staff_on_straight_page_is_not_rotated_or_skipped():
    """Đoạn nhạc ngắn (một khuông, chưa tới nửa bề rộng trang, dòng kẻ mảnh): trang thẳng phải giữ nguyên góc 0."""
    page = np.full((2970, 2100), 255, np.uint8)
    for line in range(5):
        cv2.line(page, (50, 176 + 18 * line), (900, 176 + 18 * line), 0, 1)
    assert abs(pp.estimate_skew(page)) < 0.05
    result = pp.process_page(page, PHOTO, 1)
    assert not result.skipped and result.meta["deskewAngle"] == 0.0


def _photo_on_table(shadow: bool = False) -> tuple[np.ndarray, tuple[int, int, int, int]]:
    """Trang nhạc chụp trên mặt bàn tối lốm đốm: tờ giấy chiếm phần giữa, chạm mép trên ảnh; ``shadow`` thêm bóng đổ
    hình bầu dục làm tối một mảng lớn của tờ giấy (bóng điện thoại/tay người chụp). Trả ``(ảnh, khung giấy)``."""
    rng = np.random.default_rng(3)
    page = make_score_page(width=1400, height=1980).astype(np.float32) * 0.85  # giấy hơi xám như ảnh chụp
    height, width = 2600, 2000
    table = rng.normal(70, 18, (height // 8, width // 8)).clip(0, 255).astype(np.uint8)
    photo = cv2.resize(table, (width, height), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    top, left = 0, 260
    photo[top : top + page.shape[0], left : left + page.shape[1]] = page
    if shadow:
        mask = np.zeros((height, width), np.float32)
        cv2.ellipse(mask, (left, top + 1200), (700, 900), 0, 0, 360, 1.0, -1)
        mask = cv2.GaussianBlur(mask, (0, 0), 60)
        photo *= 1.0 - 0.35 * mask
    return photo.clip(0, 255).astype(np.uint8), (top, top + page.shape[0], left, left + page.shape[1])


@pytest.mark.parametrize("shadow", [False, True])
def test_photo_is_cropped_to_the_sheet_of_paper(shadow):
    photo, (top, bottom, left, right) = _photo_on_table(shadow)
    box = pp._paper_box(photo)
    assert box is not None
    y0, y1, x0, x1 = box
    tolerance = 0.02 * photo.shape[0]
    assert y0 <= top + tolerance and abs(y1 - bottom) <= tolerance
    assert abs(x0 - left) <= tolerance and abs(x1 - right) <= tolerance

    result = pp.process_page(photo, PHOTO, 1)
    assert result.meta.get("paperCropped") is True
    cropped = [w for w in result.warnings if "mép tờ giấy" in w]
    assert cropped and messages.warning_item(cropped[0])["code"] == "PAGE_PAPER_CROPPED"
    # mặt bàn không còn thành mảng mực: bố cục thấy đủ 4 hệ piano và nhạc vẫn chiếm gần hết bề rộng ảnh
    layout = analyze_layout(result.image)
    assert layout.staff_counts == [2, 2, 2, 2]
    staves = [staff for system in layout.systems for staff in system.staves]
    assert max(s.right for s in staves) - min(s.left for s in staves) > 0.8 * pp.TARGET_W


def test_paper_crop_leaves_pages_without_background_alone():
    assert pp._paper_box(make_score_page()) is None
    assert pp._paper_box(make_score_page(shade=True, noise=6)) is None  # chỉ tối dần về một bên, không có nền
    result = pp.process_page(make_score_page(shade=True, noise=6), PHOTO, 1)
    assert "paperCropped" not in result.meta
