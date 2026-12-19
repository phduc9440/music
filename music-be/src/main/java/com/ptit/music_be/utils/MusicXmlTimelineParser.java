package com.ptit.music_be.utils;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

import com.ptit.music_be.dto.response.StudioTimelineResponse;
import com.ptit.music_be.dto.response.StudioTimelineResponse.Measure;
import com.ptit.music_be.dto.response.StudioTimelineResponse.Note;
import com.ptit.music_be.dto.response.StudioTimelineResponse.OsmdPosition;
import com.ptit.music_be.dto.response.StudioTimelineResponse.Step;
import com.ptit.music_be.dto.response.StudioTimelineResponse.TempoChange;
import com.ptit.music_be.dto.response.StudioTimelineResponse.TimeSignature;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.ScoreErrorCode;

/**
 * Builds the score timeline used by the interactive practice studio.
 *
 * <p>ST-08: dấu nhắc lại (forward/backward, times) và volta (ending 1, 2...) được mở theo thứ tự phát như Player, nên
 * {@code measures}, {@code measureCount} và {@code Note.measure} là thứ tự lượt phát (từ 1); {@code Measure.source} là số
 * ô trên bản nhạc. Tay trái / phải chỉ gán cho part có 2 khuông (khuông 1 = phải, khuông 2 = trái); part 1 khuông (giai
 * điệu, từng bè) không có tay.
 *
 * <p>Nhịp chấm điểm phải khớp với tiếng Player phát ({@code music-web/.../editor/audio/playback.ts},
 * {@code playOrder.ts}): D.C./D.S./Coda/Fine được mở cùng quy tắc; fermata (nốt dài gấp đôi) và rit./accel. (tempo đổi dần)
 * thành các đổi tempo; nốt hoa mỹ lấy thời gian của nốt chính (nốt hoa mỹ sau lấy ở cuối nốt trước); một phím không thể bấm
 * hai lần cùng lúc nên nốt trùng (hai bè đồng âm) chỉ chấm một.
 */
public final class MusicXmlTimelineParser {

    private static final Map<String, Integer> STEP_SEMITONES =
            Map.of("C", 0, "D", 2, "E", 4, "F", 5, "G", 7, "A", 9, "B", 11);

    private MusicXmlTimelineParser() {}

    public static StudioTimelineResponse parse(
            String scoreId, String contentHash, String title, int fallbackTempoBpm, byte[] xml) {
        Document document = MusicXmlInspector.parseStored(xml);
        Element root = document.getDocumentElement();
        if (root == null || !"score-partwise".equals(root.getTagName())) {
            throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
        }

        List<Element> parts = childElements(root, "part");
        if (parts.isEmpty()) {
            throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
        }

        int measureCount = parts.stream()
                .mapToInt(part -> childElements(part, "measure").size())
                .max()
                .orElse(0);
        if (measureCount == 0) {
            throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
        }

        Map<Integer, TimeSignature> signatures = new TreeMap<>();
        Map<Integer, List<TempoMark>> tempos = new HashMap<>();
        boolean[] implicitMeasures = new boolean[measureCount + 1];
        double[] measureLengths = new double[measureCount + 1];
        List<RawNote> rawNotes = new ArrayList<>();
        boolean hasJumps = false;
        int[] partStaves = new int[parts.size()];
        RepeatInfo[] repeatInfo = new RepeatInfo[measureCount + 1];
        for (int m = 0; m <= measureCount; m++) {
            repeatInfo[m] = new RepeatInfo();
        }
        /** Fermata của từng ô (mọi part): (đầu, cuối) nốt đen kể từ đầu ô. */
        Map<Integer, List<double[]>> fermatas = new HashMap<>();
        /** Chỉ dẫn tempo đổi dần và dấu tempo của từng ô (mọi part), để dựng đoạn chậm/nhanh dần như Player. */
        Map<Integer, List<GradualMark>> gradualMarks = new HashMap<>();
        /** Dấu ngắt nghỉ của từng ô (mọi part): vị trí (nốt đen từ đầu ô) kết thúc nốt mang dấu. */
        Map<Integer, java.util.TreeSet<Double>> caesuras = new HashMap<>();

        for (int partIndex = 0; partIndex < parts.size(); partIndex++) {
            Element part = parts.get(partIndex);
            List<Element> partMeasures = childElements(part, "measure");
            partStaves[partIndex] = 1;
            int divisions = 1;
            Map<TieKey, RawNote> openTies = new HashMap<>();

            for (int measureIndex = 0; measureIndex < partMeasures.size(); measureIndex++) {
                Element measure = partMeasures.get(measureIndex);
                int measureNumber = measureIndex + 1;
                double cursor = 0;
                double furthestBeat = 0;
                int nextEntryIndex = 0;
                Map<String, RawNote> previousNoteByVoice = new HashMap<>();
                Map<String, Integer> entryIndices = new LinkedHashMap<>();
                /** Nốt hoa mỹ chưa có nốt chính, theo bè: các nhóm (hợp âm hoa mỹ) và nhóm có gạch hay không. */
                Map<String, List<List<RawNote>>> pendingGraces = new LinkedHashMap<>();
                Map<String, List<Boolean>> pendingSlashes = new HashMap<>();
                /** Nốt (hoặc hợp âm) gần nhất của từng bè trong ô; rỗng sau dấu lặng. */
                Map<String, List<RawNote>> lastGroupByVoice = new HashMap<>();
                /** Phần đầu nốt chính đã nhường cho nốt hoa mỹ, theo bè: các nốt hợp âm theo sau bớt cùng chừng ấy. */
                Map<String, Double> graceShift = new HashMap<>();
                List<TempoMark> measureTempos = new ArrayList<>();
                implicitMeasures[measureNumber] |= "yes".equals(measure.getAttribute("implicit"));

                for (Element child : childElements(measure, null)) {
                    switch (child.getTagName()) {
                        case "attributes" -> {
                            String stavesText = childText(child, "staves");
                            if (stavesText != null) {
                                partStaves[partIndex] = Math.max(partStaves[partIndex], positiveInteger(stavesText));
                            }
                            String divisionsText = childText(child, "divisions");
                            if (divisionsText != null) {
                                divisions = positiveInteger(divisionsText);
                            }
                            Element time = firstChild(child, "time");
                            if (time != null) {
                                TimeSignature signature = parseTimeSignature(measureNumber, time);
                                if (signature != null) {
                                    signatures.putIfAbsent(measureNumber, signature);
                                }
                            }
                        }
                        case "direction" -> {
                            hasJumps |= hasJump(child);
                            double offset = cursor + signedDuration(childText(child, "offset"), divisions);
                            NodeList sounds = child.getElementsByTagName("sound");
                            for (int index = 0; index < sounds.getLength(); index++) {
                                Element sound = (Element) sounds.item(index);
                                addTempo(measureTempos, sound, offset);
                                if (positiveNumber(sound.getAttribute("tempo"))) {
                                    gradualMarks.computeIfAbsent(measureNumber, k -> new ArrayList<>())
                                            .add(new GradualMark(Math.max(0, offset), GradualMark.TEMPO));
                                }
                            }
                            NodeList words = child.getElementsByTagName("words");
                            for (int index = 0; index < words.getLength(); index++) {
                                String mode = gradualOf(words.item(index).getTextContent());
                                if (mode != null) {
                                    gradualMarks.computeIfAbsent(measureNumber, k -> new ArrayList<>())
                                            .add(new GradualMark(Math.max(0, offset), mode));
                                    break;
                                }
                            }
                            if (partIndex == 0) {
                                readJumps(child, repeatInfo[measureNumber]);
                            }
                        }
                        case "note" -> {
                            boolean chord = firstChild(child, "chord") != null;
                            Element graceElement = firstChild(child, "grace");
                            boolean grace = graceElement != null;
                            double duration = duration(child, divisions);
                            int staff = positiveIntegerOrDefault(childText(child, "staff"), 1);
                            partStaves[partIndex] = Math.max(partStaves[partIndex], staff);
                            int voice = positiveIntegerOrDefault(childText(child, "voice"), 1);
                            String voiceKey = staff + ":" + voice;
                            RawNote previous = previousNoteByVoice.get(voiceKey);
                            double start = chord && previous != null ? previous.writtenStartBeat : cursor;
                            int midi = midi(child);
                            String groupKey = chord && previous != null
                                    ? previous.groupKey
                                    : partIndex + ":" + measureNumber + ":" + voiceKey + ":" + beatKey(start);
                            String entryKey = voiceKey + ":" + beatKey(start);
                            Integer entryIndex = entryIndices.get(entryKey);
                            if (entryIndex == null) {
                                entryIndex = nextEntryIndex++;
                                entryIndices.put(entryKey, entryIndex);
                            }
                            if (!grace && duration > 0 && child.getElementsByTagName("caesura").getLength() > 0) {
                                caesuras.computeIfAbsent(measureNumber, k -> new java.util.TreeSet<>())
                                        .add(roundBeat(start + duration));
                            }
                            if (!grace && duration > 0 && child.getElementsByTagName("fermata").getLength() > 0) {
                                fermatas.computeIfAbsent(measureNumber, k -> new ArrayList<>())
                                        .add(new double[] {start, roundBeat(start + duration)});
                            }

                            // Nốt hoa mỹ đứng trước nốt / dấu lặng này trong cùng bè: lấy thời gian như Player
                            double shift = 0;
                            if (!grace && !chord) {
                                graceShift.remove(voiceKey);
                                List<List<RawNote>> graces = pendingGraces.remove(voiceKey);
                                if (graces != null) {
                                    shift = placeLeadingGraces(
                                            graces, pendingSlashes.remove(voiceKey), start, duration, midi >= 0);
                                    if (shift > 0) {
                                        graceShift.put(voiceKey, shift);
                                    }
                                }
                            } else if (!grace) {
                                shift = graceShift.getOrDefault(voiceKey, 0.0);
                            }

                            if (midi >= 0) {
                                boolean tieStart = hasTie(child, "start");
                                boolean tieStop = hasTie(child, "stop");
                                RawNote note = new RawNote(
                                        partIndex,
                                        measureNumber,
                                        staff,
                                        voice,
                                        midi,
                                        start,
                                        grace ? 0 : roundBeat(duration - shift),
                                        !grace,
                                        groupKey,
                                        entryIndex);
                                note.localStartBeat = roundBeat(start + shift);
                                note.tieStart = tieStart;
                                rawNotes.add(note);
                                previousNoteByVoice.put(voiceKey, note);

                                if (grace) {
                                    List<List<RawNote>> groups =
                                            pendingGraces.computeIfAbsent(voiceKey, k -> new ArrayList<>());
                                    List<Boolean> slashes = pendingSlashes.computeIfAbsent(voiceKey, k -> new ArrayList<>());
                                    if (chord && !groups.isEmpty()) {
                                        groups.getLast().add(note);
                                    } else {
                                        groups.add(new ArrayList<>(List.of(note)));
                                        slashes.add("yes".equals(graceElement.getAttribute("slash")));
                                    }
                                } else {
                                    if (chord) {
                                        lastGroupByVoice.computeIfAbsent(voiceKey, k -> new ArrayList<>()).add(note);
                                    } else {
                                        lastGroupByVoice.put(voiceKey, new ArrayList<>(List.of(note)));
                                    }
                                    TieKey tieKey = new TieKey(staff, voice, midi);
                                    RawNote tiedStart = openTies.get(tieKey);
                                    if (tieStop && tiedStart != null) {
                                        // nốt nối tiếp: gộp vào nốt đang ngân, không đánh lại
                                        tiedStart.durationBeat = roundBeat(tiedStart.durationBeat + duration);
                                        note.scorable = false;
                                        if (!tieStart) {
                                            openTies.remove(tieKey);
                                        }
                                    } else if (tieStart) {
                                        openTies.put(tieKey, note);
                                    }
                                    // dấu nối kết thúc mà không có nốt bắt đầu (nối từ bè khác): Player đánh lại nốt này,
                                    // nên vẫn chấm
                                }
                            } else {
                                previousNoteByVoice.remove(voiceKey);
                                if (!grace && !chord) {
                                    lastGroupByVoice.put(voiceKey, new ArrayList<>());
                                }
                            }

                            if (!chord && !grace) {
                                cursor = roundBeat(cursor + duration);
                                furthestBeat = Math.max(furthestBeat, cursor);
                            }
                        }
                        case "backup" -> {
                            cursor = roundBeat(cursor - duration(child, divisions));
                            if (cursor < -0.000001) {
                                throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
                            }
                        }
                        case "forward" -> {
                            cursor = roundBeat(cursor + duration(child, divisions));
                            furthestBeat = Math.max(furthestBeat, cursor);
                        }
                        case "barline" -> {
                            // Dấu nhắc lại giống nhau ở mọi part: chỉ đọc ở part đầu
                            if (partIndex == 0) {
                                readBarline(child, repeatInfo[measureNumber]);
                            }
                            hasJumps |= hasJump(child);
                        }
                        case "sound" -> {
                            hasJumps |= hasJump(child);
                            addTempo(measureTempos, child, cursor);
                            if (positiveNumber(child.getAttribute("tempo"))) {
                                gradualMarks.computeIfAbsent(measureNumber, k -> new ArrayList<>())
                                        .add(new GradualMark(Math.max(0, cursor), GradualMark.TEMPO));
                            }
                            if (partIndex == 0) {
                                readJumps(child, repeatInfo[measureNumber]);
                            }
                        }
                        default -> {
                            // Other MusicXML elements do not affect note timing.
                        }
                    }
                }

                // Nốt hoa mỹ còn lại cuối ô (sau nốt cuối của bè): nốt hoa mỹ SAU, lấy thời gian ở cuối nốt đứng trước
                for (Map.Entry<String, List<List<RawNote>>> entry : pendingGraces.entrySet()) {
                    placeTrailingGraces(entry.getValue(), lastGroupByVoice.getOrDefault(entry.getKey(), List.of()));
                }
                measureLengths[measureNumber] = Math.max(measureLengths[measureNumber], furthestBeat);
                // Như Player: tempo của một ô lấy ở part đầu tiên có ghi
                if (!measureTempos.isEmpty()) {
                    tempos.putIfAbsent(measureNumber, measureTempos);
                }
            }
        }

        // Độ dài từng ô trên bản nhạc: theo chỉ nhịp đang có hiệu lực (hoặc dài hơn nếu nốt tràn). Ô cố ý ngắn - ô lấy đà
        // đầu bài, ô implicit, ô bị dấu nhắc lại chia đôi - giữ độ dài ghi trên bản nhạc như Player; ô thiếu nốt ở chỗ
        // khác (thường do nhận dạng sai) vẫn tính đủ phách để không lệch nhịp phần sau.
        double[] sourceLengths = new double[measureCount + 1];
        TimeSignature activeSignature = null;
        for (int measureNumber = 1; measureNumber <= measureCount; measureNumber++) {
            TimeSignature signature = signatures.get(measureNumber);
            if (signature != null) {
                activeSignature = signature;
            }
            double signatureLength =
                    activeSignature == null ? 0 : activeSignature.beats() * 4.0 / activeSignature.beatType();
            boolean shortByDesign = measureNumber == 1
                    || implicitMeasures[measureNumber]
                    || repeatInfo[measureNumber].forward
                    || repeatInfo[measureNumber].backward;
            double written = measureLengths[measureNumber];
            double length = roundBeat(
                    shortByDesign && written > 0 ? written : Math.max(signatureLength, written));
            if (length <= 0) {
                throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
            }
            sourceLengths[measureNumber] = length;
        }

        // Thứ tự phát: mở dấu nhắc lại và volta
        spreadEndings(repeatInfo, measureCount);
        List<Integer> playOrder = playOrder(repeatInfo, measureCount);
        boolean unfolded = playOrder.size() != measureCount;
        int playedCount = playOrder.size();
        double[] playStarts = new double[playedCount + 1];
        List<Measure> measures = new ArrayList<>(playedCount);
        List<TimeSignature> timeSignatures = new ArrayList<>();
        List<TempoChange> playedTempos = new ArrayList<>();
        Integer firstTempo = null;
        for (int position = 1; position <= playedCount; position++) {
            int source = playOrder.get(position - 1);
            double length = sourceLengths[source];
            playStarts[position] = roundBeat(playStarts[position - 1] + length);
            measures.add(new Measure(position, playStarts[position - 1], length, source));
            TimeSignature signature = signatures.get(source);
            if (signature != null && (timeSignatures.isEmpty() || !sameMeter(timeSignatures.getLast(), signature))) {
                timeSignatures.add(new TimeSignature(position, signature.beats(), signature.beatType()));
            }
        }

        // Tempo từng ô theo thứ tự phát: tempo ghi trên bản nhạc, rồi đoạn chậm/nhanh dần, rồi fermata (như Player)
        List<double[]> ramps = gradualRamps(playOrder, playStarts, gradualMarks);
        List<StudioTimelineResponse.Pause> pauses = new ArrayList<>();
        Integer firstMark = tempos.getOrDefault(playOrder.getFirst(), List.of()).stream()
                .filter(mark -> mark.offset() == 0)
                .map(TempoMark::bpm)
                .reduce((first, second) -> second)
                .orElse(null);
        double bpm = firstMark == null ? fallbackTempoBpm : firstMark;
        firstTempo = firstMark;
        int emitted = (int) Math.round(bpm);
        for (int position = 1; position <= playedCount; position++) {
            int source = playOrder.get(position - 1);
            double length = sourceLengths[source];
            // Cùng một vị trí ghi nhiều lần thì lấy lần sau cùng
            TreeMap<Double, Double> written = new TreeMap<>();
            written.put(0.0, bpm);
            for (TempoMark mark : tempos.getOrDefault(source, List.of())) {
                written.put(Math.min(mark.offset(), length), (double) mark.bpm());
            }
            TreeMap<Double, Double> segments =
                    applyRamps(written, playStarts[position - 1], length, ramps);
            segments = applyFermatas(segments, fermatas.getOrDefault(source, List.of()), length);
            for (Map.Entry<Double, Double> segment : segments.entrySet()) {
                int value = (int) Math.max(1, Math.round(segment.getValue()));
                if (value != emitted) {
                    // ô đầu: tempo gốc vẫn là tempo ghi; fermata / chậm dần ngay đầu bài là một lần đổi tempo ở phách 0
                    playedTempos.add(new TempoChange(position, value, roundBeat(segment.getKey())));
                    emitted = value;
                }
            }
            for (double at : caesuras.getOrDefault(source, new java.util.TreeSet<>())) {
                pauses.add(new StudioTimelineResponse.Pause(position, Math.min(at, length), CAESURA_BEATS));
            }
            bpm = written.lastEntry().getValue();
        }

        markDuplicatesNotScorable(rawNotes, partStaves);

        rawNotes.sort(Comparator.comparingInt((RawNote note) -> note.measure)
                .thenComparingDouble(note -> note.localStartBeat)
                .thenComparingInt(note -> note.partIndex)
                .thenComparingInt(note -> note.staff)
                .thenComparingInt(note -> note.voice)
                .thenComparingInt(note -> note.entryIndex));
        Map<Integer, List<RawNote>> notesBySource = new HashMap<>();
        for (RawNote note : rawNotes) {
            notesBySource
                    .computeIfAbsent(note.measure, ignored -> new ArrayList<>())
                    .add(note);
        }

        Map<String, Integer> chordSizes = new HashMap<>();
        for (RawNote note : rawNotes) {
            chordSizes.merge(note.groupKey, 1, Integer::sum);
        }
        Map<String, String> chordIds = new HashMap<>();
        List<Note> notes = new ArrayList<>();
        Map<Double, List<String>> scorableNotesByBeat = new TreeMap<>();
        for (int position = 1; position <= playedCount; position++) {
            int source = playOrder.get(position - 1);
            for (RawNote note : notesBySource.getOrDefault(source, List.of())) {
                String noteId = "n%04d".formatted(notes.size() + 1);
                // Mỗi lượt phát là một hợp âm riêng
                String groupKey = note.groupKey + "@" + position;
                String chordId = chordSizes.get(note.groupKey) > 1
                        ? chordIds.computeIfAbsent(groupKey, ignored -> "c%04d".formatted(chordIds.size() + 1))
                        : null;
                double startBeat = roundBeat(playStarts[position - 1] + note.localStartBeat);
                notes.add(new Note(
                        noteId,
                        position,
                        note.staff,
                        handOf(partStaves[note.partIndex], note.staff),
                        note.midi,
                        startBeat,
                        note.durationBeat,
                        note.scorable,
                        chordId,
                        new OsmdPosition(source - 1, note.voice, note.entryIndex)));
                if (note.scorable) {
                    scorableNotesByBeat
                            .computeIfAbsent(startBeat, ignored -> new ArrayList<>())
                            .add(noteId);
                }
            }
        }

        List<Step> steps = new ArrayList<>(scorableNotesByBeat.size());
        int stepIndex = 0;
        for (Map.Entry<Double, List<String>> entry : scorableNotesByBeat.entrySet()) {
            steps.add(new Step(stepIndex++, entry.getKey(), List.copyOf(entry.getValue())));
        }

        int tempoBpm = firstTempo == null ? fallbackTempoBpm : firstTempo;
        List<TempoChange> tempoChanges = List.copyOf(playedTempos);
        List<String> warnings = new ArrayList<>();
        if (unfolded) {
            warnings.add(WARNING_REPEATS_UNFOLDED);
        }
        if (hasJumps && !jumpsExpanded(repeatInfo, measureCount)) {
            warnings.add(WARNING_JUMPS_NOT_EXPANDED);
        }

        return new StudioTimelineResponse(
                scoreId,
                contentHash,
                title,
                playedCount,
                tempoBpm,
                timeSignatures,
                tempoChanges,
                measures,
                notes,
                steps,
                List.copyOf(warnings),
                pauses);
    }

    /** Mã cảnh báo (web dịch): dấu nhắc lại đã được mở, số ô là theo thứ tự phát. */
    public static final String WARNING_REPEATS_UNFOLDED = "REPEATS_UNFOLDED";
    /** Mã cảnh báo: có D.C., D.S., Coda hoặc Fine nhưng không mở được (D.S. không có dấu segno, To Coda không có Coda). */
    public static final String WARNING_JUMPS_NOT_EXPANDED = "JUMPS_NOT_EXPANDED";
    /** Giới hạn số ô sau khi mở nhắc lại, chống file lỗi lặp vô hạn. */
    private static final int MAX_PLAYED_MEASURES_FACTOR = 8;

    /** Tay của một nốt: chỉ part 2 khuông mới có tay (khuông 1 phải, khuông 2 trái). */
    static String handOf(int staves, int staff) {
        if (staves != 2) {
            return null;
        }
        return staff == 1 ? "RIGHT" : "LEFT";
    }

    /**
     * Thứ tự phát các ô (số ô trên bản nhạc, từ 1), cùng quy tắc với Player ({@code playOrder.ts}): lặp về dấu forward gần
     * nhất (hoặc đầu bài) {@code times} lần; ô thuộc volta chỉ phát ở lượt có số đó; D.C./D.S. quay về đầu bài / dấu segno
     * và không lặp lại nữa, chỉ lấy nhà cuối của mỗi cụm volta; Fine dừng, To Coda nhảy tới Coda sau khi đã quay lại.
     */
    static List<Integer> playOrder(RepeatInfo[] info, int measureCount) {
        List<Integer> order = new ArrayList<>();
        int segnoAt = -1;
        int codaAt = -1;
        for (int measure = 1; measure <= measureCount; measure++) {
            if (segnoAt < 0 && info[measure].segno) {
                segnoAt = measure;
            }
            if (codaAt < 0 && measure > 1 && info[measure].coda) {
                codaAt = measure;
            }
        }
        int measure = 1;
        int pass = 1;
        int repeatStart = 1;
        boolean jumped = false;
        boolean jumpsDone = false;
        for (int guard = 0; measure <= measureCount && guard < measureCount * 12; guard++) {
            RepeatInfo current = info[measure];
            if (current.endings != null
                    && (jumped ? !current.endings.contains(current.groupLast) : !current.endings.contains(pass))) {
                measure++;
                continue;
            }
            if (current.forward && !jumped) {
                repeatStart = measure;
            }
            order.add(measure);
            if (jumped && current.fine) {
                break;
            }
            if (jumped && current.toCoda && codaAt >= 0) {
                measure = codaAt;
                jumped = false;
                pass = 1;
                repeatStart = measure;
                jumpsDone = true; // sau khi nhảy tới Coda không còn quay lại nữa
                continue;
            }
            if (!jumped && current.backward) {
                if (pass < current.times) {
                    pass++;
                    measure = repeatStart;
                    continue;
                }
                pass = 1;
                repeatStart = measure + 1;
            }
            if (!jumped && !jumpsDone && (current.daCapo || current.dalSegno)) {
                int target = current.dalSegno ? segnoAt : 1;
                if (target >= 1) {
                    jumped = true;
                    pass = 1;
                    measure = target;
                    continue;
                }
            }
            measure++;
        }
        if (order.isEmpty()) {
            for (int m = 1; m <= measureCount; m++) {
                order.add(m);
            }
        }
        return order;
    }

    /** Mọi bước nhảy đều có đích: D.S. có dấu segno, To Coda có Coda. */
    private static boolean jumpsExpanded(RepeatInfo[] info, int measureCount) {
        boolean segno = false;
        boolean coda = false;
        boolean dalSegno = false;
        boolean toCoda = false;
        for (int measure = 1; measure <= measureCount; measure++) {
            segno |= info[measure].segno;
            coda |= measure > 1 && info[measure].coda;
            dalSegno |= info[measure].dalSegno;
            toCoda |= info[measure].toCoda;
        }
        return (!dalSegno || segno) && (!toCoda || coda);
    }

    /** Dấu segno, coda, D.C., D.S., Fine, To Coda ghi trong {@code <sound>} (như Player đọc). */
    private static void readJumps(Element element, RepeatInfo info) {
        List<Element> sounds = new ArrayList<>();
        if ("sound".equals(element.getTagName())) {
            sounds.add(element);
        }
        NodeList nested = element.getElementsByTagName("sound");
        for (int index = 0; index < nested.getLength(); index++) {
            sounds.add((Element) nested.item(index));
        }
        for (Element sound : sounds) {
            info.segno |= sound.hasAttribute("segno");
            info.coda |= sound.hasAttribute("coda");
            info.daCapo |= "yes".equals(sound.getAttribute("dacapo"));
            info.dalSegno |= sound.hasAttribute("dalsegno");
            info.fine |= sound.hasAttribute("fine");
            info.toCoda |= sound.hasAttribute("tocoda");
        }
    }

    private static void readBarline(Element barline, RepeatInfo info) {
        for (Element repeat : childElements(barline, "repeat")) {
            String direction = repeat.getAttribute("direction");
            if ("forward".equals(direction)) {
                info.forward = true;
            } else if ("backward".equals(direction)) {
                info.backward = true;
                String times = repeat.getAttribute("times");
                if (!times.isBlank()) {
                    try {
                        info.times = Math.max(2, Math.min(8, Integer.parseInt(times.trim())));
                    } catch (NumberFormatException ignored) {
                        // giữ mặc định 2 lượt
                    }
                }
            }
        }
        for (Element ending : childElements(barline, "ending")) {
            String numbers = ending.getAttribute("number");
            String type = ending.getAttribute("type");
            if ("stop".equals(type) || "discontinue".equals(type)) {
                info.endingStop = true;
            }
            if ("start".equals(type) && !numbers.isBlank()) {
                List<Integer> passes = new ArrayList<>();
                for (String number : numbers.split("[,\\s]+")) {
                    try {
                        passes.add(Integer.parseInt(number.trim()));
                    } catch (NumberFormatException ignored) {
                        // bỏ số volta không đọc được
                    }
                }
                if (!passes.isEmpty()) {
                    info.endingStart = passes;
                }
            }
        }
    }

    private static boolean hasJump(Element element) {
        for (String attribute : List.of("dacapo", "dalsegno", "tocoda", "fine")) {
            if (element.hasAttribute(attribute)) {
                return true;
            }
        }
        NodeList sounds = element.getElementsByTagName("sound");
        for (int index = 0; index < sounds.getLength(); index++) {
            Element sound = (Element) sounds.item(index);
            for (String attribute : List.of("dacapo", "dalsegno", "tocoda", "fine")) {
                if (sound.hasAttribute(attribute)) {
                    return true;
                }
            }
        }
        return element.getElementsByTagName("segno").getLength() > 0
                || element.getElementsByTagName("coda").getLength() > 0;
    }

    private static boolean sameMeter(TimeSignature left, TimeSignature right) {
        return left.beats() == right.beats() && left.beatType() == right.beatType();
    }

    /** Dấu nhắc lại / volta của một ô (đọc ở part đầu). */
    static final class RepeatInfo {
        boolean forward;
        boolean backward;
        int times = 2;
        /** Ô nằm trong volta: các lượt được phát; null = mọi lượt. */
        List<Integer> endings;
        /** Volta bắt đầu ở ô này (các số lượt) / kết thúc ở ô này. */
        List<Integer> endingStart;

        boolean endingStop;
        /** Số nhà cuối của cụm volta (các ô volta liền nhau) chứa ô này; 0 nếu không thuộc volta. */
        int groupLast;
        boolean segno;
        boolean coda;
        boolean daCapo;
        boolean dalSegno;
        boolean fine;
        boolean toCoda;
    }

    /** Gán số lượt của volta cho mọi ô từ ô bắt đầu tới ô kết thúc của nó. */
    static void spreadEndings(RepeatInfo[] info, int measureCount) {
        List<Integer> active = null;
        for (int measure = 1; measure <= measureCount; measure++) {
            if (info[measure].endingStart != null) {
                active = info[measure].endingStart;
            }
            info[measure].endings = active;
            if (info[measure].endingStop) {
                active = null;
            }
        }
        // Cụm nhà = các ô volta liền nhau; khi quay lại bằng D.C./D.S. chỉ phát nhà cuối của cụm
        int start = 1;
        while (start <= measureCount) {
            if (info[start].endings == null) {
                start++;
                continue;
            }
            int end = start;
            int last = 0;
            while (end <= measureCount && info[end].endings != null) {
                for (int number : info[end].endings) {
                    last = Math.max(last, number);
                }
                end++;
            }
            for (int measure = start; measure < end; measure++) {
                info[measure].groupLast = last;
            }
            start = end;
        }
    }

    private static List<Element> childElements(Element parent, String name) {
        List<Element> result = new ArrayList<>();
        NodeList children = parent.getChildNodes();
        for (int index = 0; index < children.getLength(); index++) {
            Node node = children.item(index);
            if (node instanceof Element element && (name == null || name.equals(element.getTagName()))) {
                result.add(element);
            }
        }
        return result;
    }

    private static Element firstChild(Element parent, String name) {
        for (Element child : childElements(parent, name)) {
            return child;
        }
        return null;
    }

    private static String childText(Element parent, String name) {
        Element child = firstChild(parent, name);
        if (child == null || child.getTextContent().isBlank()) {
            return null;
        }
        return child.getTextContent().trim();
    }

    private static double duration(Element element, int divisions) {
        String text = childText(element, "duration");
        if (text == null) {
            return 0;
        }
        try {
            double value = Double.parseDouble(text);
            if (!Double.isFinite(value) || value < 0) {
                throw new NumberFormatException();
            }
            return roundBeat(value / divisions);
        } catch (NumberFormatException exception) {
            throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
        }
    }

    private static int midi(Element note) {
        Element pitch = firstChild(note, "pitch");
        if (pitch == null) {
            return -1;
        }
        String step = childText(pitch, "step");
        String octaveText = childText(pitch, "octave");
        Integer semitones = STEP_SEMITONES.get(step);
        if (semitones == null || octaveText == null) {
            throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
        }
        try {
            int octave = Integer.parseInt(octaveText);
            String alterText = childText(pitch, "alter");
            double alter = alterText == null ? 0 : Double.parseDouble(alterText);
            return (octave + 1) * 12 + semitones + (int) Math.round(alter);
        } catch (NumberFormatException exception) {
            throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
        }
    }

    private static boolean hasTie(Element note, String tieType) {
        for (Element tie : childElements(note, "tie")) {
            if (tieType.equals(tie.getAttribute("type"))) {
                return true;
            }
        }
        for (Element notations : childElements(note, "notations")) {
            for (Element tied : childElements(notations, "tied")) {
                if (tieType.equals(tied.getAttribute("type"))) {
                    return true;
                }
            }
        }
        return false;
    }

    private static TimeSignature parseTimeSignature(int measure, Element time) {
        String beatsText = childText(time, "beats");
        String beatTypeText = childText(time, "beat-type");
        if (beatsText == null || beatTypeText == null || beatsText.contains("/")) {
            return null;
        }
        int beats;
        try {
            beats = 0;
            for (String part : beatsText.split("\\+")) {
                beats += Integer.parseInt(part.trim());
            }
            int beatType = Integer.parseInt(beatTypeText);
            if (beats <= 0 || beatType <= 0) {
                throw new NumberFormatException();
            }
            return new TimeSignature(measure, beats, beatType);
        } catch (NumberFormatException exception) {
            throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
        }
    }

    private static void addTempo(List<TempoMark> marks, Element sound, double offset) {
        String value = sound.getAttribute("tempo");
        if (value.isBlank()) {
            return;
        }
        try {
            double bpm = Double.parseDouble(value.trim());
            if (Double.isFinite(bpm) && bpm > 0) {
                marks.add(new TempoMark(Math.max(0, roundBeat(offset)), (int) Math.round(bpm)));
            }
        } catch (NumberFormatException exception) {
            throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
        }
    }

    /** {@code <offset>} của chỉ dẫn (đơn vị divisions, có thể âm) đổi ra nốt đen; thiếu hoặc không đọc được là 0. */
    private static double signedDuration(String text, int divisions) {
        if (text == null) {
            return 0;
        }
        try {
            double value = Double.parseDouble(text);
            return Double.isFinite(value) ? value / divisions : 0;
        } catch (NumberFormatException exception) {
            return 0;
        }
    }

    private static int positiveInteger(String value) {
        try {
            int parsed = Integer.parseInt(value);
            if (parsed > 0) {
                return parsed;
            }
        } catch (NumberFormatException ignored) {
            // Report invalid numeric MusicXML through the same public error code.
        }
        throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
    }

    private static int positiveIntegerOrDefault(String value, int fallback) {
        return value == null ? fallback : positiveInteger(value);
    }

    private static double roundBeat(double beat) {
        return Math.round(beat * 1_000_000d) / 1_000_000d;
    }

    private static String beatKey(double beat) {
        return Double.toString(roundBeat(beat));
    }

    private record TempoMark(double offset, int bpm) {}

    private record TieKey(int staff, int voice, int midi) {}

    // ====================================================================== nốt hoa mỹ (như Player)

    /** Nốt hoa mỹ có gạch lấy 1/8 phách đen; nốt hoa mỹ trước dấu lặng / nốt hoa mỹ sau cũng vậy. */
    private static final double GRACE_QUARTERS = 0.125;

    /**
     * Đặt các nhóm nốt hoa mỹ đứng trước một nốt (hoặc dấu lặng) bắt đầu ở {@code start}, dài {@code duration}: có gạch 1/8
     * phách, không gạch chia đều nửa nốt chính, tổng không quá nửa nốt chính. Trả phần đầu nốt chính bị nhường (0 nếu đứng
     * trước dấu lặng: nốt hoa mỹ chen vào đầu dấu lặng).
     */
    private static double placeLeadingGraces(
            List<List<RawNote>> groups, List<Boolean> slashes, double start, double duration, boolean sounding) {
        boolean playable = sounding && duration > 0;
        long plain = slashes.stream().filter(slash -> !slash).count();
        double[] lengths = new double[groups.size()];
        double total = 0;
        for (int index = 0; index < groups.size(); index++) {
            lengths[index] = slashes.get(index) || !playable ? GRACE_QUARTERS : duration / 2 / plain;
            total += lengths[index];
        }
        if (duration > 0 && total > duration / 2) {
            for (int index = 0; index < lengths.length; index++) {
                lengths[index] = lengths[index] * duration / 2 / total;
            }
            total = duration / 2;
        }
        placeGraces(groups, lengths, start);
        return playable ? roundBeat(total) : 0;
    }

    /**
     * Nốt hoa mỹ sau (ghi sau nốt cuối của bè, trước vạch nhịp): mỗi nhóm 1/8 phách, kết thúc đúng chỗ ghi, lấy thời gian ở cuối
     * nốt đứng trước (không quá nửa nốt đó). Nốt đứng trước còn nối sang ô sau thì giữ nguyên độ dài (như Player).
     */
    private static void placeTrailingGraces(List<List<RawNote>> groups, List<RawNote> before) {
        double written = groups.getFirst().getFirst().writtenStartBeat;
        double from = before.stream().mapToDouble(note -> note.localStartBeat).min().orElse(0);
        double[] lengths = new double[groups.size()];
        double total = GRACE_QUARTERS * groups.size();
        double room = written - Math.max(0, from);
        double scale = room > 1e-6 && total > room / 2 ? room / 2 / total : 1;
        java.util.Arrays.fill(lengths, GRACE_QUARTERS * scale);
        double graceStart = Math.max(0, roundBeat(written - total * scale));
        for (RawNote note : before) {
            if (!note.tieStart && note.localStartBeat + note.durationBeat > graceStart + 1e-6) {
                note.durationBeat = roundBeat(Math.max(0, graceStart - note.localStartBeat));
            }
        }
        placeGraces(groups, lengths, graceStart);
    }

    private static void placeGraces(List<List<RawNote>> groups, double[] lengths, double start) {
        double offset = start;
        for (int index = 0; index < groups.size(); index++) {
            for (RawNote grace : groups.get(index)) {
                grace.localStartBeat = roundBeat(offset);
                grace.durationBeat = roundBeat(lengths[index]);
            }
            offset += lengths[index];
        }
    }

    // ====================================================================== nốt trùng

    /**
     * Hai bè đồng âm (hoặc hai part) có cùng một nốt cùng lúc: một phím không bấm hai lần cùng lúc được, nên chỉ chấm một nốt
     * (nốt ngân dài nhất), các nốt kia vẫn hiện nhưng không chấm. Tính theo tay: tay trái và tay phải là hai lượt bấm riêng.
     */
    private static void markDuplicatesNotScorable(List<RawNote> rawNotes, int[] partStaves) {
        Map<String, RawNote> kept = new HashMap<>();
        for (RawNote note : rawNotes) {
            if (!note.scorable) {
                continue;
            }
            String key = note.measure + ":" + beatKey(note.localStartBeat) + ":" + note.midi + ":"
                    + handOf(partStaves[note.partIndex], note.staff);
            RawNote existing = kept.get(key);
            if (existing == null) {
                kept.put(key, note);
            } else if (note.durationBeat > existing.durationBeat) {
                existing.scorable = false;
                kept.put(key, note);
            } else {
                note.scorable = false;
            }
        }
    }

    // ====================================================================== tempo đổi dần, fermata (như Player)

    /** Chậm dần / nhanh dần: tới cuối đoạn tempo còn bấy nhiêu lần tempo lúc bắt đầu. */
    private static final double SLOWER_FACTOR = 0.75;
    private static final double FASTER_FACTOR = 1.25;
    /** Chỉ dẫn chậm / nhanh dần không có "a tempo" phía sau kéo dài tối đa bấy nhiêu ô. */
    private static final int GRADUAL_MAX_MEASURES = 4;
    /** Bước (nốt đen) chia đoạn tempo thay đổi dần thành các đoạn tempo hằng. */
    private static final double GRADUAL_STEP = 0.25;
    /** Dấu ngắt nghỉ (//): lặng thêm chừng này phách sau nốt mang dấu, như Player. */
    private static final double CAESURA_BEATS = 1;

    private static final java.util.regex.Pattern GRADUAL_PREFIX = java.util.regex.Pattern.compile(
            "^((poco\\s+a\\s+poco|un\\s+poco|poco|molto|sempre|pi\u00f9|piu|assai)\\s+)+");
    private static final java.util.regex.Pattern RESET = java.util.regex.Pattern.compile("^(a\\s*tempo|tempo\\s*(i|1|primo)\\b)");
    private static final java.util.regex.Pattern SLOWER =
            java.util.regex.Pattern.compile("^(rit\\b|rit\\.|ritard|riten|rall|allarg|calando|morendo|slentando)");
    private static final java.util.regex.Pattern FASTER = java.util.regex.Pattern.compile("^(accel|string)");

    /** Như {@code gradualOf} của Player: "slower", "faster", "reset" hoặc null. */
    static String gradualOf(String text) {
        if (text == null) {
            return null;
        }
        String t = GRADUAL_PREFIX.matcher(text.trim().toLowerCase(java.util.Locale.ROOT)).replaceFirst("");
        if (RESET.matcher(t).find()) {
            return GradualMark.RESET;
        }
        if (SLOWER.matcher(t).find()) {
            return GradualMark.SLOWER;
        }
        if (FASTER.matcher(t).find()) {
            return GradualMark.FASTER;
        }
        return null;
    }

    /** Các đoạn chậm/nhanh dần {@code [từ phách, tới phách, hệ số]} của cả lượt phát (như {@code gradualRamps}). */
    private static List<double[]> gradualRamps(
            List<Integer> playOrder, double[] playStarts, Map<Integer, List<GradualMark>> marksBySource) {
        List<double[]> marks = new ArrayList<>(); // {phách, loại: 0 tempo/reset, 1 chậm, 2 nhanh}
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (int position = 1; position <= playOrder.size(); position++) {
            for (GradualMark mark : marksBySource.getOrDefault(playOrder.get(position - 1), List.of())) {
                double at = roundBeat(playStarts[position - 1] + mark.offset());
                String key = mark.mode() + "@" + at;
                if (seen.add(key)) {
                    double kind = GradualMark.SLOWER.equals(mark.mode()) ? 1 : GradualMark.FASTER.equals(mark.mode()) ? 2 : 0;
                    marks.add(new double[] {at, kind});
                }
            }
        }
        marks.sort(Comparator.comparingDouble(mark -> mark[0]));
        int played = playOrder.size();
        double total = playStarts[played];
        List<double[]> ramps = new ArrayList<>();
        for (int index = 0; index < marks.size(); index++) {
            double[] mark = marks.get(index);
            if (mark[1] == 0) {
                continue;
            }
            int measure = 0;
            while (measure + 1 < played && playStarts[measure + 1] <= mark[0] + 1e-6) {
                measure++;
            }
            double cap = measure + GRADUAL_MAX_MEASURES < played ? playStarts[measure + GRADUAL_MAX_MEASURES] : total;
            double next = total;
            for (int later = index + 1; later < marks.size(); later++) {
                if (marks.get(later)[0] > mark[0] + 1e-6) {
                    next = marks.get(later)[0];
                    break;
                }
            }
            double to = Math.min(cap, next);
            if (to - mark[0] > 1e-6) {
                ramps.add(new double[] {mark[0], to, mark[1] == 1 ? SLOWER_FACTOR : FASTER_FACTOR});
            }
        }
        return ramps;
    }

    private static double bpmAt(TreeMap<Double, Double> segments, double q) {
        Map.Entry<Double, Double> entry = segments.floorEntry(q + 1e-6);
        return entry == null ? segments.firstEntry().getValue() : entry.getValue();
    }

    /** Phủ các đoạn chậm/nhanh dần lên tempo ghi của một ô (như {@code applyRamps}): mỗi bước 1/4 phách một tempo hằng. */
    private static TreeMap<Double, Double> applyRamps(
            TreeMap<Double, Double> written, double startBeat, double length, List<double[]> ramps) {
        List<double[]> covering = ramps.stream()
                .filter(r -> r[1] > startBeat + 1e-6 && r[0] < startBeat + length - 1e-6)
                .toList();
        if (covering.isEmpty()) {
            return written;
        }
        java.util.TreeSet<Double> points = new java.util.TreeSet<>(written.keySet());
        for (double[] r : covering) {
            double a = Math.max(0, r[0] - startBeat);
            double b = Math.min(length, r[1] - startBeat);
            for (double q = a; q < b - 1e-6; q += GRADUAL_STEP) {
                points.add(roundBeat(q));
            }
            if (b < length - 1e-6) {
                points.add(roundBeat(b));
            }
        }
        List<Double> sorted = points.stream().filter(q -> q < length - 1e-6 || q == 0).toList();
        TreeMap<Double, Double> out = new TreeMap<>();
        for (int index = 0; index < sorted.size(); index++) {
            double q = sorted.get(index);
            double next = index + 1 < sorted.size() ? sorted.get(index + 1) : length;
            double mid = startBeat + (q + Math.max(q, next)) / 2;
            double multiplier = 1;
            for (double[] r : covering) {
                if (mid >= r[0] - 1e-6 && mid < r[1] - 1e-6) {
                    multiplier = 1 + (r[2] - 1) * ((mid - r[0]) / (r[1] - r[0]));
                    break;
                }
            }
            out.put(q, bpmAt(written, q) * multiplier);
        }
        return out;
    }

    /**
     * Fermata: Player ngân nốt có fermata dài gấp đôi rồi mới đi tiếp, tức là nửa tempo trong suốt nốt đó. Nhiều fermata cùng
     * kết thúc một chỗ thì lấy nốt dài nhất.
     */
    private static TreeMap<Double, Double> applyFermatas(
            TreeMap<Double, Double> segments, List<double[]> spans, double length) {
        if (spans.isEmpty()) {
            return segments;
        }
        Map<Double, Double> longest = new TreeMap<>(); // cuối -> đầu sớm nhất
        for (double[] span : spans) {
            longest.merge(span[1], span[0], Math::min);
        }
        java.util.TreeSet<Double> points = new java.util.TreeSet<>(segments.keySet());
        for (Map.Entry<Double, Double> span : longest.entrySet()) {
            points.add(span.getValue());
            points.add(span.getKey());
        }
        TreeMap<Double, Double> out = new TreeMap<>();
        for (double q : points) {
            if (q > 0 && q >= length - 1e-6) {
                continue; // hết ô: ô sau tự bắt đầu lại từ tempo ghi
            }
            boolean held = false;
            for (Map.Entry<Double, Double> span : longest.entrySet()) {
                if (q >= span.getValue() - 1e-6 && q < span.getKey() - 1e-6) {
                    held = true;
                    break;
                }
            }
            out.put(q, bpmAt(segments, q) * (held ? 0.5 : 1));
        }
        return out;
    }

    private static boolean positiveNumber(String text) {
        try {
            double value = Double.parseDouble(text.trim());
            return Double.isFinite(value) && value > 0;
        } catch (NumberFormatException exception) {
            return false;
        }
    }

    /** Chỉ dẫn tempo ở {@code offset} nốt đen kể từ đầu ô: dấu tempo, chậm dần, nhanh dần hay về tempo cũ. */
    private record GradualMark(double offset, String mode) {
        static final String TEMPO = "tempo";
        static final String RESET = "reset";
        static final String SLOWER = "slower";
        static final String FASTER = "faster";
    }

    private static final class RawNote {
        private final int partIndex;
        private final int measure;
        private final int staff;
        private final int voice;
        private final int midi;
        /** Vị trí ghi trên bản nhạc (nốt đen từ đầu ô); {@link #localStartBeat} là lúc đánh (sau nốt hoa mỹ). */
        private final double writtenStartBeat;
        private double localStartBeat;
        private double durationBeat;
        private boolean tieStart;
        private boolean scorable;
        private final String groupKey;
        private final int entryIndex;

        private RawNote(
                int partIndex,
                int measure,
                int staff,
                int voice,
                int midi,
                double localStartBeat,
                double durationBeat,
                boolean scorable,
                String groupKey,
                int entryIndex) {
            this.partIndex = partIndex;
            this.measure = measure;
            this.staff = staff;
            this.voice = voice;
            this.midi = midi;
            this.writtenStartBeat = localStartBeat;
            this.localStartBeat = localStartBeat;
            this.durationBeat = durationBeat;
            this.scorable = scorable;
            this.groupKey = groupKey;
            this.entryIndex = entryIndex;
        }
    }
}
