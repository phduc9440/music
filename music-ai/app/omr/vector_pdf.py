"""PDF xuất thẳng từ phần mềm chép nhạc (Sibelius, Finale, MuseScore...): đọc lớp chữ để xóa chữ chính xác và lấy tên bài.

PDF loại này không phải ảnh: ký hiệu nhạc là ký tự của một font nhạc (Opus/OpusStd của Sibelius, Maestro của Finale,
Leland/Bravura/Emmentaler của MuseScore theo chuẩn SMuFL), còn lời ca, tên hợp âm, tên bài là chữ thường. Biết ký tự nào
thuộc font nào thì:

* **xóa chữ chính xác** (:func:`erase_text`): chỉ xóa những mảng mực nằm trọn trong khung một đoạn chữ thường, nên không
  bao giờ xóa nhầm chấm dôi, số liên ba (font nhạc) hay nốt (chạm khuông). Khung nhạc đưa vào model sạch như dữ liệu
  train; bước xóa chữ bằng ảnh (:mod:`app.omr.textstrip`) chạy sau chỉ còn ít việc;
* **đọc tên bài, tác giả, nhịp độ** (:func:`page_text`): chữ to nhất đầu trang 1 là tên bài, dòng căn phải ngay dưới là
  tác giả, "♩ = 60"/"q = 60" là nhịp độ. Lời ca không đưa vào bản số.

Mô-đun chỉ làm việc trên danh sách :class:`TextSpan` (tọa độ điểm PDF, gốc trên-trái) nên test được mà không cần
PyMuPDF; :func:`read_spans` là chỗ duy nhất gọi PyMuPDF (``page.get_text("rawdict")``).
"""

from __future__ import annotations

import re
import statistics
import unicodedata
from dataclasses import dataclass, field
from typing import Iterable, Optional

import cv2
import numpy as np

from app.omr import shape_font

_MUSIC_FONT_NAMES = (
    "opus", "maestro", "anastasia", "petrucci", "engraver", "jazz", "leland", "bravura", "petaluma", "emmentaler",
    "gonville", "sebastian", "finale", "november", "mscore", "musescore", "broadway", "inkpen", "reprise", "helsinki",
    "norfolk", "golden age", "lilyjazz", "feta", "musejazz", "kousaku", "chopin", "tamburo", "ekmelos", "fughetta",
)
"""Tên (viết thường) có chứa một trong các chuỗi này là font nhạc. "anastasia" là font nhạc của Encore: PDF in qua trình
điều khiển máy in (PScript5 + Ghostscript) mã hóa nó theo WinAnsi nên ký tự không nằm ở vùng riêng, phải nhận theo tên.
Font nhúng không tên (Finale xuất "F1") nhận ra bằng :data:`_SYMBOL_SHARE`."""

_MIN_SHAPE_CHARS = 3
"""Font mã theo thứ tự glyph có ít nhất bấy nhiêu ký tự trên trang mới được thử nhận theo hình dạng (font nốt hoa mỹ cỡ nhỏ
chỉ có vài ký tự)."""

_SYMBOL_SHARE = 0.6
"""Font không tên mà từ tỉ lệ này ký tự trở lên nằm ở vùng riêng (U+E000–U+F8FF, nơi các font nhạc đặt ký hiệu) cũng là
font nhạc (Finale xuất PDF với font con "F1" chứa ký tự U+F0xx)."""

MIN_MUSIC_GLYPHS = 20
"""Trang có ít nhất bấy nhiêu ký tự font nhạc mới coi là trang nhạc vector (PDF scan có vài chữ OCR thì không)."""

_TEMPO = re.compile(
    "(?:\u2669|\U0001D15F|q|[\ue1d0-\ue1ef]|[\ueca0-\uecbf]|[\uf000-\uf0ff])"
    "\\s*=\\s*(?:(?i:ca|c|circa|approx)\\.?\\s*|~\\s*)?(\\d{2,3})"
)
"""Nhịp độ in trên bản: nốt đen (ký tự ♩, chữ "q" của font Opus, nốt SMuFL ở vùng nốt lẻ E1D0– hoặc vùng ký hiệu nhịp
máy ECA0–, ký tự nốt của font chữ nhạc kiểu Finale như EngraverText ở vùng F000–F0FF) "=" số, có thể kèm "ca."/"c."
(khoảng chừng) trước số như "♩ = ca. 84"."""

_CHORD = re.compile(r"^[A-G](?:#|b|\u266f|\u266d)?(?:m|maj|min|dim|aug|sus|add|M|\u00b0|\u00f8)*\d*(?:/[A-G](?:#|b|\u266f|\u266d)?)?$")
"""Tên hợp âm (Am, G/B, Gsus4, F#dim...): không phải tên tác giả dù nằm bên phải đầu trang."""

_LABEL = re.compile(r"^\s*[^\s:]{1,20}(?:\s[^\s:]{1,20}){0,3}\s*:")
"""Dòng dạng "Web: ...", "Lời Thơ: ...", "Soạn Piano: ..." ở đầu trang không phải tên tác giả."""


@dataclass(frozen=True)
class TextSpan:
    """Một đoạn chữ cùng font trên một dòng, tọa độ theo điểm PDF (gốc trên-trái, y hướng xuống)."""

    font: str
    text: str
    size: float
    x0: float
    y0: float
    x1: float
    y1: float
    stacked: bool = False
    """Đoạn chữ có ký tự dấu không bề rộng (font lời ca kiểu "DCLyrics" vẽ dấu thanh tiếng Việt là ký tự riêng chồng lên chữ
    trước nó): dấu có thể nhô cao hơn khung chữ font báo, xem :data:`_ACCENT_RISE`."""


@dataclass(frozen=True)
class Glyph:
    """Một ký tự của font nhạc: ``x0``/``x1`` mép trái/phải, ``y`` là đường chân chữ (gốc ký tự), điểm PDF gốc trên-trái.

    Font nhạc đặt tâm đầu nốt, chấm dôi, dấu hóa đúng trên đường chân chữ (cả SMuFL lẫn họ Sonata/Maestro), nên ``y``
    chính là cao độ trên khuông của ký hiệu."""

    font: str
    char: str
    x0: float
    x1: float
    y: float
    size: float


@dataclass(frozen=True)
class Shape:
    """Một nét vẽ của trang (dòng kẻ, đuôi nốt, gạch nối, dấu nối, vạch nhịp...), tọa độ điểm PDF.

    ``kind``: ``"line"`` (đoạn thẳng nét ``width``), ``"poly"`` (hình tô đặc, các đỉnh), ``"curve"`` (đường cong:
    ``points`` là hai đầu mút trái, phải)."""

    kind: str
    points: tuple[tuple[float, float], ...]
    width: float = 0.0


@dataclass
class PageText:
    """Lớp chữ của một trang PDF."""

    width: float
    height: float
    spans: list[TextSpan]
    glyphs: list[Glyph] = field(default_factory=list)
    """Từng ký tự của các font nhạc trên trang (:mod:`app.omr.glyphs` đọc đầu nốt, chấm dôi... từ đây)."""
    image_cover: float = 0.0
    """Tỉ lệ diện tích trang bị ảnh nhúng che phủ: trang PDF scan là một ảnh phủ gần kín trang."""

    shapes: list[Shape] = field(default_factory=list)
    """Các nét vẽ của trang nhạc (:mod:`app.omr.score_reader` dựng lại đuôi nốt, gạch nối... từ đây)."""

    shape_codes: dict[str, dict[str, tuple[str, str]]] = field(default_factory=dict)
    """Font nhạc mã ký tự vô nghĩa (Encore in qua Adobe PS: ``MSTT31938a...``, mã là thứ tự glyph) nhận ra theo HÌNH DẠNG glyph
    (:mod:`app.omr.shape_font`): ``{tên font: {ký tự: (loại, chi tiết)}}``. Bảng Sonata/SMuFL không dùng được cho các font này."""

    shape_geometry: dict[str, "shape_font.FontGeometry"] = field(default_factory=dict)
    """Hình học đầy đủ của các font trên (khung bao từng glyph, thân nốt, đuôi, dòng kẻ...) để dựng lại nét vẽ cho bộ đọc cả bản
    (:mod:`app.omr.shape_page`)."""

    lenient: bool = False
    """Trang đã chuẩn hóa từ font nhận theo hình dạng (:mod:`app.omr.shape_page`): bộ đọc cả bản bù dấu lặng ẩn cuối ô, đánh dấu
    để người dùng kiểm lại. PDF khác giữ nguyên hàng rào chặt cũ (hệ ít khuông hơn thì mọi PDF đều được độn dấu lặng)."""

    def music_font_names(self) -> set[str]:
        """Mọi font nhạc của trang: nhận theo tên/mã ký tự và nhận theo hình dạng glyph (:attr:`shape_codes`)."""
        return music_fonts(self.spans) | set(self.shape_codes)

    @property
    def music_glyphs(self) -> int:
        return sum(
            len(s.text.replace(" ", "")) if s.font in self.shape_codes else len(s.text.strip())
            for s in self.spans if s.font in self.shape_codes or is_music_font(s.font, s.text)
        )

    @property
    def is_music(self) -> bool:
        return self.music_glyphs >= MIN_MUSIC_GLYPHS


# ====================================================================== đọc PDF


def read_spans(page) -> PageText:
    """Lớp chữ của một trang PyMuPDF (``page.get_text("rawdict")``): mỗi span là một đoạn chữ cùng font trên một dòng;
    ký tự của font nhạc được giữ riêng từng cái kèm tọa độ (:class:`Glyph`). Không lấy dữ liệu ảnh nhúng (chỉ lấy khung
    ảnh để biết trang có phải ảnh scan không)."""
    data = _get_text(page)
    shape_geometry = _shape_geometry(page, data)
    shape_codes = {name: shape_font.table_of(geometry) for name, geometry in shape_geometry.items()}
    spans: list[TextSpan] = []
    chars: list[Glyph] = []
    for block in data.get("blocks", []):
        if block.get("type", 0) != 0:
            continue  # khối ảnh
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                font, size = span.get("font", ""), float(span.get("size", 0.0))
                raw = span.get("chars")
                text = "".join(c.get("c", "") for c in raw) if raw is not None else span.get("text", "")
                shaped = font in shape_codes
                if not (text if shaped else text.strip()):
                    continue
                x0, y0, x1, y1 = span["bbox"]
                stacked = any(
                    c.get("c", "").strip() and c["bbox"][2] - c["bbox"][0] < 0.05 * size for c in raw or []
                )
                spans.append(TextSpan(font, text, size, x0, y0, x1, y1, stacked))
                for c in raw or []:
                    # font mã theo thứ tự glyph dùng cả mã điều khiển (tab, xuống dòng...) cho đầu nốt, thân nốt: không được
                    # coi là khoảng trắng
                    if c.get("c", "") != " " if shaped else c.get("c", "").strip():
                        bx0, _by0, bx1, _by1 = c["bbox"]
                        chars.append(Glyph(font, c["c"], float(bx0), float(bx1), float(c["origin"][1]), size))
    width, height = float(page.rect.width), float(page.rect.height)
    musical = music_fonts(spans) | set(shape_codes)
    glyphs = [g for g in chars if g.font in musical]
    shapes = _read_shapes(page) if glyphs else []
    used = {g.font for g in glyphs}
    return PageText(
        width, height, spans, glyphs, _image_cover(page, width, height), shapes,
        shape_codes={name: table for name, table in shape_codes.items() if name in used},
        shape_geometry={name: geo for name, geo in shape_geometry.items() if name in used},
    )


def _shape_geometry(page, data: dict) -> dict[str, "shape_font.FontGeometry"]:
    """Font nhạc của trang nhận theo hình dạng glyph. Chỉ thử font mà tên và mã ký tự không cho thấy là font nhạc đã biết và
    toàn bộ chữ của nó là ký tự điều khiển/ít chữ cái (font mã theo thứ tự glyph), để trang PDF thường không tốn thêm."""
    fonts: dict[str, list[str]] = {}
    for block in data.get("blocks", []):
        if block.get("type", 0) != 0:
            continue
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                raw = span.get("chars")
                text = "".join(c.get("c", "") for c in raw) if raw is not None else span.get("text", "")
                fonts.setdefault(span.get("font", ""), []).append(text)
    candidates = {
        font for font, texts in fonts.items()
        if not is_music_font(font, "".join(texts)) and _looks_glyph_indexed("".join(texts))
    }
    if not candidates:
        return {}
    return shape_font.geometries_for_page(page, candidates)


def _looks_glyph_indexed(text: str) -> bool:
    """Chữ gồm chủ yếu mã dưới 0x30 (điều khiển, dấu câu, số): font mã theo thứ tự glyph chứ không phải chữ thật."""
    chars = [c for c in text if c != " "]
    return len(chars) >= _MIN_SHAPE_CHARS and sum(1 for c in chars if ord(c) < 0x30) / len(chars) >= 0.7


def _read_shapes(page) -> list[Shape]:
    """Nét vẽ của trang (``page.get_drawings()``); lỗi thì coi như không có (chỉ mất phần đọc thẳng bản nhạc)."""
    try:
        drawings = page.get_drawings()
    except Exception:  # noqa: BLE001
        return []
    out: list[Shape] = []
    for drawing in drawings:
        items = drawing.get("items") or []
        filled = "f" in drawing.get("type", "")
        width = float(drawing.get("width") or 0.0)
        curves = [item for item in items if item[0] == "c"]
        if curves:
            ends = sorted([(float(p.x), float(p.y)) for item in curves for p in (item[1], item[4])])
            out.append(Shape("curve", (ends[0], ends[-1]), width))
            continue
        points: list[tuple[float, float]] = []
        for item in items:
            if item[0] == "l":
                a, b = (float(item[1].x), float(item[1].y)), (float(item[2].x), float(item[2].y))
                if filled:
                    points.extend((a, b))
                else:
                    out.append(Shape("line", (a, b), width))
            elif item[0] == "re":
                r = item[1]
                out.append(Shape("poly", ((r.x0, r.y0), (r.x1, r.y0), (r.x1, r.y1), (r.x0, r.y1))))
            elif item[0] == "qu":
                q = item[1]
                out.append(Shape("poly", tuple((float(p.x), float(p.y)) for p in (q.ul, q.ur, q.lr, q.ll))))
        if points:
            out.append(Shape("poly", tuple(dict.fromkeys(points))))
    return out


def _get_text(page) -> dict:
    try:
        import pymupdf  # noqa: PLC0415 - chỉ cần khi đọc PDF thật

        flags = pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES
    except (ImportError, AttributeError):
        return page.get_text("rawdict")
    return page.get_text("rawdict", flags=flags)


def _image_cover(page, width: float, height: float) -> float:
    """Tỉ lệ diện tích trang có ảnh nhúng (khung các ảnh, cộng dồn, tối đa 1)."""
    try:
        infos = page.get_image_info()
    except Exception:  # noqa: BLE001 - chỉ là thông tin thêm
        return 0.0
    area = 0.0
    for info in infos:
        x0, y0, x1, y1 = info.get("bbox", (0, 0, 0, 0))
        area += max(0.0, min(x1, width) - max(x0, 0.0)) * max(0.0, min(y1, height) - max(y0, 0.0))
    return min(1.0, area / (width * height)) if width > 0 and height > 0 else 0.0


def is_scanned(page: PageText) -> bool:
    """Trang PDF là ảnh scan/ảnh chụp: một ảnh phủ phần lớn trang và không có ký tự font nhạc (vài chữ OCR thì vẫn là scan)."""
    return page.image_cover >= 0.5 and page.music_glyphs == 0


# ====================================================================== phân loại font


def font_name(raw: str) -> str:
    """Tên font bỏ tiền tố font con ("ABCDEF+Opus" -> "Opus")."""
    return raw.split("+", 1)[-1]


def is_music_font(raw_name: str, sample: str = "") -> bool:
    """Font chứa ký hiệu nhạc: tên quen thuộc của font nhạc, hoặc phần lớn ký tự ở vùng riêng Unicode."""
    name = font_name(raw_name).lower()
    if "chord" in name:
        return False  # font tên hợp âm của bộ font nhạc (OpusChords): chữ cái, chữ số và dấu hóa của tên hợp âm, không phải nốt
    if any(key in name for key in _MUSIC_FONT_NAMES):
        return True
    chars = [c for c in sample if not c.isspace()]
    if not chars:
        return False
    private = sum(1 for c in chars if 0xE000 <= ord(c) <= 0xF8FF or c == "\ufffd")
    return private / len(chars) >= _SYMBOL_SHARE


def music_fonts(spans: Iterable[TextSpan]) -> set[str]:
    """Các font nhạc trên trang, xét cả font (gộp mọi span cùng font) chứ không xét từng span lẻ."""
    by_font: dict[str, list[str]] = {}
    for span in spans:
        by_font.setdefault(span.font, []).append(span.text)
    return {font for font, texts in by_font.items() if is_music_font(font, "".join(texts))}


def is_music_pdf(pages: list[PageText]) -> bool:
    """PDF nhạc vector: có ít nhất một trang đủ ký tự font nhạc."""
    return any(page.is_music for page in pages)


# ====================================================================== xóa chữ


_ACCENT_RISE = 0.3
"""Font lời ca kiểu "DCLyrics" vẽ dấu thanh tiếng Việt là ký tự riêng không bề rộng; dấu chồng trên chữ hoa hoặc trên dấu mũ
nhô cao hơn khung chữ font báo tới ~0,2 cỡ chữ và sót lại trên ảnh như các nét lẻ dưới khuông. Khung của các đoạn chữ đó
(:attr:`TextSpan.stacked`) nới lên trên bấy nhiêu lần cỡ chữ. Không nới mọi đoạn chữ: dấu luyến và số liên ba nằm sát
ngay trên lời ca sẽ bị xóa theo."""


def text_boxes(page: PageText, scale_x: float, scale_y: float) -> list[tuple[int, int, int, int]]:
    """Khung (pixel trên ảnh đã vẽ) của mọi đoạn chữ KHÔNG thuộc font nhạc."""
    musical = page.music_font_names()
    boxes = []
    for span in page.spans:
        if span.font in musical:
            continue
        boxes.append(
            (
                int(np.floor(span.x0 * scale_x)),
                int(np.floor((span.y0 - (_ACCENT_RISE * span.size if span.stacked else 0.0)) * scale_y)),
                int(np.ceil(span.x1 * scale_x)),
                int(np.ceil(span.y1 * scale_y)),
            )
        )
    return boxes


def erase_text(gray: np.ndarray, boxes: list[tuple[int, int, int, int]], protect: Optional[np.ndarray] = None) -> tuple[np.ndarray, int]:
    """Xóa các mảng mực nằm TRỌN trong khung chữ (nới 2 px). Trả ``(ảnh mới, số mảng đã xóa)``.

    Nốt, thân nốt, dầm, dòng kẻ... đi xuyên qua khung chữ thì không nằm trọn trong khung nên được giữ; ``protect`` (mặt nạ
    bool, vd. dải khuông) là vùng không bao giờ xóa, phòng khi font nhạc bị nhận nhầm là chữ thường."""
    if not boxes:
        return gray, 0
    height, width = gray.shape
    inside = np.zeros((height, width), dtype=np.uint8)
    for x0, y0, x1, y1 in boxes:
        inside[max(0, y0 - 2) : min(height, y1 + 3), max(0, x0 - 2) : min(width, x1 + 3)] = 1
    background = float(np.percentile(gray, 90))
    ink = (gray < min(200.0, background - 40)).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
    if count <= 1:
        return gray, 0
    total = np.bincount(labels.ravel(), minlength=count)
    covered = np.bincount(labels.ravel(), weights=inside.ravel(), minlength=count)
    erase = (covered >= total) & (np.arange(count) > 0)
    if protect is not None:
        touched = np.bincount(labels.ravel(), weights=protect.ravel().astype(np.float64), minlength=count)
        erase &= touched == 0
    if not erase.any():
        return gray, 0
    mask = cv2.dilate(erase[labels].astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    mask &= inside > 0
    out = gray.copy()
    out[mask] = 255
    return out, int(erase.sum())


def staff_bands(gray: np.ndarray) -> Optional[np.ndarray]:
    """Mặt nạ dải khuông (dòng kẻ ± 0,3 khoảng dòng kẻ) theo bố cục của chính ảnh vẽ; None nếu không dò được khuông."""
    from app.omr.layout import analyze_layout  # noqa: PLC0415 - tránh import vòng khi layout dùng mô-đun này

    layout = analyze_layout(gray)
    if not layout.systems or layout.interline <= 0:
        return None
    mask = np.zeros(gray.shape, dtype=bool)
    margin = 0.3 * layout.interline
    for system in layout.systems:
        for staff in system.staves:
            mask[max(0, int(staff.top - margin)) : int(staff.bottom + margin) + 1, :] = True
    return mask


def clean_page(gray: np.ndarray, page: PageText) -> tuple[np.ndarray, int]:
    """Ảnh trang đã xóa chữ thường theo lớp chữ PDF (giữ dải khuông). Trang không phải nhạc vector thì trả nguyên ảnh."""
    if not page.is_music or page.width <= 0 or page.height <= 0:
        return gray, 0
    scale_x, scale_y = gray.shape[1] / page.width, gray.shape[0] / page.height
    return erase_text(gray, text_boxes(page, scale_x, scale_y), staff_bands(gray))


# ====================================================================== tên bài, tác giả, nhịp độ


@dataclass
class _Line:
    text: str
    size: float
    x0: float
    x1: float
    y0: float
    y1: float


def _lines(spans: list[TextSpan], musical: set[str]) -> list[_Line]:
    """Gộp các span chữ thường cùng dòng (đáy lệch nhau < 40% cỡ chữ, cách nhau < 1,5 cỡ chữ) thành dòng, trên xuống."""
    # Trái sang phải: chữ có dấu ở font khác ("ị" của TimesNewRoman giữa "Tr" và "nh" của Times-Roman) có đáy lệch vài
    # phần điểm; xếp theo đáy trước thì nó bị xét sau phần bên phải và tách thành dòng riêng ("Đức Tr nh")
    ordered = sorted((s for s in spans if s.font not in musical), key=lambda s: (s.x0, s.y1))
    lines: list[list[TextSpan]] = []
    for span in ordered:
        for line in lines:
            last = line[-1]
            if abs(last.y1 - span.y1) < 0.4 * max(last.size, span.size) and span.x0 - last.x1 < 1.5 * max(last.size, span.size):
                line.append(span)
                break
        else:
            lines.append([span])
    out = []
    for line in lines:
        line.sort(key=lambda s: s.x0)
        text = ""
        for prev, span in zip([None] + line[:-1], line):
            gap = span.x0 - prev.x1 if prev else 0
            text += (" " if prev and gap > 0.15 * span.size and not text.endswith(" ") else "") + span.text
        out.append(
            _Line(
                unicodedata.normalize("NFC", " ".join(text.split())),
                max(s.size for s in line),
                min(s.x0 for s in line),
                max(s.x1 for s in line),
                min(s.y0 for s in line),
                max(s.y1 for s in line),
            )
        )
    return sorted(out, key=lambda l: (l.y0, l.x0))


def page_text(page: PageText) -> dict:
    """``{title, composer, tempoBpm}`` đọc từ lớp chữ trang 1 (thiếu thì không có khóa đó).

    * tên bài: dòng chữ cỡ lớn nhất ở 1/4 trên của trang, lớn hơn hẳn chữ thường (≥ 1,3 lần cỡ chữ trung vị);
    * tác giả: dòng căn phải (bắt đầu từ nửa phải trang) đầu tiên dưới tên bài trong 1/3 trên trang, không phải dòng
      dạng "Nhãn: ..." (Web:, Lời:, Soạn piano:);
    * nhịp độ: "♩ = 60" (ký tự nốt của font nhạc hoặc chữ "q" của font Opus) ở bất kỳ đâu trên trang, 20–300.
    """
    out: dict = {}
    musical = page.music_font_names()
    lines = _lines(page.spans, musical)
    sizes = [s.size for s in page.spans if s.font not in musical and s.size > 0]
    if lines and sizes:
        body = statistics.median(sizes)
        top = [l for l in lines if l.y1 <= 0.25 * page.height and len(l.text) >= 2]
        if top:
            title = max(top, key=lambda l: (l.size, -l.y0))
            if title.size >= 1.3 * body:
                out["title"] = title.text
                for line in lines:
                    # dòng tác giả có thể bắt đầu ngang thân tên bài (chữ nhỏ căn phải) nhưng đáy phải thấp hơn tên bài
                    if line is title or line.y0 < title.y0 or line.y1 <= title.y1 or line.y1 > page.height / 3:
                        continue
                    if line.x0 < 0.5 * page.width or len(line.text) < 2 or _LABEL.match(line.text):
                        continue
                    if all(_CHORD.match(token) for token in line.text.split()):
                        continue  # tên hợp âm phía trên khuông đầu
                    out["composer"] = line.text
                    break
    tempo = _tempo(page.spans)
    if tempo:
        out["tempoBpm"] = tempo
    return out


def chord_names(page: PageText) -> int:
    """Số tên hợp âm in trên trang (đoạn chữ thường dạng Am, G/B, Gsus4). Chữ đã bị xóa khỏi ảnh nên cảnh báo "hợp âm
    trên bản gốc không có trong bản số" dựa vào số này thay vì dò chữ trên ảnh."""
    musical = page.music_font_names()
    return sum(
        1
        for span in page.spans
        if span.font not in musical and span.text.split() and all(_CHORD.match(t) for t in span.text.split())
    )


def _tempo(spans: list[TextSpan]) -> Optional[int]:
    """Nhịp độ in trên trang: nối chữ (kể cả ký tự font nhạc) theo dòng rồi tìm "nốt đen = số"."""
    rows: list[list[TextSpan]] = []
    for span in sorted(spans, key=lambda s: (s.y0 + s.y1) / 2):
        middle = (span.y0 + span.y1) / 2
        row = next((r for r in rows if abs((r[0].y0 + r[0].y1) / 2 - middle) < 0.5 * max(r[0].size, span.size)), None)
        if row is None:
            rows.append([span])
        else:
            row.append(span)  # ký tự nốt của font nhạc lệch chân chữ vài điểm so với "= 60" nên gom theo tâm dòng
    for row in rows:
        text = "".join(s.text for s in sorted(row, key=lambda s: s.x0))
        match = _TEMPO.search(text)
        if match and 20 <= int(match.group(1)) <= 300:
            return int(match.group(1))
    return None
