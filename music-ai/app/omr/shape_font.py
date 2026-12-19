"""Nhận ra ký hiệu của font nhạc theo HÌNH DẠNG glyph khi mã ký tự không theo bảng nào (O-13).

Có PDF vẽ nốt nhạc bằng font nhạc nhưng mã ký tự vô nghĩa: Encore in qua trình điều khiển máy in của Adobe (PScript, Acrobat
Distiller) đổi tên font thành ``MSTT31938a...`` và đánh lại mã theo thứ tự glyph xuất hiện trong bài (``U+0001``...
``U+001D``), nên cùng một đầu nốt đen ở file này là ``U+0008`` còn file khác là mã khác. Bảng Sonata/SMuFL của
:mod:`app.omr.glyphs` không dùng được, và vì tên font không có trong danh sách nên cả trang bị coi là không có nhạc: mọi bước
dùng ký hiệu PDF (sửa cao độ, số chấm dôi, dấu hóa) đều tắt.

Font nhúng trong PDF vẫn chứa nguyên hình dạng từng glyph, nên đọc đường viền glyph (``fontTools``) rồi phân loại theo hình:
đầu nốt đen là một khối đặc, hơi dẹt (rộng hơn cao 1,05–1,4 lần, kín 65–85%); đầu nốt trắng cùng cỡ nhưng rỗng; chấm dôi là
chấm nhỏ; khóa Sol cao hơn năm khoảng dòng kẻ; dấu giáng/thăng/bình cao gấp hai tới ba khoảng... Mọi kích thước tính theo
chiều cao đầu nốt đen của chính font đó (một khoảng dòng kẻ) nên không phụ thuộc cỡ chữ.

Chỉ nhận một font là font nhạc khi tìm được đầu nốt đen làm mốc và ít nhất hai loại ký hiệu khác (đầu nốt trắng, khóa, dấu
lặng, dấu hóa, chấm); font chữ thường (Times, Minion...) không có hình đầu nốt nên bị loại. Glyph không phân loại chắc
chắn thì bỏ (None), thà thiếu còn hơn nhận nhầm: :func:`app.omr.glyphs.build_page` còn kiểm lại đầu nốt trên ảnh.
"""

from __future__ import annotations

import hashlib
import io
import logging
from dataclasses import dataclass
from typing import Optional

import cv2
import numpy as np

log = logging.getLogger(__name__)

HEAD, DOT, ACCIDENTAL, CLEF, REST = "head", "dot", "accidental", "clef", "rest"
"""Trùng các hằng cùng tên ở :mod:`app.omr.glyphs` (không import để tránh vòng)."""

MAX_GLYPHS = 700
"""Font nhúng nhiều glyph hơn số này (font chữ đủ bộ) không phải font nhạc đã cắt gọn: bỏ qua cho nhanh."""

MAX_FONT_BYTES = 2_000_000

_SMALL_FONT_GLYPHS = 12
"""Font có không quá chừng này glyph (font con của nốt hoa mỹ, dấu nhấn...) chỉ cần có đầu nốt."""

_RASTER = 32
"""Số điểm ảnh trên một khoảng dòng kẻ khi vẽ glyph để đo."""

_CACHE: dict[str, Optional["FontGeometry"]] = {}


@dataclass(frozen=True)
class _Shape:
    """Số đo của một glyph, đơn vị khoảng dòng kẻ (chiều cao đầu nốt đen) trừ ``fill``/``contours``."""

    x0: float
    y0: float
    x1: float
    y1: float
    contours: int
    fill: float
    """Tỉ lệ mực trong khung bao (0..1), tính bằng chẵn-lẻ nên lỗ rỗng không tính."""
    mask: np.ndarray
    small: int = 0
    """Số đường viền nhỏ (cả rộng lẫn cao <= nửa khoảng dòng kẻ): hai chấm của khóa Fa."""

    @property
    def w(self) -> float:
        return self.x1 - self.x0

    @property
    def h(self) -> float:
        return self.y1 - self.y0


# ====================================================================== đọc font nhúng


def geometries_for_page(page, only: Optional[set[str]] = None) -> dict[str, "FontGeometry"]:
    """``{tên font: hình học}`` của các font nhạc nhúng trong trang PyMuPDF; rỗng nếu không có ``fontTools`` hoặc không font nào
    phân loại được. ``only``: chỉ thử các font có tên này (tên không tiền tố font con). Không bao giờ ném lỗi."""
    try:
        from fontTools import version as _unused  # noqa: F401, PLC0415
    except ImportError:
        return {}
    try:
        document = page.parent
        fonts = page.get_fonts(full=True)
    except Exception:  # noqa: BLE001
        return {}
    out: dict[str, FontGeometry] = {}
    for font in fonts:
        xref, extension, base = font[0], font[1], font[3]
        if extension not in ("cff", "ttf", "otf"):
            continue
        name = base.split("+", 1)[-1]
        if name in out or (only is not None and name not in only):
            continue
        try:
            _name, _ext, _type, data = document.extract_font(xref)
        except Exception:  # noqa: BLE001
            continue
        if not data or len(data) > MAX_FONT_BYTES:
            continue
        digest = hashlib.sha1(data).hexdigest()
        if digest not in _CACHE:
            try:
                _CACHE[digest] = analyse_font(data, extension)
            except Exception:  # noqa: BLE001 - font lạ: coi như không phải font nhạc
                log.debug("Không phân loại được font %s", name, exc_info=True)
                _CACHE[digest] = None
        if _CACHE[digest] is not None:
            out[name] = _CACHE[digest]  # type: ignore[assignment]
    return out


def table_of(geometry: "FontGeometry") -> dict[str, tuple[str, str]]:
    """Bảng ``ký tự -> (loại, chi tiết)`` cho bằng chứng đầu nốt (chỉ đầu nốt, chấm dôi, dấu hóa, khóa, dấu lặng)."""
    return {
        char: (info.kind, info.detail) for char, info in geometry.glyphs.items()
        if info.kind in (HEAD, DOT, ACCIDENTAL, CLEF, REST)
    }


def tables_for_page(page, only: Optional[set[str]] = None) -> dict[str, dict[str, tuple[str, str]]]:
    """Như :func:`geometries_for_page` nhưng chỉ trả bảng ``ký tự -> (loại, chi tiết)``."""
    return {name: table_of(geometry) for name, geometry in geometries_for_page(page, only).items()}


@dataclass(frozen=True)
class GlyphInfo:
    """Một glyph đã phân loại, kèm khung bao theo đơn vị font (để dựng lại nét vẽ: thân nốt, dòng kẻ...)."""

    kind: str
    detail: str
    box: tuple[float, float, float, float]
    """``(x0, y0, x1, y1)`` đơn vị font, ``y`` hướng lên, gốc glyph ở ``(0, 0)``."""
    composite: str = ""
    """``"down"``/``"up"``: đầu nốt + thân (+ đuôi) trong một glyph; thân hướng xuống/lên."""
    flags: int = 0
    """Số đuôi của glyph nốt liền thân."""
    parts: tuple[tuple[float, float, float, float], ...] = ()
    """Khung bao từng đường viền (vạch nhịp kép/kết thúc gồm nét mảnh và nét dày), đơn vị font."""


@dataclass(frozen=True)
class FontGeometry:
    em: float
    """Số đơn vị font trên một cỡ chữ (thường 1000)."""
    unit: float
    """Đơn vị font của một khoảng dòng kẻ (chiều cao đầu nốt đen)."""
    glyphs: dict[str, GlyphInfo]


def classify_font(data: bytes, extension: str) -> dict[str, tuple[str, str]]:
    """Bảng ``ký tự -> (loại, chi tiết)`` của một font nhúng; rỗng nếu đó không phải font nhạc. Chỉ gồm các loại ký hiệu mà
    bằng chứng đầu nốt dùng (đầu nốt, chấm dôi, dấu hóa, khóa, dấu lặng)."""
    geometry = analyse_font(data, extension)
    return table_of(geometry) if geometry is not None else {}


def analyse_font(data: bytes, extension: str) -> Optional[FontGeometry]:
    """Phân loại đầy đủ (kể cả thân nốt, đuôi, dòng kẻ, vạch nhịp, chữ số) cùng hình học; None nếu không phải font nhạc."""
    names = _char_glyph_names(data, extension)
    if not names or len(names) > MAX_GLYPHS:
        return None
    shapes = {char: _measure(outline) for char, outline in names.items()}
    shapes = {char: shape for char, shape in shapes.items() if shape is not None}
    unit = _head_height(shapes)
    if unit is None:
        return None
    glyphs: dict[str, GlyphInfo] = {}
    for char, measured in shapes.items():
        shape, scale = _normalise(measured, unit)
        found = _classify(shape, scale)
        if found is None:
            found = _classify_structure(shape)
        if found is None:
            continue
        kind, detail, composite, flags = found
        box = tuple(float(v) for v in measured[1])
        parts = tuple(
            (min(p[0] for p in c), min(p[1] for p in c), max(p[0] for p in c), max(p[1] for p in c)) for c in measured[0]
        ) if kind in (BAR, STAFF) else ()
        glyphs[char] = GlyphInfo(kind, detail, box, composite, flags, parts)  # type: ignore[arg-type]
    kinds = {info.kind for info in glyphs.values() if info.kind in (HEAD, DOT, ACCIDENTAL, CLEF, REST)}
    if HEAD not in kinds:
        return None
    # font đầy đủ: đầu nốt + ít nhất hai loại khác. Font con nhỏ (nốt hoa mỹ in cỡ nhỏ chỉ có vài glyph: đầu nốt, thân,
    # đuôi) không thể có ba loại nhưng một glyph đầu nốt đặc kín đúng hình đã đủ để biết đó là nốt nhạc
    if len(kinds) < 3 and len(names) > _SMALL_FONT_GLYPHS:
        return None
    return FontGeometry(_FONT_EM, unit, glyphs)


_FONT_EM = 1000.0
"""Font Type 1 nhúng trong PDF luôn có ma trận 0,001 (1000 đơn vị trên một cỡ chữ)."""


def _char_glyph_names(data: bytes, extension: str) -> dict[str, list[list[tuple[float, float]]]]:
    """``{ký tự: các đường viền (đa giác)}``. Font CFF trần (Type1C) mã hóa theo thứ tự ``Encoding`` dựng sẵn, TrueType/OpenType
    theo bảng ``cmap`` Unicode."""
    from fontTools.pens.recordingPen import RecordingPen  # noqa: PLC0415

    out: dict[str, list[list[tuple[float, float]]]] = {}
    if extension == "cff":
        from fontTools.cffLib import CFFFontSet  # noqa: PLC0415

        font_set = CFFFontSet()
        font_set.decompile(io.BytesIO(data), None)
        top = font_set[font_set.fontNames[0]]
        strings = top.CharStrings
        encoding = getattr(top, "Encoding", None)
        if not isinstance(encoding, list):
            return {}  # "StandardEncoding"/"ExpertEncoding": font chữ thường
        for code, glyph in enumerate(encoding):
            if code == 0 or glyph == ".notdef" or glyph not in strings:
                continue
            pen = RecordingPen()
            strings[glyph].draw(pen)
            out[chr(code)] = _flatten(pen.value)
        return out
    from fontTools.ttLib import TTFont  # noqa: PLC0415

    font = TTFont(io.BytesIO(data), lazy=True)
    cmap = font.getBestCmap() or {}
    glyphs = font.getGlyphSet()
    for code, glyph in cmap.items():
        if glyph == ".notdef" or glyph not in glyphs:
            continue
        pen = RecordingPen()
        glyphs[glyph].draw(pen)
        out[chr(code)] = _flatten(pen.value)
    return out


def _flatten(operations) -> list[list[tuple[float, float]]]:
    """Đường viền dạng lệnh vẽ -> các đa giác (đường cong chia thành đoạn thẳng ngắn)."""
    contours: list[list[tuple[float, float]]] = []
    current: list[tuple[float, float]] = []
    for op, args in operations:
        if op == "moveTo":
            if len(current) > 2:
                contours.append(current)
            current = [tuple(args[0])]
        elif op == "lineTo":
            current.append(tuple(args[0]))
        elif op == "curveTo" and current:
            p0 = current[-1]
            p1, p2, p3 = args
            for step in range(1, 9):
                t = step / 8.0
                u = 1.0 - t
                current.append((
                    u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0],
                    u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1],
                ))
        elif op == "qCurveTo":
            # chuỗi điểm điều khiển TrueType: giữa hai điểm điều khiển liền nhau có điểm trên đường ngầm ở trung điểm
            controls = list(args[:-1])
            ends = args[-1]
            if ends is None:
                # đường viền kín toàn điểm điều khiển (không có moveTo): bắt đầu và kết thúc ở trung điểm cuối-đầu
                if len(current) > 2:
                    contours.append(current)
                if not controls:
                    continue
                ends = ((controls[-1][0] + controls[0][0]) / 2.0, (controls[-1][1] + controls[0][1]) / 2.0)
                current = [ends]
            elif not current:
                continue
            start = current[-1]
            for index, control in enumerate(controls):
                end = ends if index == len(controls) - 1 else (
                    (control[0] + controls[index + 1][0]) / 2.0, (control[1] + controls[index + 1][1]) / 2.0)
                for step in range(1, 7):
                    t = step / 6.0
                    u = 1.0 - t
                    current.append((u * u * start[0] + 2 * u * t * control[0] + t * t * end[0],
                                    u * u * start[1] + 2 * u * t * control[1] + t * t * end[1]))
                start = end
        elif op in ("closePath", "endPath"):
            if len(current) > 2:
                contours.append(current)
            current = []
    if len(current) > 2:
        contours.append(current)
    return contours


# ====================================================================== đo hình


def _measure(contours: list[list[tuple[float, float]]]) -> Optional[tuple[list, tuple[float, float, float, float]]]:
    """``(các đường viền, khung bao)``; None nếu glyph trống."""
    if not contours:
        return None
    xs = [p[0] for c in contours for p in c]
    ys = [p[1] for c in contours for p in c]
    box = (min(xs), min(ys), max(xs), max(ys))
    if box[2] - box[0] <= 0 or box[3] - box[1] <= 0:
        return None
    return contours, box


def _head_height(shapes: dict) -> Optional[float]:
    """Chiều cao (đơn vị font) của đầu nốt đen: mốc một khoảng dòng kẻ. Đầu nốt đen là glyph một đường viền, rộng hơn cao
    1,05–1,4 lần, kín 65–85% khung bao (hình elip đặc kín 78%). Chọn kích thước xuất hiện nhiều nhất trong các glyph thỏa."""
    candidates: list[float] = []
    for contours, box in shapes.values():
        if len(contours) != 1:
            continue
        w, h = box[2] - box[0], box[3] - box[1]
        if h <= 0 or not 1.05 <= w / h <= 1.4:
            continue
        area = abs(_polygon_area(contours[0]))
        if 0.65 <= area / (w * h) <= 0.87:
            candidates.append(h)
    if not candidates:
        return None
    candidates.sort()
    return candidates[len(candidates) // 2]


def _polygon_area(points: list[tuple[float, float]]) -> float:
    total = 0.0
    for (x0, y0), (x1, y1) in zip(points, points[1:] + points[:1]):
        total += x0 * y1 - x1 * y0
    return total / 2.0


def _normalise(measured: tuple, unit: float) -> tuple[_Shape, float]:
    contours, box = measured
    scale = _RASTER / unit
    x0, y0, x1, y1 = box
    width = max(1, int(round((x1 - x0) * scale)))
    height = max(1, int(round((y1 - y0) * scale)))
    mask = np.zeros((height + 2, width + 2), dtype=np.uint8)
    for contour in contours:
        layer = np.zeros_like(mask)
        points = np.array([[(x - x0) * scale + 1, (y1 - y) * scale + 1] for x, y in contour], dtype=np.float32)
        cv2.fillPoly(layer, [np.round(points * 16).astype(np.int32)], 1, lineType=cv2.LINE_8, shift=4)
        mask ^= layer  # chẵn-lẻ: lỗ rỗng của đầu nốt trắng, dấu hóa
    fill = float(mask.mean() * mask.size / ((width + 2) * (height + 2))) if mask.size else 0.0
    small = sum(
        1 for c in contours
        if max(p[0] for p in c) - min(p[0] for p in c) <= 0.5 * unit and max(p[1] for p in c) - min(p[1] for p in c) <= 0.5 * unit
    )
    shape = _Shape(x0 / unit, y0 / unit, x1 / unit, y1 / unit, len(contours), fill, mask, small)
    return shape, scale


# ====================================================================== phân loại


def _classify(shape: _Shape, scale: float) -> Optional[tuple[str, str, str, int]]:
    """``(loại, chi tiết, kiểu liền thân, số đuôi)`` của glyph, hoặc None."""
    w, h = shape.w, shape.h
    aspect = w / h if h else 0.0
    # --- đầu nốt: cao ~1 khoảng, rộng 1,05–2 khoảng
    if 0.85 <= h <= 1.3 and 1.0 <= w <= 2.1 and shape.y0 < 0 < shape.y1 and abs(shape.y0 + shape.y1) < 0.35:
        if shape.contours == 1 and shape.fill >= 0.6 and w <= 1.45:
            return HEAD, "black", "", 0
        if shape.contours >= 2 and w <= 1.5:
            return HEAD, "half", "", 0
        if shape.contours >= 2 and w > 1.5:
            return HEAD, "whole", "", 0
    # --- nốt móc liền thân (đầu + thân + đuôi trong một glyph): đầu nốt nằm ở gốc glyph, thân dài một phía
    if shape.contours == 1 and 1.1 <= w <= 1.5 and h >= 1.8 and _head_at_origin(shape):
        down = shape.y0 <= -1.5
        return HEAD, "black", "down" if down else "up", _composite_flags(shape, down)
    # --- chấm dôi: chấm tròn nhỏ
    if shape.contours == 1 and 0.2 <= w <= 0.55 and 0.2 <= h <= 0.55 and 0.8 <= aspect <= 1.25 and shape.fill >= 0.6:
        return DOT, "", "", 0
    # --- khóa
    if shape.contours >= 3 and h >= 5.0:
        return CLEF, "G", "", 0
    if shape.small >= 2 and 2.4 <= h <= 4.4 and 1.4 <= w <= 3.6 and shape.y0 >= -0.4:
        return CLEF, "F", "", 0
    # --- dấu lặng nốt trắng/tròn: thanh chữ nhật dẹt, đặc kín; trắng ngồi trên dòng kẻ, tròn treo dưới dòng kẻ
    on_origin = shape.y0 <= 0.05 and shape.y1 >= -0.05
    if on_origin and shape.contours == 1 and shape.fill >= 0.88 and 0.8 <= w <= 1.7 and 0.3 <= h <= 0.7 and shape.x0 <= 0.2:
        return REST, "h" if shape.y0 >= -0.05 else "w", "", 0
    # --- dấu lặng nốt đen/móc: một nét cao hoặc nét móc, sát gốc glyph bên trái
    if on_origin and shape.contours == 1 and shape.x0 <= 0.2 and 0.6 <= w <= 1.4:
        if 2.2 <= h <= 3.6:
            return REST, "q", "", 0
        if 1.5 <= h <= 2.3 and shape.y1 <= 0.6:
            return REST, "8", "", 0
    # --- dấu hóa: cao 2–3,3 khoảng, hẹp
    if 1.9 <= h <= 3.4 and 0.45 <= w <= 1.2 and shape.contours <= 5:
        detail = _accidental(shape)
        if detail:
            return ACCIDENTAL, detail, "", 0
    return None


STAFF, STEM, BAR, FLAG, DIGIT = "staff", "stem", "bar", "flag", "digit"


def _classify_structure(shape: _Shape) -> Optional[tuple[str, str, str, int]]:
    """Ký hiệu cấu trúc: năm dòng kẻ một đoạn, thân nốt, vạch nhịp, đuôi, chữ số."""
    w, h = shape.w, shape.h
    if shape.contours == 5 and w >= 3.0 and 3.5 <= h <= 4.6:
        return STAFF, "", "", 0
    if shape.contours == 1 and w <= 0.15 and shape.fill >= 0.7:
        if h >= 3.5:
            return BAR, "", "", 0
        if h >= 0.8:
            return STEM, "up" if shape.y0 >= -0.1 else "down", "", 0
    if shape.contours == 2 and h >= 3.5 and 0.5 <= w <= 1.6:
        return BAR, "final", "", 0
    if shape.contours in (1, 2) and 0.9 <= w <= 1.3 and 2.4 <= h <= 3.6 and shape.fill <= 0.35:
        if shape.y0 >= 0.15:
            return FLAG, "up", "", shape.contours
        if shape.y1 <= -0.15:
            return FLAG, "down", "", shape.contours
    if 1.6 <= h <= 2.2 and abs(shape.y0 + shape.y1) < 0.3 and 0.9 <= w <= 2.0 and 0.3 <= shape.fill <= 0.7:
        value = _digit_value(shape)
        if value is not None:
            return DIGIT, str(value), "", 0
    return None


def _composite_flags(shape: _Shape, down: bool) -> int:
    """Số đuôi của nốt liền thân: mực ở một phần ba đầu thân (phía xa đầu nốt) rộng hơn thân thì có đuôi; 0 nếu chỉ có thân."""
    mask = shape.mask.astype(bool)
    rows = mask.shape[0]
    tail = mask[-rows // 3 :] if down else mask[: rows // 3]
    if tail.size == 0:
        return 0
    spread = float(tail.any(axis=0).sum()) / max(1, mask.shape[1] - 2)
    if spread < 0.25:
        return 0
    return 2 if float(tail.mean()) > 0.45 and spread > 0.7 else 1


_DIGIT_TEMPLATES: dict[int, np.ndarray] = {}


def _digit_templates() -> dict[int, np.ndarray]:
    """Mặt nạ chuẩn của chữ số 0-9 vẽ từ font DejaVu Serif Bold (đi kèm matplotlib), cùng kích thước 24x32."""
    if _DIGIT_TEMPLATES:
        return _DIGIT_TEMPLATES
    import os  # noqa: PLC0415

    import matplotlib  # noqa: PLC0415
    from fontTools.pens.recordingPen import RecordingPen  # noqa: PLC0415
    from fontTools.ttLib import TTFont  # noqa: PLC0415

    path = os.path.join(os.path.dirname(matplotlib.__file__), "mpl-data", "fonts", "ttf", "DejaVuSerif-Bold.ttf")
    font = TTFont(path)
    cmap, glyph_set = font.getBestCmap(), font.getGlyphSet()
    for digit in range(10):
        pen = RecordingPen()
        glyph_set[cmap[ord(str(digit))]].draw(pen)
        contours = _flatten(pen.value)
        _DIGIT_TEMPLATES[digit] = _digit_mask(contours)
    return _DIGIT_TEMPLATES


def _digit_mask(contours: list[list[tuple[float, float]]]) -> np.ndarray:
    xs = [p[0] for c in contours for p in c]
    ys = [p[1] for c in contours for p in c]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    mask = np.zeros((32, 24), dtype=np.uint8)
    for contour in contours:
        layer = np.zeros_like(mask)
        points = np.array(
            [[(x - x0) / (x1 - x0) * 22 + 1, (y1 - y) / (y1 - y0) * 30 + 1] for x, y in contour], dtype=np.float32
        )
        cv2.fillPoly(layer, [np.round(points * 16).astype(np.int32)], 1, lineType=cv2.LINE_8, shift=4)
        mask ^= layer
    return mask


def _digit_value(shape: _Shape) -> Optional[int]:
    """Chữ số của glyph theo độ trùng với mẫu (IoU sau khi co về cùng khung); None nếu không đủ chắc."""
    try:
        templates = _digit_templates()
    except Exception:  # noqa: BLE001 - thiếu matplotlib/font mẫu: không đọc chữ số, phần còn lại của font vẫn dùng được
        log.debug("Không nạp được mẫu chữ số", exc_info=True)
        return None
    resized = cv2.resize(shape.mask.astype(np.uint8), (24, 32), interpolation=cv2.INTER_AREA)
    sample = resized > 0
    scores: list[tuple[float, int]] = []
    for digit, template in templates.items():
        tpl = template > 0
        union = float((sample | tpl).sum())
        scores.append((float((sample & tpl).sum()) / union if union else 0.0, digit))
    scores.sort(reverse=True)
    best, second = scores[0], scores[1]
    if best[0] < 0.5 or best[0] - second[0] < 0.05:
        return None
    return best[1]


def _head_at_origin(shape: _Shape) -> bool:
    """Glyph có khối đặc kín (đầu nốt) ngay quanh gốc ``y=0`` rộng gần hết bề ngang, còn lại là thân/đuôi dài một phía."""
    if not (shape.y1 <= 0.7 and shape.y0 <= -1.5) and not (shape.y0 >= -0.7 and shape.y1 >= 1.5):
        return False
    rows, columns = shape.mask.shape
    top_of_glyph = 1.0 + (shape.y1 - 0.0) * _RASTER  # hàng của y=0 trong mặt nạ (hàng 0 là mép trên)
    centre = int(round(top_of_glyph))
    band = shape.mask[max(0, centre - _RASTER // 4) : centre + _RASTER // 4 + 1].astype(bool)
    if band.size == 0:
        return False
    widths = band.sum(axis=1) / float(columns - 2)
    return bool(np.median(widths) >= 0.7)


def _accidental(shape: _Shape) -> str:
    """``flat``/``sharp``/``natural`` hoặc "" nếu không chắc. Dựa vào phân bố mực: giáng có thân dọc dài một bên và bầu ở nửa
    dưới; thăng có hai thân dọc cùng dài gần hết chiều cao; bình có hai thân dọc lệch nhau (trái cao nửa trên, phải nửa dưới)."""
    mask = shape.mask.astype(bool)
    rows, columns = mask.shape
    if rows < 16 or columns < 6:
        return ""
    ink_rows = np.where(mask.any(axis=1))[0]
    if ink_rows.size == 0:
        return ""
    top, bottom = int(ink_rows[0]), int(ink_rows[-1])
    span = max(1, bottom - top + 1)
    # chiều dài mực liên tục dài nhất của từng cột
    extents: list[tuple[int, int, int]] = []
    for column in range(columns):
        ys = np.where(mask[:, column])[0]
        if ys.size == 0:
            continue
        runs = np.split(ys, np.where(np.diff(ys) > 1)[0] + 1)
        longest = max(runs, key=len)
        extents.append((len(longest), int(longest[0]), int(longest[-1])))
    if not extents:
        return ""
    tall = sorted(extents, reverse=True)
    best_length = tall[0][0]
    stems = [e for e in extents if e[0] >= 0.5 * span and e[0] >= 0.85 * best_length]
    # các cột thân thuộc cùng một thân dọc nằm kề nhau: gom theo cột liên tiếp
    columns_with_stem = [index for index, e in enumerate(extents) if e in stems]
    groups = 1 + sum(1 for a, b in zip(columns_with_stem, columns_with_stem[1:]) if b - a > max(2, columns // 6))
    upper = float(mask[: span // 3 + top].sum(axis=0).astype(bool).sum()) / columns
    lower = float(mask[bottom - span // 3 :].sum(axis=0).astype(bool).sum()) / columns
    if groups == 1 and best_length >= 0.55 * span and lower > upper + 0.2:
        return "flat"
    if groups >= 2:
        first = [e for e in stems if e[1] <= top + 0.25 * span]
        spans = sorted(stems, key=lambda e: e[1])
        offset = (spans[-1][1] - spans[0][1]) / float(span)
        if offset >= 0.18 and best_length <= 0.8 * span:
            return "natural"
        if offset < 0.18 and best_length >= 0.7 * span and first:
            return "sharp"
    return ""
