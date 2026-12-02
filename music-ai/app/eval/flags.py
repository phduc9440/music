"""Độ tin cậy của cờ "ô cần kiểm tra": cờ có chỉ đúng ô sai không, và ô sai có bị bỏ lọt không.

Giá trị thực tế của OMR không chỉ nằm ở tỉ lệ nốt đúng mà còn ở chỗ người dùng biết **ô nào cần sửa**. Module này so
``measureMap`` (cờ và ``confidence`` từng ô, xem :mod:`app.omr.measure_map`, :mod:`app.omr.review`) với kết quả so
ground truth (:func:`app.eval.metrics.compare`) và trả:

* theo từng loại cờ: số ô mang cờ, bao nhiêu ô trong đó thật sự sai (precision), cờ đó bắt được bao nhiêu phần trăm
  ô sai (recall);
* gộp mọi cờ ("ô được đưa vào danh sách cần kiểm tra" = có cờ hoặc ``confidence`` < ngưỡng): precision, recall, F1;
* ``reviewLoad``: tỉ lệ ô người dùng phải xem; ``residualErrorRate``: tỉ lệ ô sai mà không được đưa vào danh sách (lỗi
  lọt qua, người dùng không được báo);
* bảng hiệu chỉnh: tỉ lệ ô đúng theo từng khoảng ``confidence``.

Ô sai = ô của kết quả đã căn với ô ground truth nhưng khác nội dung (``DIFF``) hoặc ô thừa (``EXTRA``). Ô ground truth
bị thiếu (``MISSING``) không có ô nào trên kết quả để gắn cờ nên được đếm riêng (``missingMeasures``).

Quy ước: ``measureMap[i]["measure"]`` là thứ tự ô (bắt đầu 1) trong kern đã ghép, trùng thứ tự ô của bản kết quả mà
:func:`app.eval.score.load_score` / ``read_musicxml`` đọc (ô theo thứ tự xuất hiện).
"""

from __future__ import annotations

from collections import Counter
from typing import Iterable, Optional

from app.eval.metrics import MusicScore

REVIEW_THRESHOLD = 0.8
"""Giống :data:`app.omr.review.REVIEW_THRESHOLD`: ô dưới mức này được đưa vào danh sách cần kiểm tra."""

CONFIDENCE_BUCKETS: tuple[tuple[float, float], ...] = ((0.0, 0.5), (0.5, 0.8), (0.8, 0.95), (0.95, 1.0001))


def wrong_measures(result: MusicScore) -> tuple[set[int], int]:
    """``(các ô kết quả bị sai, số ô ground truth bị thiếu)`` từ ``result.per_measure``."""
    wrong: set[int] = set()
    missing = 0
    for row in result.per_measure:
        status = row.get("status")
        if status == "MISSING":
            missing += 1
        elif status in ("DIFF", "EXTRA") and row.get("hyp") is not None:
            wrong.add(int(row["hyp"]))
    return wrong, missing


def _ratio(a: int, b: int) -> Optional[float]:
    return round(a / b, 4) if b else None


def _f1(p: Optional[float], r: Optional[float]) -> Optional[float]:
    if p is None or r is None or p + r == 0:
        return None
    return round(2 * p * r / (p + r), 4)


def _entries(measure_map: Iterable[dict]) -> dict[int, dict]:
    out: dict[int, dict] = {}
    for entry in measure_map or []:
        try:
            out[int(entry["measure"])] = entry
        except (KeyError, TypeError, ValueError):
            continue
    return out


def flag_reliability(
    result: MusicScore,
    measure_map: Iterable[dict],
    hyp_measures: Optional[int] = None,
    threshold: float = REVIEW_THRESHOLD,
) -> dict:
    """So cờ trong ``measure_map`` với ô sai thật (theo ``result``).

    ``hyp_measures`` mặc định là ``result.hyp_measures``."""
    total = hyp_measures if hyp_measures is not None else result.hyp_measures
    wrong, missing = wrong_measures(result)
    return reliability(wrong, missing, total, measure_map, threshold)


def reliability(
    wrong: set[int],
    missing: int,
    total: int,
    measure_map: Iterable[dict],
    threshold: float = REVIEW_THRESHOLD,
) -> dict:
    """Như :func:`flag_reliability` nhưng nhận thẳng tập ô sai (thứ tự ô của kết quả OMR, bắt đầu 1) và số ô bị thiếu.

    Dùng khi "đáp án" không phải ground truth chép tay mà là bản người dùng đã sửa
    (``scripts/omr_quality_report.py``)."""
    entries = _entries(measure_map)
    wrong = {m for m in wrong if 1 <= m <= total}
    measures = range(1, total + 1)

    per_flag: dict[str, Counter] = {}
    flagged: set[int] = set()
    reviewed: set[int] = set()
    buckets = [Counter() for _ in CONFIDENCE_BUCKETS]
    for m in measures:
        entry = entries.get(m, {})
        flags = [str(f) for f in entry.get("flags") or []]
        confidence = entry.get("confidence")
        confidence = 1.0 if confidence is None else float(confidence)
        is_wrong = m in wrong
        for flag in set(flags):
            stats = per_flag.setdefault(flag, Counter())
            stats["flagged"] += 1
            stats["wrong"] += int(is_wrong)
        if flags:
            flagged.add(m)
        if flags or confidence < threshold:
            reviewed.add(m)
        for index, (low, high) in enumerate(CONFIDENCE_BUCKETS):
            if low <= confidence < high:
                buckets[index]["measures"] += 1
                buckets[index]["wrong"] += int(is_wrong)
                break

    def summary(selected: set[int]) -> dict:
        tp = len(selected & wrong)
        fp = len(selected - wrong)
        fn = len(wrong - selected)
        precision, recall = _ratio(tp, tp + fp), _ratio(tp, tp + fn)
        return {
            "selected": len(selected),
            "truePositive": tp,
            "falsePositive": fp,
            "falseNegative": fn,
            "precision": precision,
            "recall": recall,
            "f1": _f1(precision, recall),
        }

    review = summary(reviewed)
    return {
        "measures": total,
        "wrongMeasures": len(wrong),
        "missingMeasures": missing,
        "flagged": summary(flagged),
        "review": review,
        "reviewLoad": _ratio(len(reviewed), total),
        "residualErrorRate": _ratio(review["falseNegative"], total),
        "missedWrong": sorted(wrong - reviewed),
        "perFlag": {
            flag: {
                "flagged": stats["flagged"],
                "wrong": stats["wrong"],
                "precision": _ratio(stats["wrong"], stats["flagged"]),
                "recall": _ratio(stats["wrong"], len(wrong)),
            }
            for flag, stats in sorted(per_flag.items())
        },
        "calibration": [
            {
                "confidence": f"[{low:.2f}, {min(high, 1.0):.2f}{']' if high > 1 else ')'}",
                "measures": b["measures"],
                "accuracy": _ratio(b["measures"] - b["wrong"], b["measures"]),
            }
            for (low, high), b in zip(CONFIDENCE_BUCKETS, buckets)
        ],
    }


def merge_reliability(reports: Iterable[dict]) -> dict:
    """Cộng dồn nhiều báo cáo :func:`flag_reliability` (nhiều bài) thành một bảng tổng cho báo cáo đồ án."""
    reports = [r for r in reports if r]
    totals = Counter()
    per_flag: dict[str, Counter] = {}
    for report in reports:
        totals["measures"] += report["measures"]
        totals["wrong"] += report["wrongMeasures"]
        totals["missing"] += report["missingMeasures"]
        for key in ("truePositive", "falsePositive", "falseNegative", "selected"):
            totals[f"review.{key}"] += report["review"][key]
        for flag, stats in report["perFlag"].items():
            bucket = per_flag.setdefault(flag, Counter())
            bucket["flagged"] += stats["flagged"]
            bucket["wrong"] += stats["wrong"]
    tp, fp, fn = totals["review.truePositive"], totals["review.falsePositive"], totals["review.falseNegative"]
    precision, recall = _ratio(tp, tp + fp), _ratio(tp, tp + fn)
    return {
        "cases": len(reports),
        "measures": totals["measures"],
        "wrongMeasures": totals["wrong"],
        "missingMeasures": totals["missing"],
        "review": {"precision": precision, "recall": recall, "f1": _f1(precision, recall)},
        "reviewLoad": _ratio(totals["review.selected"], totals["measures"]),
        "residualErrorRate": _ratio(fn, totals["measures"]),
        "perFlag": {
            flag: {
                "flagged": s["flagged"],
                "precision": _ratio(s["wrong"], s["flagged"]),
                "recall": _ratio(s["wrong"], totals["wrong"]),
            }
            for flag, s in sorted(per_flag.items())
        },
    }
