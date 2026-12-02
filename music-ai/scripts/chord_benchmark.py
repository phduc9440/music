"""Đánh giá gợi ý hợp âm (AutoHarmonizer) so với hợp âm in trên bản nhạc gốc, và so với baseline theo luật.

Chạy từ thư mục music-ai (cần music21 và numpy, không cần torch)::

    # 1. Tạo bản tham chiếu từ kho music21 (dân ca Nottingham, lead sheet có hợp âm) vào benchmark/chords/
    python scripts/chord_benchmark.py prepare

    # 2. Thêm bản tham chiếu từ ground truth kern + hợp âm chép từ bản in ("ô[@phách]:hợp_âm", phách tính từ 0)
    python scripts/chord_benchmark.py add benchmark/gt/dang/score.krn --name dang --chords "1:F,2:Am,3:Dm,6:Em(b5)"

    # 3. Chấm: mỗi bài chạy model với vài hạt giống (phương án A) và baseline theo luật
    python scripts/chord_benchmark.py run --seeds 5

Bản tham chiếu là MusicXML có ``<harmony>`` đúng bản in, đặt trong ``benchmark/chords/`` (thư mục cục bộ, không commit).
Metric: :mod:`app.chords.evaluate`. Kết quả ghi ``benchmark/results/chords-<thời-gian>.json`` (+ ``.md``).
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.chords import baseline  # noqa: E402
from app.chords.evaluate import ChordTrack, evaluate, harmony_element, read_track  # noqa: E402
from app.chords.melody import _measure_layout, load_melody  # noqa: E402
from app.chords.theory import Key, detect_key, major_tonic_of  # noqa: E402
from app.chords.writer import divisions_per_measure, insert_harmony, serialize  # noqa: E402

BENCH = ROOT / "benchmark"
CHORDS = BENCH / "chords"
METRICS = ("rootAccuracy", "majMinAccuracy", "exactAccuracy", "chordToneRate", "strongChordToneRate",
           "changesPerMeasure")

# Bài có hợp âm trong kho music21: (đường dẫn trong kho, số bài lấy, hóa biểu đúng nếu file ghi sai). Hai lead sheet của
# kho ghi hóa biểu Đô trưởng nhưng bài ở Fa trưởng (hợp âm F, Bb, C7; music21 analyze("key") cũng ra F major, nốt Si
# đều ghi giáng bằng dấu hóa bất thường), nên sửa hóa biểu thành một dấu giáng; cao độ nốt không đổi.
CORPUS = (("nottingham-dataset/reelsa-c.abc", 2, None), ("leadSheet/fosterBrownHair.mxl", 1, -1),
          ("leadSheet/berlinAlexandersRagtime.mxl", 1, -1))


# ====================================================================== tạo bản tham chiếu


def cmd_prepare(out: Path) -> list[Path]:
    from music21 import corpus, harmony  # noqa: PLC0415

    out.mkdir(parents=True, exist_ok=True)
    written = []
    for path, count, fifths in CORPUS:
        parsed = corpus.parse(path)
        scores = list(parsed.scores)[:count] if hasattr(parsed, "scores") else [parsed]
        for index, score in enumerate(scores, start=1):
            if not list(score.recurse().getElementsByClass(harmony.ChordSymbol)):
                continue
            name = Path(path).stem + (f"-{index}" if count > 1 else "")
            target = out / f"{name}.musicxml"
            score.write("musicxml", fp=str(target))
            if fifths is not None:
                _set_key(target, fifths)
            written.append(target)
            print(f"Đã ghi {target}")
    return written


def _set_key(path: Path, fifths: int) -> None:
    """Ghi lại hóa biểu ở đầu bài (cao độ nốt trong MusicXML có ``<alter>`` riêng nên không đổi)."""
    root = ET.parse(path).getroot()
    for key in root.iter("key"):
        if key.find("fifths") is not None:
            key.find("fifths").text = str(fifths)
        break
    path.write_bytes(ET.tostring(root, encoding="utf-8", xml_declaration=True))


def parse_chord_spec(spec: str) -> list[tuple[int, Fraction, str]]:
    """``"1:F,4@1.5:C7"`` → ``[(1, 0, "F"), (4, 3/2, "C7")]`` (ô bắt đầu 1, phách đen tính từ đầu ô)."""
    out = []
    for item in filter(None, (part.strip() for part in spec.split(","))):
        where, _, text = item.partition(":")
        measure, _, beat = where.partition("@")
        out.append((int(measure), Fraction(beat) if beat else Fraction(0), text.strip()))
    return out


def add_chords(data: bytes, chords: list[tuple[int, Fraction, str]], staff: int = 1) -> bytes:
    """Chèn hợp âm vào part đầu tiên có cao độ (khuông ``staff``) của một MusicXML."""
    src = load_melody(data, strip_harmonies=True)
    measures = src.part.findall("measure")
    divisions = divisions_per_measure(measures)
    for number, beat, text in chords:
        if not 1 <= number <= len(measures):
            raise SystemExit(f"Ô {number} không có (bài có {len(measures)} ô)")
        element = harmony_element(text, src.staves, staff)
        if not insert_harmony(measures[number - 1], divisions[number - 1], beat, element, staff):
            raise SystemExit(f"Không có nốt để gắn hợp âm {text} ở ô {number}")
    return serialize(src.prolog, src.root)


def cmd_add(kern: Path, name: str, spec: str, out: Path) -> Path:
    from app.convert.kern import kern_file_to_musicxml_file  # noqa: PLC0415

    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="chord-ref-") as tmp:
        xml = Path(tmp) / "melody.musicxml"
        if kern.suffix.lower() in (".krn", ".kern"):
            kern_file_to_musicxml_file(kern, xml, None, title=name)
        else:
            xml.write_bytes(kern.read_bytes())
        target = out / f"{name}.musicxml"
        target.write_bytes(add_chords(xml.read_bytes(), parse_chord_spec(spec)))
    print(f"Đã ghi {target}")
    return target


# ====================================================================== chấm


def reference_key(src) -> Key:
    mode = (src.part.findtext("measure/attributes/key/mode") or "major").strip().lower()
    fifths = src.fifths or 0
    tonic = major_tonic_of(fifths)
    return Key((tonic + 9) % 12 if mode == "minor" else tonic, "minor" if mode == "minor" else "major", fifths)


def beat_of(part: ET.Element) -> Fraction:
    info = _measure_layout(part)[0]
    compound = info.beat_type >= 8 and info.beats % 3 == 0 and info.beats > 3
    return Fraction(4, info.beat_type) * (3 if compound else 1)


def score_file(
    path: Path,
    seeds: list[int],
    style: str = "NATURAL",
    options: int = 3,
    creativity: str = "BALANCED",
    density: str = "NORMAL",
) -> dict:
    """Chấm một bản tham chiếu: model (mỗi hạt giống một lần, phương án A như người dùng thấy đầu tiên) và baseline.

    ``options``: số phương án model rút mỗi lần (như sản phẩm, mặc định 3); phương án A là phương án model chấm cao
    nhất trong số đó."""
    from app.chords.generate import generate_file  # noqa: PLC0415

    data = path.read_bytes()
    src = load_melody(data)
    melody = [note for step in src.steps for note in step.notes]
    reference = read_track(src.part)
    part_index = src.root.findall("part").index(src.part)
    measures = len(src.part.findall("measure"))
    beat = beat_of(src.part)
    true_key = reference_key(src)
    found_key = detect_key(melody, src.fifths)

    plain = load_melody(data, strip_harmonies=True)
    rule = baseline.harmonize(plain, found_key)
    row: dict = {
        "case": path.stem,
        "measures": measures,
        "referenceChords": reference.changes(),
        "keyTrue": f"{true_key.tonic}:{true_key.mode}",
        "keyDetected": f"{found_key.tonic}:{found_key.mode}",
        "keyOk": (found_key.tonic, found_key.mode) == (true_key.tonic, true_key.mode),
        "baseline": evaluate(melody, reference, rule, measures, beat),
    }
    runs = []
    with tempfile.TemporaryDirectory(prefix="chord-bench-") as tmp:
        stripped = Path(tmp) / "in.musicxml"
        stripped.write_bytes(serialize(plain.prolog, plain.root))
        for seed in seeds:
            out = Path(tmp) / f"out-{seed}.musicxml"
            generate_file(stripped, out, style, creativity=creativity, density=density, options=options, seed=seed,
                          replace_existing=True, part_index=part_index, staff=src.staff)
            predicted_part = ET.parse(out).getroot().findall("part")[part_index]
            runs.append(evaluate(melody, reference, read_track(predicted_part), measures, beat))
    row["model"] = _average(runs)
    row["modelSeeds"] = len(runs)
    return row


def _average(runs: list[dict]) -> dict:
    out = {}
    for key in runs[0] if runs else []:
        values = [r[key] for r in runs if isinstance(r.get(key), (int, float))]
        if not values:
            out[key] = None
            continue
        out[key] = round(statistics.mean(values), 4)
        if len(values) > 1 and key in METRICS:
            out[key + "Std"] = round(statistics.pstdev(values), 4)
    return out


def cmd_run(
    folder: Path,
    seeds: list[int],
    style: str,
    options: int = 3,
    creativity: str = "BALANCED",
    density: str = "NORMAL",
) -> dict:
    files = sorted(folder.glob("*.musicxml")) + sorted(folder.glob("*.xml"))
    if not files:
        raise SystemExit(f"Chưa có bản tham chiếu trong {folder} (chạy prepare / add trước)")
    rows = []
    for path in files:
        started = time.monotonic()
        row = score_file(path, seeds, style, options, creativity, density)
        row["seconds"] = round(time.monotonic() - started, 1)
        rows.append(row)
        print(json.dumps(row, ensure_ascii=False))
    total = {
        "case": "TRUNG BÌNH",
        "measures": sum(r["measures"] for r in rows),
        "keyOk": round(sum(r["keyOk"] for r in rows) / len(rows), 4),
        "baseline": _average([r["baseline"] for r in rows]),
        "model": _average([r["model"] for r in rows]),
    }
    _print(rows + [total])
    return {"mode": "chords", "style": style, "creativity": creativity, "density": density, "options": options,
            "seeds": seeds, "rows": rows, "total": total}


def _print(rows: list[dict]) -> None:
    head = ["case", "who", *METRICS]
    print("\n" + " | ".join(head))
    for r in rows:
        for who in ("model", "baseline"):
            values = r.get(who) or {}
            print(" | ".join([r["case"], who] + ["-" if values.get(k) is None else str(values[k]) for k in METRICS]))
        print(" | ".join([r["case"], "tham chiếu", "-", "-", "-", str((r.get("model") or {}).get(
            "referenceChordToneRate", "-")), "-", str((r.get("model") or {}).get("referenceChangesPerMeasure", "-"))]))


def _write(report: dict) -> Path:
    out_dir = BENCH / "results"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    path = out_dir / f"chords-{stamp}.json"
    path.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    lines = [f"# Gợi ý hợp âm {stamp} (màu {report['style']}, độ sáng tạo {report['creativity']}, mật độ "
             f"{report['density']}, {report['options']} phương án, {len(report['seeds'])} hạt giống)", "",
             "| Bài | Ô | Giọng đoán đúng | Ai | " + " | ".join(METRICS) + " |",
             "|---|---|---|---|" + "---|" * len(METRICS)]
    for r in report["rows"] + [report["total"]]:
        for who in ("model", "baseline"):
            values = r.get(who) or {}
            cells = ["-" if values.get(k) is None else str(values[k]) for k in METRICS]
            lines.append(f"| {r['case']} | {r['measures']} | {r['keyOk']} | {who} | " + " | ".join(cells) + " |")
    path.with_suffix(".md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="mode", required=True)
    prepare = sub.add_parser("prepare", help="tạo bản tham chiếu từ kho music21")
    prepare.add_argument("--out", type=Path, default=CHORDS)
    add = sub.add_parser("add", help="tạo bản tham chiếu từ kern/MusicXML + hợp âm chép từ bản in")
    add.add_argument("source", type=Path)
    add.add_argument("--name", required=True)
    add.add_argument("--chords", required=True, help='"ô[@phách]:hợp_âm,..." ví dụ "1:F,2:Am,4@1:G/B"')
    add.add_argument("--out", type=Path, default=CHORDS)
    run = sub.add_parser("run", help="chấm model và baseline trên các bản tham chiếu")
    run.add_argument("--dir", type=Path, default=CHORDS)
    run.add_argument("--seeds", type=int, default=5)
    run.add_argument("--style", default="NATURAL")
    run.add_argument("--options", type=int, default=3, help="số phương án model rút mỗi lần (chấm phương án A)")
    run.add_argument("--creativity", default="BALANCED", help="SAFE / BALANCED / BOLD")
    run.add_argument("--density", default="NORMAL", help="SPARSE / NORMAL / DENSE")
    run.add_argument("--no-save", action="store_true")
    args = parser.parse_args()
    if args.mode == "prepare":
        cmd_prepare(args.out)
    elif args.mode == "add":
        cmd_add(args.source, args.name, args.chords, args.out)
    else:
        report = cmd_run(args.dir, list(range(1, args.seeds + 1)), args.style.upper(), args.options,
                         args.creativity.upper(), args.density.upper())
        if not args.no_save:
            print(f"\nĐã ghi {_write(report)}")


if __name__ == "__main__":
    main()
