"""Script benchmark (scripts/omr_benchmark.py): chế độ stored và run chạy được với engine giả, chấm đúng."""

import importlib.util
import sys
from pathlib import Path

import cv2

from app import config
from app.omr import engines
from tests.fake_recognizer import FakeRecognizer
from tests.synth import make_score_page

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("omr_benchmark", ROOT / "scripts" / "omr_benchmark.py")
bench = importlib.util.module_from_spec(spec)
sys.modules["omr_benchmark"] = bench
spec.loader.exec_module(bench)

GT = "**kern\n*clefG2\n*k[b-]\n*M3/4\n2f\n4g\n=1\n2f\n4g\n=2\n2f\n4g\n==\n*-\n"


def write_case(tmp_path, storage_root):
    gt_dir = tmp_path / "bench" / "gt"
    gt_dir.mkdir(parents=True)
    (gt_dir / "x.krn").write_text(GT)
    page = make_score_page(systems=2)
    rel = "scores/src/original/01-x.png"
    (storage_root / rel).parent.mkdir(parents=True)
    cv2.imwrite(str(storage_root / rel), page)
    run_dir = storage_root / "scores" / "old-run" / "kern"
    run_dir.mkdir(parents=True)
    # kết quả "cũ" đọc lặp một ô
    (run_dir / "page-001.krn").write_text("*clefG2\n*k[b-]\n*M3/4\n2f\n4g\n=\n2f\n4g\n=\n2f\n4g\n=\n2f\n4g\n=\n")
    return [{"id": "x", "input": rel, "sourceType": "PHOTO", "groundTruth": {"music": "gt/x.krn"},
             "storedRuns": ["old-run"]}], tmp_path / "bench"


def test_stored_mode_scores_saved_runs(tmp_path, storage_root, monkeypatch):
    cases, bench_dir = write_case(tmp_path, storage_root)
    monkeypatch.setattr(bench, "BENCH", bench_dir)
    report = bench.cmd_stored(cases)
    row = report["rows"][0]
    assert row["noteRecall"] == 1.0 and row["notePrecision"] < 1.0 and row["counts"]["extraMeasures"] == 1


def test_stored_mode_scores_flags_when_measure_map_exported(tmp_path, storage_root, monkeypatch):
    cases, bench_dir = write_case(tmp_path, storage_root)
    merged = storage_root / "scores" / "old-run" / "kern" / "merged.krn"
    # ô 2 sai cao độ, ô 3 đúng
    merged.write_text("**kern\n*clefG2\n*k[b-]\n*M3/4\n2f\n4g\n=1\n2f\n4a\n=2\n2f\n4g\n==\n*-\n")
    maps = bench_dir / "measure-maps"
    maps.mkdir()
    (maps / "old-run.json").write_text(
        '{"measureMap": [{"measure": 2, "flags": ["PDF_MISMATCH"], "confidence": 0.5},'
        ' {"measure": 3, "flags": ["LEAP"], "confidence": 0.9}]}'
    )
    monkeypatch.setattr(bench, "BENCH", bench_dir)
    monkeypatch.setattr(bench, "MEASURE_MAPS", maps)
    rows = {r["output"]: r for r in bench.cmd_stored(cases)["rows"]}
    flags = rows["kern cuối (merged)"]["flagReliability"]
    assert flags["wrongMeasures"] == 1
    assert flags["review"]["recall"] == 1.0 and flags["review"]["precision"] == 0.5
    assert flags["perFlag"]["PDF_MISMATCH"]["precision"] == 1.0
    assert "flagReliability" not in rows["lượt chính (cả trang)"]  # bản đồ ô chỉ ứng với kern cuối


def test_score_run_reads_measure_map_and_ai_cost_from_job_result(tmp_path):
    (tmp_path / "bench" / "gt").mkdir(parents=True)
    (tmp_path / "bench" / "gt" / "x.krn").write_text(GT)
    folder = tmp_path / "job"
    (folder / "kern").mkdir(parents=True)
    (folder / "kern" / "merged.krn").write_text(GT.replace("2f\n4g\n=2", "2f\n4a\n=2"))
    callback = bench.RecordingCallback()
    callback.complete({
        "pageCount": 1,
        "measureMap": [{"measure": 2, "flags": ["DURATION"], "confidence": 0.3}],
        "measureCheck": {"review": {"ai": {"calls": 2, "inputTokens": 900, "outputTokens": 40, "replaced": 1}}},
    })
    original = bench.BENCH
    bench.BENCH = tmp_path / "bench"
    try:
        row = bench._score_run({"id": "x", "groundTruth": {"music": "gt/x.krn"}}, "moi", folder, callback, 3.0)
    finally:
        bench.BENCH = original
    assert row["output"] == "kern"
    assert row["flagReliability"]["review"]["truePositive"] == 1
    assert row["flagReliability"]["residualErrorRate"] == 0.0
    assert row["ai"]["calls"] == 2


def test_summary_averages_by_variant_category_and_source():
    cases = [
        {"id": "a", "category": "piano-grand-staff", "sourceType": "PDF_NATIVE"},
        {"id": "b", "category": "vocal-single-staff", "sourceType": "PHOTO"},
    ]
    flags = {"measures": 4, "wrongMeasures": 1, "missingMeasures": 0,
             "review": {"selected": 2, "truePositive": 1, "falsePositive": 1, "falseNegative": 0},
             "perFlag": {"DURATION": {"flagged": 1, "wrong": 1}}}
    report = {"rows": [
        {"case": "a", "variant": "moi", "noteF1": 0.9, "ser": 0.1, "secondsPerPage": 10, "flagReliability": flags},
        {"case": "b", "variant": "moi", "noteF1": 0.7, "ser": 0.3, "secondsPerPage": 20,
         "ai": {"calls": 3, "inputTokens": 100, "outputTokens": 10, "replaced": 1}},
        {"case": "a", "variant": "cu", "noteF1": 0.5},
    ]}
    rows = bench.summarize([report], cases)["rows"]
    table = {(r["variant"], r["group"], r["value"]): r for r in rows}
    assert table[("moi", "all", "all")]["noteF1"] == 0.8
    assert table[("moi", "all", "all")]["cases"] == 2
    assert table[("moi", "all", "all")]["flagRecall"] == 1.0
    assert table[("moi", "all", "all")]["perFlag"]["DURATION"]["precision"] == 1.0
    assert table[("moi", "all", "all")]["aiCalls"] == 3
    assert table[("moi", "source", "PHOTO")]["noteF1"] == 0.7
    assert table[("moi", "category", "piano-grand-staff")]["reviewLoad"] == 0.5
    assert table[("cu", "all", "all")]["noteF1"] == 0.5


def test_run_mode_with_fake_engine(tmp_path, storage_root, monkeypatch):
    cases, bench_dir = write_case(tmp_path, storage_root)
    monkeypatch.setattr(bench, "BENCH", bench_dir)
    monkeypatch.setattr(bench, "storage_root", lambda: storage_root)

    class Engine(FakeRecognizer):
        model_loaded = True
        error = None

        def load(self):
            pass

    monkeypatch.setattr(engines, "create_engine", lambda *a, **k: Engine(["*clefG2\n*k[b-]\n*M3/4\n2f\n4g\n=\n2f\n4g\n=\n2f\n4g\n="]))
    report = bench.cmd_run(cases, ["moi:OMR_OTTAVA=keep"])
    row = report["rows"][0]
    assert row["variant"] == "moi"
    # Không có music21 thì bước xuất báo lỗi nhưng kern vẫn được chấm
    assert row["status"] in ("COMPLETED", "FAILED")
    assert row["noteF1"] == 1.0
    assert row["modelCalls"] >= 1 and row["modelByKind"]["page"]["calls"] == 1  # đo thời gian theo loại lượt đọc
    config.get_settings.cache_clear()


def test_read_kind_from_the_image_names_the_pipeline_uses():
    assert bench.read_kind("x/pages/page-001.png") == "page"
    assert bench.read_kind("x/routing/page-001-s02.png") == "system"
    assert bench.read_kind("x/routing/page-001-s02-r1-single.png") == "roles"
    assert bench.read_kind("x/routing/page-001-s02-tta+3.png") == "tta"
    assert bench.read_kind("x/routing/page-001-s02.png", 3) == "beam"
    assert bench.read_kind("x/routing/page-001-s02.png", 1) == "system"


def test_peak_rss_is_in_megabytes_not_raw_units():
    import scripts.omr_benchmark as bench

    assert 10 < bench._peak_rss_mb() < 200_000
