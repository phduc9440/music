"""Đường tắt của job OMR cho PDF xuất từ phần mềm chép nhạc: đọc thẳng cả bản (không model).

:mod:`app.omr.score_reader` dựng bản nhạc từ lớp vector, :mod:`app.omr.score_kern` ghi kern; ở đây ghép thành đúng kết quả
mà bước MERGE cần (kern, bản đồ ô nhịp, số ô từng trang). Không đọc được chắc chắn thì trả None và pipeline nhận diện
bằng model như thường.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Optional

import numpy as np

from app.omr import merge, review, score_kern, score_reader
from app.omr.preprocess import TARGET_H, TARGET_W
from app.omr.vector_pdf import PageText

log = logging.getLogger(__name__)

_BOX_PAD = 2.5
"""Khung ô trên ảnh lấy rộng trên/dưới hệ bấy nhiêu khoảng dòng kẻ (xấp xỉ, tính theo điểm PDF của một khuông)."""


@dataclass
class PageFrame:
    """Một trang của PDF vector cùng cách đặt nó lên ảnh trang đã tiền xử lý."""

    text: PageText
    source_shape: tuple[int, ...]
    """Kích thước ảnh vẽ từ trang PDF (đưa vào tiền xử lý)."""
    number: int = 0
    """Số trang đầu ra (0 nếu tiền xử lý bỏ trang này)."""
    transform: Optional[np.ndarray] = None


@dataclass
class Reading:
    result: merge.MergeResult
    tail: str
    """Các dòng chú thích sau ``*-`` (khung lặp, Segno...)."""
    measures: list[dict]
    check: dict

    @property
    def text(self) -> str:
        return self.result.text + self.tail


def _box(frame: PageFrame, x0: float, top: float, x1: float, bottom: float, pad: float) -> list[int]:
    sx, sy = frame.source_shape[1] / frame.text.width, frame.source_shape[0] / frame.text.height
    corners = np.array([[x * sx, y * sy, 1.0] for x in (x0, x1) for y in (top - pad, bottom + pad)]).T
    mapped = frame.transform @ corners
    xs, ys = mapped[0], mapped[1]
    return [
        int(max(0, xs.min())), int(max(0, ys.min())),
        int(min(TARGET_W, xs.max())), int(min(TARGET_H, ys.max())),
    ]


def read(frames: dict[int, PageFrame], tempo: Optional[int]) -> Optional[Reading]:
    """``frames``: số trang gốc -> trang. None nếu có chỗ không đọc được chắc chắn."""
    try:
        score = score_reader.read_score([(source, frames[source].text) for source in sorted(frames)])
    except score_reader.Unsupported as exc:
        log.info("Không đọc thẳng được từ PDF vector: %s", exc)
        return None
    pads: dict[int, float] = {}
    for source, frame in frames.items():
        staves = score_reader._find_staves(frame.text.shapes, frame.text.width)
        pads[source] = _BOX_PAD * (staves[0].il if staves else 6.0)
    entries: list[dict] = []
    for ordinal, measure in enumerate(score.measures, start=1):
        frame = frames[measure.page]
        if not frame.number or frame.transform is None:
            log.info("Không đọc thẳng được: trang %s có nhạc nhưng bị bỏ khi tiền xử lý", measure.page)
            return None
        box = _box(frame, measure.x0, measure.top, measure.x1, measure.bottom, pads[measure.page])
        measure.page = frame.number
        entries.append({
            "measure": ordinal, "page": frame.number, "system": measure.system + 1, "box": box,
            "flags": ["AUTO_FIXED"] if measure.padded else [],
            "reasons": ["Một khuông thiếu phách ở ô này (bản gốc ẩn dấu lặng), đã bù dấu lặng ẩn cho đủ ô"]
            if measure.padded else [],
            "confidence": 0.7 if measure.padded else 1.0,
        })
    text, lines, line_pages = score_kern.write(score, tempo)
    header = text.split("\n", 1)[0]
    end = merge.TAB.join(["*-"] * score.staff_count) + "\n"
    body, tail = text.split(end, 1)
    result = merge.MergeResult(
        text=body + end, spines=score.staff_count, line_pages=line_pages, lines=lines, header=header
    )
    pages = []
    for number in sorted({e["page"] for e in entries}):
        count = sum(1 for e in entries if e["page"] == number)
        pages.append({"page": number, "imageMeasures": count, "kernMeasures": count, "layoutChecked": True})
    check = {
        "imageMeasures": len(entries),
        "kernMeasures": len(entries),
        "pages": pages,
        "review": review.summary(entries),
    }
    return Reading(result, tail, entries, check)
