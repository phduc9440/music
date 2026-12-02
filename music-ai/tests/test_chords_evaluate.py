"""Đánh giá gợi ý hợp âm (app/chords/evaluate.py), baseline theo luật (app/chords/baseline.py) và script benchmark."""

import importlib.util
from fractions import Fraction
from pathlib import Path

import pytest

from app.chords import baseline
from app.chords.evaluate import ChordTrack, evaluate, harmony_element, harmony_label, parse_symbol, quality, read_track
from app.chords.melody import MelodyNote, load_melody
from app.chords.theory import Key
from tests.chord_samples import harm, n, single

_SPEC = importlib.util.spec_from_file_location(
    "chord_benchmark", Path(__file__).resolve().parents[1] / "scripts" / "chord_benchmark.py"
)
bench = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(bench)


def quarters(*notes):
    return "".join(n(step, octave, 1) for step, octave in notes)


@pytest.mark.parametrize(
    ("text", "root", "kind", "pcs", "bass"),
    [
        ("C", 0, "major", {0, 4, 7}, None),
        ("Am", 9, "minor", {9, 0, 4}, None),
        ("G/B", 7, "major", {7, 11, 2}, 11),
        ("C7", 0, "dominant", {0, 4, 7, 10}, None),
        ("Csus4", 0, "suspended-fourth", {0, 5, 7}, None),
        ("Em(b5)", 4, "diminished", {4, 7, 10}, None),
        ("Bbmaj7", 10, "major-seventh", {10, 2, 5, 9}, None),
        ("F#m7b5", 6, "half-diminished", {6, 9, 0, 4}, None),
        ("E♭", 3, "major", {3, 7, 10}, None),
    ],
)
def test_parse_symbol(text, root, kind, pcs, bass):
    chord = parse_symbol(text)
    assert (chord.root, chord.kind, set(chord.pcs), chord.bass) == (root, kind, pcs, bass)


def test_parse_symbol_rejects_garbage():
    with pytest.raises(ValueError):
        parse_symbol("H7")


def test_harmony_element_round_trips_through_label():
    for text in ("G/B", "Em(b5)", "C7sus4", "Bbmaj7"):
        assert harmony_label(harmony_element(text)) == parse_symbol(text)
    element = harmony_element("Bb/D", staves=2, staff=1)
    assert element.findtext("root/root-alter") == "-1" and element.findtext("bass/bass-step") == "D"
    assert element.findtext("staff") == "1"


def test_quality_groups():
    assert quality("dominant") == "maj" and quality("minor-seventh") == "min"
    assert quality("half-diminished") == "dim" and quality("suspended-fourth") == "sus" and quality("power") == "other"


def test_track_lookup_and_changes():
    c, g = parse_symbol("C"), parse_symbol("G")
    track = ChordTrack([(Fraction(4), g), (Fraction(0), c), (Fraction(6), g), (Fraction(8), c)])
    assert track.at(Fraction(-1)) is None
    assert track.at(Fraction(0)) == c and track.at(Fraction(5)) == g and track.at(Fraction(9)) == c
    assert track.changes() == 3  # G lặp lại liền nhau tính một lần


def test_evaluate_weights_by_duration_and_skips_notes_before_first_reference_chord():
    c, g, am = parse_symbol("C"), parse_symbol("G"), parse_symbol("Am")
    melody = [
        MelodyNote(67, Fraction(0), Fraction(1)),  # trước hợp âm tham chiếu đầu: không chấm đúng/sai
        MelodyNote(60, Fraction(1), Fraction(2)),  # tham chiếu C, gợi ý C
        MelodyNote(62, Fraction(3), Fraction(1)),  # tham chiếu G, gợi ý Am (sai gốc)
    ]
    reference = ChordTrack([(Fraction(1), c), (Fraction(3), g)])
    predicted = ChordTrack([(Fraction(0), c), (Fraction(3), am)])
    result = evaluate(melody, reference, predicted, measures=1)
    assert result["rootAccuracy"] == round(2 / 3, 4)
    assert result["majMinAccuracy"] == round(2 / 3, 4)
    assert result["chordToneRate"] == 0.75  # G (1 phách) và C (2 phách) thuộc C; D không thuộc Am
    assert result["referenceChordToneRate"] == 0.75  # D thuộc G; nốt đầu chưa có hợp âm tham chiếu
    assert result["changesPerMeasure"] == 2.0


def test_baseline_picks_tonic_subdominant_dominant_for_a_simple_tune():
    data = single([
        quarters(("C", 4), ("E", 4), ("G", 4), ("E", 4)),
        quarters(("F", 4), ("A", 4), ("C", 5), ("A", 4)),
        quarters(("G", 4), ("B", 4), ("D", 5), ("B", 4)),
        n("C", 5, 4),
    ])
    track = baseline.harmonize(load_melody(data), Key(0, "major", 0))
    roots = [chord.root for _, chord in track.events]
    assert roots == [0, 5, 7, 0]


def test_baseline_minor_key_uses_major_dominant():
    options = {chord.root: chord.kind for chord, _ in baseline.candidates(Key(9, "minor", 0))}
    assert options[9] == "minor" and options[4] == "major"


def test_add_chords_and_reference_track(tmp_path):
    data = single([quarters(("C", 4), ("E", 4), ("G", 4), ("E", 4)), quarters(("G", 4), ("B", 4), ("D", 5), ("B", 4))])
    xml = bench.add_chords(data, bench.parse_chord_spec("1:C, 2@2:G7"))
    track = read_track(load_melody(xml).part)
    assert [(pos, chord.root, chord.kind) for pos, chord in track.events] == [(0, 0, "major"), (6, 7, "dominant")]


def test_score_file_compares_model_and_baseline(tmp_path):
    data = single([harm("C") + quarters(("C", 4), ("E", 4), ("G", 4), ("E", 4)),
                   harm("F") + quarters(("F", 4), ("A", 4), ("C", 5), ("A", 4)),
                   harm("G") + quarters(("G", 4), ("B", 4), ("D", 5), ("B", 4)),
                   harm("C") + n("C", 5, 4)])
    path = tmp_path / "ref.musicxml"
    path.write_bytes(data)
    row = bench.score_file(path, seeds=[1, 2])
    assert row["keyOk"] is True and row["referenceChords"] == 4
    assert row["baseline"]["rootAccuracy"] == 1.0
    assert 0.0 <= row["model"]["rootAccuracy"] <= 1.0 and row["modelSeeds"] == 2
    assert "rootAccuracyStd" in row["model"]
