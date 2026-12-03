"""MIDI -> MusicXML bằng music21 (``/convert/midi-to-musicxml``). Gọi thẳng hàm của endpoint nên không cần httpx."""

import struct
import xml.etree.ElementTree as ET

import pytest

pytest.importorskip("music21")
pytest.importorskip("fastapi")

from fastapi import HTTPException  # noqa: E402
from pydantic import ValidationError  # noqa: E402

from app import main  # noqa: E402
from app.convert.midi import musicxml_to_midi_bytes  # noqa: E402
from app.convert.score_xml import parse_part_events  # noqa: E402
from app.schemas import MidiToMusicXmlRequest  # noqa: E402
from tests.xml_samples import piano_grand_staff  # noqa: E402

MIDI_PATH = "scores/a/original/song.mid"
OUT_PATH = "scores/a/musicxml/v1.musicxml"
TICKS = 480


def _vlq(value: int) -> bytes:
    out = [value & 0x7F]
    while value := value >> 7:
        out.insert(0, value & 0x7F | 0x80)
    return bytes(out)


def smf(tracks, meta=b"", fmt=1) -> bytes:
    """MIDI từ danh sách track; mỗi nốt là ``(kênh từ 0, cao độ, phách nhấn, phách nhả)``."""
    chunks = []
    for index, notes in enumerate(tracks):
        events = []
        for channel, pitch, on, off in notes:
            events.append((int(on * TICKS), 1, bytes([0x90 | channel, pitch, 80])))
            events.append((int(off * TICKS), 0, bytes([0x80 | channel, pitch, 0])))
        body, now = meta if index == 0 else b"", 0
        for at, _, data in sorted(events):
            body += _vlq(at - now) + data
            now = at
        body += b"\x00\xff\x2f\x00"
        chunks.append(b"MTrk" + struct.pack(">I", len(body)) + body)
    return b"MThd" + struct.pack(">IHHH", 6, fmt, len(chunks), TICKS) + b"".join(chunks)


@pytest.fixture()
def convert(storage_root):
    def run(data: bytes):
        target = storage_root / MIDI_PATH
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        result = main.convert_midi_to_musicxml(MidiToMusicXmlRequest(midiPath=MIDI_PATH, outPath=OUT_PATH))
        return result, ET.fromstring((storage_root / OUT_PATH).read_bytes())

    return run


def pitches_by_staff(root):
    staves = {}
    for part in root.findall("part"):
        for event in parse_part_events(part)[0]:
            staves.setdefault(event.staff, []).append(event.midi)
    return {staff: sorted(values) for staff, values in staves.items()}


def test_round_trip_keeps_notes_meter_and_tempo(convert):
    source = piano_grand_staff()
    midi, _ = musicxml_to_midi_bytes(source, 96)

    result, root = convert(midi)

    assert (result["measureCount"], result["staffCount"]) == (2, 2)
    assert (result["timeSignature"], result["tempoBpm"]) == ("3/4", 96)
    again, _ = musicxml_to_midi_bytes(ET.tostring(root), 96)
    assert note_events(again) == note_events(midi)


def note_events(data: bytes):
    """Các nốt ``(phách nhấn, phách nhả, cao độ)`` của một file MIDI."""
    from music21 import midi

    from app.convert.midi_import import _read_staves

    parsed = midi.MidiFile()
    parsed.readstr(data)
    _, staves = _read_staves(parsed, [])
    return sorted((on / TICKS, off / TICKS, pitch) for notes in staves for on, off, pitch, _ in notes)


def test_single_wide_track_is_split_into_two_hands(convert):
    melody = [(0, 72 + i, i, i + 1) for i in range(4)]
    result, root = convert(smf([melody + [(0, 43, 0, 4)]]))

    assert result["staffCount"] == 2
    assert pitches_by_staff(root) == {1: [72, 73, 74, 75], 2: [43]}
    assert any("Đô giữa" in warning for warning in result["warnings"])


def test_melody_around_middle_c_stays_on_one_staff(convert):
    result, _ = convert(smf([[(0, p, i, i + 1) for i, p in enumerate((57, 60, 64, 67))]]))
    assert result["staffCount"] == 1


def test_format_0_channels_become_staves_and_drums_are_dropped(convert):
    notes = [(0, 76, 0, 4), (1, 48, 0, 4), (9, 36, 0, 1), (9, 38, 1, 2)]
    result, root = convert(smf([notes], fmt=0))

    assert pitches_by_staff(root) == {1: [76], 2: [48]}
    assert any("kênh 10" in warning for warning in result["warnings"])


def test_shorter_hand_is_padded_with_rests(convert):
    right = [(0, 72, i, i + 1) for i in range(12)]
    result, root = convert(smf([right, [(1, 48, 0, 4)]]))

    assert result["measureCount"] == 3
    assert result["warnings"] == []
    last = root.find("part").findall("measure")[-1]
    assert [n.find("rest") is not None for n in last.findall("note") if n.findtext("staff") == "2"] == [True]


def test_notes_are_spelled_in_the_written_key(convert):
    e_flat_major = b"\x00\xff\x59\x02\xfd\x00"
    _, root = convert(smf([[(0, p, i, i + 1) for i, p in enumerate((63, 68, 70, 75))]], meta=e_flat_major))

    names = [(n.findtext("pitch/step"), n.findtext("pitch/alter")) for n in root.iter("note") if n.find("pitch") is not None]
    assert names == [("E", "-1"), ("A", "-1"), ("B", "-1"), ("E", "-1")]
    assert root.find(".//accidental") is None


@pytest.mark.parametrize("data", [b"khong phai midi", b"MThd\x00\x00\x00\x06\x00\x01", smf([[]]), smf([[(9, 36, 0, 1)]])])
def test_broken_or_empty_midi_is_422(convert, storage_root, data):
    with pytest.raises(HTTPException) as error:
        convert(data)
    assert error.value.status_code == 422
    assert not (storage_root / OUT_PATH).exists()


def test_paths_must_exist_and_stay_in_one_score(storage_root):
    with pytest.raises(ValidationError):  # chưa có file MIDI
        MidiToMusicXmlRequest(midiPath=MIDI_PATH, outPath=OUT_PATH)
    (storage_root / MIDI_PATH).parent.mkdir(parents=True)
    (storage_root / MIDI_PATH).write_bytes(b"MThd")
    MidiToMusicXmlRequest(midiPath=MIDI_PATH, outPath=OUT_PATH)
    for out in ("scores/b/musicxml/v1.musicxml", "scores/a/../b/v1.musicxml", "scores/a/v1.txt"):
        with pytest.raises(ValidationError):
            MidiToMusicXmlRequest(midiPath=MIDI_PATH, outPath=out)
