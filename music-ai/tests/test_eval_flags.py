"""Độ tin cậy của cờ ô cần kiểm tra (app/eval/flags.py)."""

from app.eval.flags import flag_reliability, merge_reliability, wrong_measures
from app.eval.metrics import compare
from app.eval.score import read_kern


def kern(*measures):
    body = []
    for i, m in enumerate(measures, start=1):
        body.extend(m)
        body.append(f"={i}")
    return "**kern\n*clefG2\n*M2/4\n" + "\n".join(body) + "\n*-\n"


REF = kern(["4c", "4d"], ["4e", "4f"], ["4g", "4a"], ["2b"])


def test_wrong_measures_counts_diff_and_extra_and_missing():
    hyp = kern(["4c", "4d"], ["4e", "4g"], ["4g", "4a"], ["2b"], ["2c"])  # ô 2 sai, ô 5 thừa
    wrong, missing = wrong_measures(compare(read_kern(REF), read_kern(hyp)))
    assert wrong == {2, 5}
    assert missing == 0


def test_precision_recall_of_flags_and_review_list():
    hyp = kern(["4c", "4d"], ["4e", "4g"], ["4g", "4a"], ["2a"])  # ô 2 và ô 4 sai
    result = compare(read_kern(REF), read_kern(hyp))
    measure_map = [
        {"measure": 1, "flags": ["LEAP"], "confidence": 0.7},  # cờ nhầm (ô đúng)
        {"measure": 2, "flags": ["DURATION"], "confidence": 0.4},  # cờ đúng
        {"measure": 3, "flags": [], "confidence": 1.0},
        {"measure": 4, "flags": [], "confidence": 0.75},  # không cờ nhưng tin cậy thấp: vẫn vào danh sách kiểm tra
    ]
    report = flag_reliability(result, measure_map)
    assert report["wrongMeasures"] == 2
    assert report["flagged"]["precision"] == 0.5
    assert report["flagged"]["recall"] == 0.5
    assert report["review"]["truePositive"] == 2
    assert report["review"]["recall"] == 1.0
    assert report["review"]["precision"] == round(2 / 3, 4)
    assert report["reviewLoad"] == 0.75
    assert report["residualErrorRate"] == 0.0
    assert report["missedWrong"] == []
    assert report["perFlag"]["DURATION"] == {"flagged": 1, "wrong": 1, "precision": 1.0, "recall": 0.5}
    assert report["perFlag"]["LEAP"]["precision"] == 0.0
    buckets = {b["confidence"]: b for b in report["calibration"]}
    assert buckets["[0.00, 0.50)"] == {"confidence": "[0.00, 0.50)", "measures": 1, "accuracy": 0.0}
    assert buckets["[0.95, 1.00]"]["accuracy"] == 1.0


def test_missed_errors_are_reported_and_missing_map_means_unflagged():
    hyp = kern(["4c", "4d"], ["4e", "4g"], ["4g", "4a"], ["2b"])
    result = compare(read_kern(REF), read_kern(hyp))
    report = flag_reliability(result, [])
    assert report["missedWrong"] == [2]
    assert report["residualErrorRate"] == 0.25
    assert report["review"]["recall"] == 0.0
    assert report["review"]["precision"] is None


def test_merge_reliability_sums_cases():
    hyp = kern(["4c", "4d"], ["4e", "4g"], ["4g", "4a"], ["2b"])
    result = compare(read_kern(REF), read_kern(hyp))
    a = flag_reliability(result, [{"measure": 2, "flags": ["PDF_MISMATCH"]}])
    b = flag_reliability(result, [])
    total = merge_reliability([a, b, None])
    assert total["cases"] == 2
    assert total["measures"] == 8 and total["wrongMeasures"] == 2
    assert total["review"]["recall"] == 0.5 and total["review"]["precision"] == 1.0
    assert total["residualErrorRate"] == 0.125
    assert total["perFlag"]["PDF_MISMATCH"] == {"flagged": 1, "precision": 1.0, "recall": 0.5}
