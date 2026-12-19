package com.ptit.music_be.dto.response;

import java.util.List;

public record StudioTimelineResponse(
        String scoreId,
        String contentHash,
        String title,
        int measureCount,
        int tempoBpm,
        List<TimeSignature> timeSignatures,
        List<TempoChange> tempoChanges,
        List<Measure> measures,
        List<Note> notes,
        List<Step> steps,
        List<String> warnings,
        List<Pause> pauses) {

    public StudioTimelineResponse {
        pauses = pauses == null ? List.of() : List.copyOf(pauses); // timeline cũ trong cache không có
    }

    public StudioTimelineResponse(
            String scoreId,
            String contentHash,
            String title,
            int measureCount,
            int tempoBpm,
            List<TimeSignature> timeSignatures,
            List<TempoChange> tempoChanges,
            List<Measure> measures,
            List<Note> notes,
            List<Step> steps,
            List<String> warnings) {
        this(scoreId, contentHash, title, measureCount, tempoBpm, timeSignatures, tempoChanges, measures, notes, steps,
                warnings, List.of());
    }

    /**
     * Quãng lặng chèn thêm ở ô {@code measure} (thứ tự phát), tại {@code offset} nốt đen kể từ đầu ô: dài {@code beats}
     * phách theo tempo lúc đó, không chiếm phách nào của ô (dấu ngắt nghỉ //, như Player). Nốt kết thúc đúng chỗ đó không bị
     * kéo dài, nốt bắt đầu từ đó trở đi chờ thêm.
     */
    public record Pause(int measure, double offset, double beats) {}

    public record TimeSignature(int measure, int beats, int beatType) {}

    /** Đổi tempo ở ô {@code measure} (thứ tự phát), tại {@code offset} nốt đen kể từ đầu ô. */
    public record TempoChange(int measure, int bpm, double offset) {
        public TempoChange(int measure, int bpm) {
            this(measure, bpm, 0);
        }
    }

    /**
     * Một lượt phát của ô nhịp: {@code index} là thứ tự phát (từ 1, sau khi mở dấu nhắc lại), {@code source} là số ô trên
     * bản nhạc (ST-08). {@code source} null ở timeline cũ trong cache.
     */
    public record Measure(int index, double startBeat, double beats, Integer source) {}

    public record Note(
            String id,
            int measure,
            int staff,
            String hand,
            int midi,
            double startBeat,
            double durationBeat,
            boolean scorable,
            String chordGroupId,
            OsmdPosition osmd) {}

    public record OsmdPosition(int measureIndex, int voice, int entryIndex) {}

    public record Step(int stepIndex, double startBeat, List<String> noteIds) {}
}
