package com.ptit.music_be.service.impl;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import com.ptit.music_be.dto.enums.PracticeSessionStatus;
import com.ptit.music_be.dto.enums.StudioHandMode;
import com.ptit.music_be.dto.enums.StudioInputSource;
import com.ptit.music_be.dto.enums.StudioNoteEventResult;
import com.ptit.music_be.dto.request.StudioEventBatchRequest;
import com.ptit.music_be.dto.request.StudioNoteEventRequest;
import com.ptit.music_be.dto.response.StudioEventBatchResponse;
import com.ptit.music_be.dto.response.StudioTimelineResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.PracticeSession;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.exception.code.LibraryErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.practice.PracticeSessionRepository;
import com.ptit.music_be.service.StudioEventService;
import com.ptit.music_be.service.StudioTimelineService;
import com.ptit.music_be.utils.SecurityUtils;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

@Service
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
public class StudioEventServiceImpl implements StudioEventService {

    static final int MAX_EVENTS_PER_BATCH = 200;
    static final int PERFECT_WINDOW_MS = 60;
    static final int DEFAULT_TOLERANCE_WINDOW_MS = 150;
    static final int MAX_LATE_WINDOW_MS = 500;

    static final String INSERT_EVENT_SQL = """
			INSERT INTO practice_note_event
				(session_id, seq, note_id, measure, hand, expected_midi, played_midi, expected_ms, played_ms, delta_ms, result)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			""";

    JdbcTemplate jdbcTemplate;
    MemberRepository memberRepository;
    PracticeSessionRepository practiceSessionRepository;
    StudioTimelineService studioTimelineService;

    @Override
    @Transactional
    public StudioEventBatchResponse ingestEvents(String sessionId, StudioEventBatchRequest request) {
        if (request == null || request.events() == null) {
            throw new AppException(LibraryErrorCode.STUDIO_EVENT_INVALID);
        }
        List<StudioNoteEventRequest> events = request.events();
        if (events.size() > MAX_EVENTS_PER_BATCH) {
            throw new AppException(LibraryErrorCode.STUDIO_EVENT_BATCH_TOO_LARGE);
        }

        Member member = memberRepository
                .findByEmailForUpdate(SecurityUtils.getCurrentEmail())
                .orElseThrow(() -> new AppException(AccountErrorCode.USER_NOT_EXISTED));
        PracticeSession session = practiceSessionRepository
                .findByIdAndMemberForUpdate(sessionId, member)
                .orElseThrow(() -> new AppException(LibraryErrorCode.STUDIO_SESSION_NOT_EXISTED));
        if (session.getStatus() != PracticeSessionStatus.IN_PROGRESS) {
            throw new AppException(LibraryErrorCode.STUDIO_SESSION_NOT_ACTIVE);
        }

        validateEvents(events);
        boolean microphone = session.getInputSource() == StudioInputSource.MIC;
        if (!microphone) {
            validateNoteIds(session, events);
        }

        LinkedHashMap<Integer, StudioNoteEventRequest> uniqueEvents = new LinkedHashMap<>();
        for (StudioNoteEventRequest event : events) {
            uniqueEvents.putIfAbsent(event.seq(), event);
        }

        Set<Integer> existingSequences = findExistingSequences(session.getId(), uniqueEvents.keySet());
        List<StudioNoteEventRequest> newEvents = uniqueEvents.entrySet().stream()
                .filter(entry -> !existingSequences.contains(entry.getKey()))
                .map(java.util.Map.Entry::getValue)
                .toList();

        if (microphone && !newEvents.isEmpty()) {
            StudioTimelineResponse timeline = studioTimelineService.getTimeline(session.getScore().getId());
            Set<String> usedOccurrences = findUsedOccurrences(session.getId());
            newEvents = rescoreMicEvents(newEvents, session, timeline, usedOccurrences);
        }

        if (!newEvents.isEmpty()) {
            jdbcTemplate.batchUpdate(
                    INSERT_EVENT_SQL,
                    newEvents.stream()
                            .map(event -> toSqlArguments(session.getId(), event))
                            .toList());
        }

        Integer lastSeq = jdbcTemplate.queryForObject(
                "SELECT MAX(seq) FROM practice_note_event WHERE session_id = ?", Integer.class, session.getId());
        return new StudioEventBatchResponse(newEvents.size(), events.size() - newEvents.size(), lastSeq);
    }

    private List<StudioNoteEventRequest> rescoreMicEvents(
            List<StudioNoteEventRequest> events,
            PracticeSession session,
            StudioTimelineResponse timeline,
            Set<String> usedOccurrences) {
        MicSchedule schedule = scheduledNotes(session, timeline);
        List<ScheduledNote> expectedNotes = schedule.notes();
        List<StudioNoteEventRequest> scored = new ArrayList<>(events.size());
        for (StudioNoteEventRequest event : events) {
            if (event.playedMidi() == null) {
                if (event.result() != StudioNoteEventResult.MISSED) {
                    throw new AppException(LibraryErrorCode.STUDIO_EVENT_INVALID);
                }
                ScheduledNote missed = expectedOccurrence(
                                expectedNotes,
                                event.noteId(),
                                event.expectedMs(),
                                session.getLoopStartMeasure() != null,
                                schedule.loopDurationMs())
                        .stream()
                        .filter(note -> event.expectedMidi() == null || note.midi() == event.expectedMidi())
                        .findFirst()
                        .orElseThrow(() -> new AppException(LibraryErrorCode.STUDIO_EVENT_INVALID));
                String key = occurrenceKey(missed);
                if (!usedOccurrences.add(key)) {
                    throw new AppException(LibraryErrorCode.STUDIO_EVENT_INVALID);
                }
                scored.add(new StudioNoteEventRequest(
                        event.seq(),
                        missed.noteId(),
                        missed.measure(),
                        missed.hand(),
                        missed.midi(),
                        null,
                        missed.expectedMs(),
                        null,
                        null,
                        StudioNoteEventResult.MISSED));
                continue;
            }

            if (event.playedMs() == null || Math.abs((long) event.playedMs()) > 24L * 60 * 60 * 1000) {
                throw new AppException(LibraryErrorCode.STUDIO_EVENT_INVALID);
            }

            List<ScheduledNote> candidates = expectedNear(
                    expectedNotes,
                    event.playedMs(),
                    session.getLoopStartMeasure() != null,
                    schedule.loopDurationMs());
            ScheduledNote exact = candidates.stream()
                    .filter(note -> note.midi() == event.playedMidi())
                    .filter(note -> !usedOccurrences.contains(occurrenceKey(note)))
                    .min((left, right) -> compareDistance(left, right, event.playedMs()))
                    .orElse(null);
            if (exact != null) {
                usedOccurrences.add(occurrenceKey(exact));
                int deltaMs = event.playedMs() - exact.expectedMs();
                StudioNoteEventResult result = Math.abs(deltaMs) <= PERFECT_WINDOW_MS
                        ? StudioNoteEventResult.PERFECT
                        : deltaMs < 0 ? StudioNoteEventResult.EARLY : StudioNoteEventResult.LATE;
                scored.add(new StudioNoteEventRequest(
                        event.seq(),
                        exact.noteId(),
                        exact.measure(),
                        exact.hand(),
                        exact.midi(),
                        event.playedMidi(),
                        exact.expectedMs(),
                        event.playedMs(),
                        deltaMs,
                        result));
                continue;
            }

            ScheduledNote nearby = candidates.stream()
                    .filter(note -> !usedOccurrences.contains(occurrenceKey(note)))
                    .min((left, right) -> compareWrongPitchPriority(
                            left, right, event.playedMidi(), event.playedMs()))
                    .orElse(null);
            Integer expectedMidi = nearby != null && isOctaveApart(nearby.midi(), event.playedMidi())
                    ? nearby.midi()
                    : null;
            scored.add(new StudioNoteEventRequest(
                    event.seq(),
                    nearby == null ? null : nearby.noteId(),
                    nearby == null ? null : nearby.measure(),
                    nearby == null ? null : nearby.hand(),
                    expectedMidi,
                    event.playedMidi(),
                    null,
                    event.playedMs(),
                    null,
                    StudioNoteEventResult.WRONG_PITCH));
        }
        return scored;
    }

    private MicSchedule scheduledNotes(PracticeSession session, StudioTimelineResponse timeline) {
        int firstMeasure = session.getLoopStartMeasure() == null ? 1 : session.getLoopStartMeasure();
        int lastMeasure = session.getLoopEndMeasure() == null ? timeline.measureCount() : session.getLoopEndMeasure();
        Map<Integer, StudioTimelineResponse.Measure> measuresByIndex = timeline.measures().stream()
                .collect(Collectors.toMap(StudioTimelineResponse.Measure::index, measure -> measure));
        StudioTimelineResponse.Measure first = measuresByIndex.get(firstMeasure);
        StudioTimelineResponse.Measure last = measuresByIndex.get(lastMeasure);
        if (first == null || last == null) {
            throw new AppException(LibraryErrorCode.STUDIO_EVENT_INVALID);
        }
        double startMs = beatToMs(first.startBeat(), timeline, measuresByIndex, session);
        List<ScheduledNote> expected = timeline.notes().stream()
                .filter(StudioTimelineResponse.Note::scorable)
                .filter(note -> note.measure() >= firstMeasure && note.measure() <= lastMeasure)
                .filter(note -> includedByHandMode(note, session.getHandMode()))
                .map(note -> {
                    double noteStartMs = beatToMs(note.startBeat(), timeline, measuresByIndex, session) - startMs;
                    double noteEndMs = beatToMs(note.startBeat() + note.durationBeat(), timeline, measuresByIndex, session)
                            - startMs;
                    int durationMs = Math.max(0, (int) Math.round(noteEndMs - noteStartMs));
                    int expectedMs = Math.max(0, (int) Math.round(noteStartMs));
                    int lateWindowMs = Math.max(
                            DEFAULT_TOLERANCE_WINDOW_MS,
                            Math.min(MAX_LATE_WINDOW_MS, durationMs / 2));
                    return new ScheduledNote(
                            note.id(), note.measure(), note.hand(), note.midi(), expectedMs, durationMs, lateWindowMs);
                })
                .sorted((left, right) -> Integer.compare(left.expectedMs(), right.expectedMs()))
                .toList();
        if (expected.isEmpty()) {
            throw new AppException(LibraryErrorCode.STUDIO_EVENT_INVALID);
        }
        int loopDurationMs = (int) Math.round(
                beatToMs(last.startBeat() + last.beats(), timeline, measuresByIndex, session) - startMs);
        return new MicSchedule(expected, loopDurationMs);
    }

    private static boolean includedByHandMode(StudioTimelineResponse.Note note, StudioHandMode handMode) {
        return handMode == null
                || handMode == StudioHandMode.BOTH
                || note.hand().equals(handMode == StudioHandMode.RIGHT_ONLY ? "RIGHT" : "LEFT");
    }

    private static double beatToMs(
            double targetBeat,
            StudioTimelineResponse timeline,
            Map<Integer, StudioTimelineResponse.Measure> measuresByIndex,
            PracticeSession session) {
        List<TempoSegment> segments = new ArrayList<>();
        segments.add(new TempoSegment(0, timeline.tempoBpm()));
        for (StudioTimelineResponse.TempoChange change : timeline.tempoChanges()) {
            StudioTimelineResponse.Measure measure = measuresByIndex.get(change.measure());
            if (measure != null) {
                segments.add(new TempoSegment(measure.startBeat() + change.offset(), change.bpm()));
            }
        }
        segments.sort((left, right) -> Double.compare(left.startBeat(), right.startBeat()));

        double elapsedMs = 0;
        double beat = 0;
        int bpm = timeline.tempoBpm();
        double tempoPercent = session.getTempoPercent() == null ? 100 : session.getTempoPercent();
        for (TempoSegment segment : segments) {
            if (segment.startBeat() <= beat) {
                bpm = segment.bpm();
                continue;
            }
            double segmentEnd = Math.min(targetBeat, segment.startBeat());
            elapsedMs += (segmentEnd - beat) * (60000 / (bpm * (tempoPercent / 100)));
            beat = segmentEnd;
            if (beat >= targetBeat) {
                return elapsedMs;
            }
            bpm = segment.bpm();
        }
        return elapsedMs + (targetBeat - beat) * (60000 / (bpm * (tempoPercent / 100)));
    }

    private List<ScheduledNote> expectedNear(
            List<ScheduledNote> notes, int playedMs, boolean repeatedLoop, int loopDurationMs) {
        int duration = repeatedLoop ? loopDurationMs : 0;
        int cycle = duration > 0 ? Math.max(0, playedMs / duration) : 0;
        int firstCycle = duration > 0 ? Math.max(0, cycle - 1) : 0;
        int lastCycle = duration > 0 ? cycle + 1 : 0;
        List<ScheduledNote> candidates = new ArrayList<>();
        for (int currentCycle = firstCycle; currentCycle <= lastCycle; currentCycle++) {
            int offset = currentCycle * duration;
            for (ScheduledNote note : notes) {
                int shiftedMs = note.expectedMs() + offset;
                int deltaMs = playedMs - shiftedMs;
                if (deltaMs >= -DEFAULT_TOLERANCE_WINDOW_MS && deltaMs <= note.lateWindowMs()) {
                    candidates.add(note.shifted(shiftedMs));
                }
            }
        }
        return candidates;
    }

    private List<ScheduledNote> expectedOccurrence(
            List<ScheduledNote> notes, String noteId, Integer expectedMs, boolean repeatedLoop, int loopDurationMs) {
        if (noteId == null || expectedMs == null) {
            return List.of();
        }
        int duration = repeatedLoop ? loopDurationMs : 0;
        int cycle = duration > 0 ? Math.max(0, expectedMs / duration) : 0;
        int firstCycle = duration > 0 ? Math.max(0, cycle - 1) : 0;
        int lastCycle = duration > 0 ? cycle + 1 : 0;
        List<ScheduledNote> matches = new ArrayList<>();
        for (int currentCycle = firstCycle; currentCycle <= lastCycle; currentCycle++) {
            int offset = currentCycle * duration;
            for (ScheduledNote note : notes) {
                int shiftedMs = note.expectedMs() + offset;
                if (note.noteId().equals(noteId) && shiftedMs == expectedMs) {
                    matches.add(note.shifted(shiftedMs));
                }
            }
        }
        return matches;
    }

    private Set<String> findUsedOccurrences(String sessionId) {
        List<String> used = jdbcTemplate.queryForList(
                """
				SELECT CONCAT(note_id, ':', expected_ms)
				FROM practice_note_event
				WHERE session_id = ? AND note_id IS NOT NULL AND expected_ms IS NOT NULL
					AND result IN ('PERFECT', 'EARLY', 'LATE', 'MISSED')
				""",
                String.class,
                sessionId);
        return new HashSet<>(used);
    }

    private static int compareDistance(ScheduledNote left, ScheduledNote right, int playedMs) {
        return Integer.compare(
                Math.abs(playedMs - left.expectedMs()), Math.abs(playedMs - right.expectedMs()));
    }

    private static int compareWrongPitchPriority(
            ScheduledNote left, ScheduledNote right, int playedMidi, int playedMs) {
        boolean leftOctave = isOctaveApart(left.midi(), playedMidi);
        boolean rightOctave = isOctaveApart(right.midi(), playedMidi);
        if (leftOctave != rightOctave) {
            return leftOctave ? -1 : 1;
        }
        return compareDistance(left, right, playedMs);
    }

    private static String occurrenceKey(ScheduledNote note) {
        return note.noteId() + ":" + note.expectedMs();
    }

    private static boolean isOctaveApart(int leftMidi, int rightMidi) {
        return leftMidi != rightMidi && Math.floorMod(leftMidi - rightMidi, 12) == 0;
    }

    private record ScheduledNote(
            String noteId, int measure, String hand, int midi, int expectedMs, int durationMs, int lateWindowMs) {
        ScheduledNote shifted(int newExpectedMs) {
            return new ScheduledNote(noteId, measure, hand, midi, newExpectedMs, durationMs, lateWindowMs);
        }
    }

    private record MicSchedule(List<ScheduledNote> notes, int loopDurationMs) {}

    private record TempoSegment(double startBeat, int bpm) {}

    private static void validateEvents(List<StudioNoteEventRequest> events) {
        int previousSequence = -1;
        for (StudioNoteEventRequest event : events) {
            if (event == null
                    || event.seq() == null
                    || event.seq() < 0
                    || event.seq() < previousSequence
                    || event.result() == null
                    || (event.measure() != null && event.measure() < 1)
                    || !isMidi(event.expectedMidi())
                    || !isMidi(event.playedMidi())
                    || (event.expectedMs() != null && event.expectedMs() < 0)
                    || (event.hand() != null && !Set.of("RIGHT", "LEFT").contains(event.hand()))
                    || (event.noteId() != null && !StringUtils.hasText(event.noteId()))) {
                throw new AppException(LibraryErrorCode.STUDIO_EVENT_INVALID);
            }
            previousSequence = event.seq();
        }
    }

    private void validateNoteIds(PracticeSession session, List<StudioNoteEventRequest> events) {
        if (events.stream().noneMatch(event -> event.noteId() != null)) {
            return;
        }
        java.util.Map<String, Integer> midiByNoteId =
                studioTimelineService.getTimeline(session.getScore().getId()).notes().stream()
                        .collect(Collectors.toMap(StudioTimelineResponse.Note::id, StudioTimelineResponse.Note::midi));
        for (StudioNoteEventRequest event : events) {
            if (event.noteId() == null) {
                continue;
            }
            Integer midi = midiByNoteId.get(event.noteId());
            if (midi == null) {
                throw new AppException(LibraryErrorCode.STUDIO_EVENT_INVALID);
            }
            // ST-09: nốt được chấm đúng (đúng giờ / sớm / trễ) phải đúng cao độ của nốt chuẩn trên máy chủ
            boolean counted = event.result() == StudioNoteEventResult.PERFECT
                    || event.result() == StudioNoteEventResult.EARLY
                    || event.result() == StudioNoteEventResult.LATE;
            if (counted && event.playedMidi() != null && !event.playedMidi().equals(midi)) {
                throw new AppException(LibraryErrorCode.STUDIO_EVENT_INVALID);
            }
        }
    }

    private Set<Integer> findExistingSequences(String sessionId, Set<Integer> sequences) {
        if (sequences.isEmpty()) {
            return Set.of();
        }
        String placeholders = String.join(",", java.util.Collections.nCopies(sequences.size(), "?"));
        List<Object> arguments = new ArrayList<>(sequences.size() + 1);
        arguments.add(sessionId);
        arguments.addAll(sequences);
        List<Integer> existing = jdbcTemplate.queryForList(
                "SELECT seq FROM practice_note_event WHERE session_id = ? AND seq IN (" + placeholders + ")",
                Integer.class,
                arguments.toArray());
        return new HashSet<>(existing);
    }

    private static boolean isMidi(Integer midi) {
        return midi == null || (midi >= 0 && midi <= 127);
    }

    private static Object[] toSqlArguments(String sessionId, StudioNoteEventRequest event) {
        return new Object[] {
            sessionId,
            event.seq(),
            event.noteId(),
            event.measure(),
            event.hand(),
            event.expectedMidi(),
            event.playedMidi(),
            event.expectedMs(),
            event.playedMs(),
            event.deltaMs(),
            event.result().name()
        };
    }
}
