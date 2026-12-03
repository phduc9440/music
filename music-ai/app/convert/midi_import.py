"""MIDI -> MusicXML cho bản nhạc nhập từ file MIDI khi máy chủ không có MuseScore (``POST /convert/midi-to-musicxml``).

music21 đọc MIDI, làm tròn về nốt móc kép / liên ba móc đơn rồi :mod:`app.convert.musicxml` chuẩn hóa như mọi nguồn khác.
Trước khi đưa cho music21, các track được sắp lại ở mức sự kiện:

* mỗi cặp (track, kênh) có nốt là một khuông, nên file định dạng 0 (mọi kênh chung một track) không bị dồn lại;
* kênh 10 (trống) bị bỏ vì số nốt ở đó là loại trống chứ không phải cao độ;
* chỉ có một track mà nốt trải hơn hai quãng tám quanh Đô giữa thì đó là hai tay ghi chung: chia ở Đô giữa, cùng điểm
  chia mặc định của trang ghi từ đàn.
"""

from __future__ import annotations

import logging
import os
import tempfile
from pathlib import Path
from typing import Any, Optional

from app.convert.errors import ConversionError
from app.convert.midi import DRUM_CHANNEL
from app.convert.musicxml import NormalizeResult, normalize_musicxml

log = logging.getLogger(__name__)

SPLIT_MIDI = 60
MIN_SPLIT_RANGE = 24
# Số phần chia của một nốt đen: móc kép và liên ba móc đơn
GRID = (4, 3)

# Một nốt: (tick nhấn, tick nhả, cao độ, lực đánh)
Note = tuple[int, int, int, int]


def midi_file_to_musicxml_file(in_path: Path, out_path: Path, tempo_bpm: Optional[int] = None) -> NormalizeResult:
    """Đọc MIDI ``in_path``, chuyển thành MusicXML đã chuẩn hóa rồi ghi ``out_path`` (qua file tạm rồi đổi tên).

    Ném :class:`ConversionError` nếu thiếu music21, MIDI hỏng, hoặc không có nốt nào ngoài kênh trống.
    """
    try:
        from music21 import midi  # noqa: PLC0415
    except ImportError as exc:
        raise ConversionError("chưa cài music21 (pip install music21)") from exc

    try:
        source = midi.MidiFile()
        source.readstr(in_path.read_bytes())
    except Exception as exc:  # noqa: BLE001 - music21 ném nhiều loại lỗi khi gặp MIDI hỏng
        raise ConversionError(f"MIDI không đọc được: {type(exc).__name__}: {exc}") from exc

    warnings: list[str] = []
    meta, staves = _read_staves(source, warnings)
    if not staves:
        raise ConversionError("MIDI không có nốt nào")

    try:
        score = midi.translate.midiFileToStream(
            _build_file(source.ticksPerQuarterNote, meta, staves), quantizePost=True, quarterLengthDivisors=GRID
        )
        _spell(score)
        _pad_measures(score)
        with tempfile.TemporaryDirectory(prefix="music-ai-") as workdir:
            raw = Path(score.write("musicxml", fp=str(Path(workdir) / "raw.musicxml"))).read_bytes()
    except Exception as exc:  # noqa: BLE001
        raise ConversionError(f"music21 không chuyển được MIDI: {type(exc).__name__}: {exc}") from exc

    result = normalize_musicxml(raw, tempo_bpm)
    result.warnings[:0] = warnings
    out_path.parent.mkdir(parents=True, exist_ok=True)
    temp = out_path.with_name(out_path.name + ".tmp")
    temp.write_bytes(result.xml)
    os.replace(temp, out_path)
    log.info("Đã chuyển MIDI thành %s: %s ô nhịp, %s staff", out_path.name, result.measure_count, result.staff_count)
    return result


def _read_staves(source: Any, warnings: list[str]) -> tuple[list[tuple[int, Any]], list[list[Note]]]:
    """Các sự kiện chung (tempo, số chỉ nhịp, khóa nhạc) và nốt của từng khuông, theo thứ tự trong file."""
    from music21.midi import ChannelVoiceMessages, MetaEvents  # noqa: PLC0415

    shared = (MetaEvents.SET_TEMPO, MetaEvents.TIME_SIGNATURE, MetaEvents.KEY_SIGNATURE)
    meta: list[tuple[int, Any]] = []
    staves: list[list[Note]] = []
    drums = False
    for track in source.tracks:
        now = 0
        open_notes: dict[tuple[int, int], list[tuple[int, int]]] = {}
        by_channel: dict[int, list[Note]] = {}
        for event in track.events:
            if event.isDeltaTime():
                now += event.time
            elif event.type in shared:
                meta.append((now, event))
            elif event.type in (ChannelVoiceMessages.NOTE_ON, ChannelVoiceMessages.NOTE_OFF):
                channel = event.channel - 1  # music21 đếm kênh từ 1
                if channel == DRUM_CHANNEL:
                    drums = True
                    continue
                key = (channel, event.pitch)
                if event.isNoteOn():
                    open_notes.setdefault(key, []).append((now, event.velocity))
                elif open_notes.get(key):
                    start, velocity = open_notes[key].pop(0)
                    if now > start:
                        by_channel.setdefault(channel, []).append((start, now, event.pitch, velocity))
        # Nốt không có lệnh nhả: ngân tới hết track
        for (channel, pitch), pending in open_notes.items():
            by_channel.setdefault(channel, []).extend((on, now, pitch, vel) for on, vel in pending if now > on)
        staves.extend(notes for _, notes in sorted(by_channel.items()) if notes)

    if drums:
        warnings.append("Bỏ kênh trống (kênh 10) của file MIDI")
    if len(staves) == 1:
        pitches = [note[2] for note in staves[0]]
        if min(pitches) < SPLIT_MIDI <= max(pitches) and max(pitches) - min(pitches) > MIN_SPLIT_RANGE:
            upper = [note for note in staves[0] if note[2] >= SPLIT_MIDI]
            staves = [upper, [note for note in staves[0] if note[2] < SPLIT_MIDI]]
            warnings.append("File MIDI chỉ có một track: chia hai tay ở Đô giữa")
    return meta, staves


def _build_file(ticks: int, meta: list[tuple[int, Any]], staves: list[list[Note]]) -> Any:
    """Ghép lại thành MIDI định dạng 1: track đầu giữ tempo / số chỉ nhịp, rồi mỗi khuông một track."""
    from music21 import midi  # noqa: PLC0415

    built = midi.MidiFile()
    built.format = 1
    built.ticksPerQuarterNote = ticks
    end = max(note[1] for notes in staves for note in notes)

    def add_track(timed: list[tuple[int, int, Any]]) -> None:
        track = midi.MidiTrack(len(built.tracks))
        now = 0
        closing = midi.MidiEvent(track, type=midi.MetaEvents.END_OF_TRACK)
        closing.data = b""
        for at, _, event in [*sorted(timed, key=lambda item: item[:2]), (max(now, end), 2, closing)]:
            delta = midi.DeltaTime(track, time=max(0, at - now))
            now = max(now, at)
            event.track = track
            track.events += [delta, event]
        built.tracks.append(track)

    add_track([(at, 0, event) for at, event in meta])
    for index, notes in enumerate(staves):
        channel = index % 15 + 1
        if channel > DRUM_CHANNEL:
            channel += 1
        timed = []
        for on, off, pitch, velocity in notes:
            for at, order, kind, value in (
                (on, 1, midi.ChannelVoiceMessages.NOTE_ON, velocity),
                (off, 0, midi.ChannelVoiceMessages.NOTE_OFF, 0),
            ):
                event = midi.MidiEvent(None, type=kind, channel=channel)
                event.pitch, event.velocity = pitch, value
                timed.append((at, order, event))
        add_track(timed)
    return built


def _spell(score: Any) -> None:
    """Viết nốt theo khóa nhạc: MIDI chỉ có số nốt, music21 mặc định viết La giáng thành Sol thăng ở mọi giọng.

    File không ghi khóa nhạc thì đoán theo các nốt. File đổi giọng giữa bài thì giữ cách viết mặc định.
    """
    from music21 import key, pitch, stream  # noqa: PLC0415

    written = list(score.recurse().getElementsByClass(key.KeySignature))
    if not written:
        found = score.analyze("key")
        for part in score.parts:
            first = part.getElementsByClass(stream.Measure).first()
            if first is not None:
                first.insert(0, key.Key(found.tonic.name, found.mode))
    elif len({signature.sharps for signature in written}) == 1:
        found = written[0]
    else:
        return

    names = {p.pitchClass: p.name for p in key.KeySignature(found.sharps).getScale("major").getPitches("C4", "B4")}
    for element in score.recurse().notes:
        for current in element.pitches:
            name = names.get(current.pitchClass)
            if name is None or name == current.name:
                continue
            spelled = pitch.Pitch(name, octave=current.octave)
            spelled.octave += round((current.midi - spelled.midi) / 12)  # Si thăng / Đô giáng nằm ở quãng tám bên cạnh
            current.name, current.octave = spelled.name, spelled.octave
    for part in score.parts:
        part.makeAccidentals(inPlace=True, overrideStatus=True)


def _pad_measures(score: Any) -> None:
    """Khuông kết thúc sớm được thêm ô lặng cho đủ số ô của khuông dài nhất."""
    from music21 import note, stream  # noqa: PLC0415

    measures = [list(part.getElementsByClass(stream.Measure)) for part in score.parts]
    longest = max(measures, key=len, default=[])
    for part, own in zip(score.parts, measures):
        for model in longest[len(own) :]:
            rest = note.Rest(quarterLength=model.barDuration.quarterLength)
            rest.fullMeasure = True
            part.insert(model.offset, stream.Measure([rest], number=model.number))
