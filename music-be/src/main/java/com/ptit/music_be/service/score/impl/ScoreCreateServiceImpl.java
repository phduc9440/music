package com.ptit.music_be.service.score.impl;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ptit.music_be.dto.enums.ai.ProcessingStatus;
import com.ptit.music_be.dto.enums.score.FileType;
import com.ptit.music_be.dto.enums.score.ScoreSource;
import com.ptit.music_be.dto.enums.score.Visibility;
import com.ptit.music_be.dto.request.score.BlankScoreRequest;
import com.ptit.music_be.dto.request.score.RecordedScoreRequest;
import com.ptit.music_be.dto.response.score.BlankScoreResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.Score;
import com.ptit.music_be.entity.ScoreFile;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.exception.code.ScoreErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.score.ScoreFileRepository;
import com.ptit.music_be.repository.score.ScoreRepository;
import com.ptit.music_be.service.billing.EntitlementService;
import com.ptit.music_be.service.score.ScoreCreateService;
import com.ptit.music_be.service.storage.FileStorageService;
import com.ptit.music_be.utils.MusicXmlInspector;
import com.ptit.music_be.utils.MusicXmlSummary;
import com.ptit.music_be.utils.ScoreTitles;
import com.ptit.music_be.utils.SecurityUtils;
import com.ptit.music_be.utils.StorageCleanup;

import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class ScoreCreateServiceImpl implements ScoreCreateService {

    static final int MAX_TITLE = ScoreTitles.MAX_LENGTH;
    static final int MAX_COMPOSER = 255;
    static final int MIN_KEY_FIFTHS = -7;
    static final int MAX_KEY_FIFTHS = 7;
    static final int MIN_BEATS = 1;
    static final int MAX_BEATS = 12;
    static final Set<Integer> BEAT_TYPES = Set.of(2, 4, 8, 16);
    static final int MIN_TEMPO = 20;
    static final int MAX_TEMPO = 300;
    static final int MIN_MEASURES = 1;
    static final int MAX_MEASURES = 200;
    /** Phần ghi từ đàn: 200 ô piano hai khuông dày đặc vẫn dưới 1 MB, chừa gấp đôi. */
    static final int MAX_RECORDED_BYTES = 2 * 1024 * 1024;

    /** Phần đã đánh: mỗi nốt khoảng 8 byte, 200 ô dày đặc vẫn dưới 100 KB. */
    static final int MAX_RAW_MIDI_BYTES = 1024 * 1024;

    private static final String MIDI_CONTENT_TYPE = "audio/midi";
    private static final String MUSICXML_CONTENT_TYPE = "application/vnd.recordare.musicxml+xml";
    private static final ObjectMapper JSON = new ObjectMapper();

    private final ScoreRepository scoreRepository;
    private final ScoreFileRepository scoreFileRepository;
    private final MemberRepository memberRepository;
    private final FileStorageService fileStorageService;
    private final EntitlementService entitlementService;

    @Override
    @Transactional
    public BlankScoreResponse createBlank(BlankScoreRequest request) {
        BlankScoreRequest clean = validated(request);
        byte[] xml = BlankScoreBuilder.build(clean);
        MusicXmlSummary summary = MusicXmlInspector.inspect(xml); // tự kiểm: lỗi ở đây là lỗi của builder
        return persist(clean.getTitle(), clean.getComposer(), xml, summary, null);
    }

    @Override
    @Transactional
    public BlankScoreResponse createRecorded(RecordedScoreRequest request) {
        if (request == null) {
            throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
        }
        String title = cleanTitle(request.getTitle());
        String composer = cleanComposer(request.getComposer());
        String text = request.getMusicXml();
        if (text == null || text.isBlank()) {
            throw new AppException(ScoreErrorCode.MUSICXML_INVALID);
        }
        byte[] xml = text.getBytes(StandardCharsets.UTF_8);
        if (xml.length > MAX_RECORDED_BYTES) {
            throw new AppException(ScoreErrorCode.FILE_TOO_LARGE);
        }
        byte[] rawMidi = decodeMidi(request.getRawMidi());
        // Đọc an toàn (chặn DOCTYPE / XXE), phải là score-partwise có ít nhất một ô nhịp
        MusicXmlSummary summary = MusicXmlInspector.inspect(xml);
        if (summary.measureCount() > MAX_MEASURES) {
            throw new AppException(ScoreErrorCode.RECORDED_SCORE_TOO_LONG);
        }
        return persist(title, composer, xml, summary, rawMidi);
    }

    /**
     * Lưu bản nhạc mới của người đang đăng nhập (MANUAL, riêng tư, đã xử lý xong) cùng file MusicXML version 1, để mở thẳng
     * trình chỉnh sửa. {@code rawMidi} (có thể null) lưu kèm thành ORIGINAL_MIDI.
     */
    private BlankScoreResponse persist(
            String title, String composer, byte[] xml, MusicXmlSummary summary, byte[] rawMidi) {
        // Khóa dòng thành viên để hai yêu cầu cùng lúc không cùng lọt qua hạn mức dung lượng
        Member member = memberRepository
                .findByEmailForUpdate(SecurityUtils.getCurrentEmail())
                .orElseThrow(() -> new AppException(AccountErrorCode.USER_NOT_EXISTED));
        entitlementService.checkStorage(member.getId(), xml.length + (rawMidi == null ? 0L : rawMidi.length));

        Score score = scoreRepository.save(Score.builder()
                .member(member)
                .title(title)
                .composer(composer)
                .visibility(Visibility.PRIVATE.name())
                .isOfficial(false)
                .processingStatus(ProcessingStatus.COMPLETED.name())
                .sourceType(ScoreSource.MANUAL.name())
                .measureCount(summary.measureCount())
                .keySignature(summary.keySignature())
                .timeSignature(summary.timeSignature())
                .tempoBpm(summary.tempoBpm())
                .staffCount(summary.staffCount())
                .currentVersion(1)
                .build());

        String storagePath = "scores/%s/musicxml/v1.musicxml".formatted(score.getId());
        StorageCleanup.deleteDirectoryOnRollback(fileStorageService, "scores/" + score.getId());
        store(xml, storagePath);
        scoreFileRepository.save(ScoreFile.builder()
                .score(score)
                .fileType(FileType.MUSICXML)
                .originalFileName("v1.musicxml")
                .storagePath(storagePath)
                .contentType(MUSICXML_CONTENT_TYPE)
                .sizeBytes((long) xml.length)
                .version(1)
                .isCurrent(true)
                .meta(metaOf(member, summary))
                .build());
        if (rawMidi != null) {
            String midiPath = "scores/%s/original/recording.mid".formatted(score.getId());
            store(rawMidi, midiPath);
            scoreFileRepository.save(ScoreFile.builder()
                    .score(score)
                    .fileType(FileType.ORIGINAL_MIDI)
                    .originalFileName("recording.mid")
                    .storagePath(midiPath)
                    .contentType(MIDI_CONTENT_TYPE)
                    .sizeBytes((long) rawMidi.length)
                    .build());
        }
        return BlankScoreResponse.builder().scoreId(score.getId()).version(1).build();
    }

    /** Giải mã file .mid gửi kèm; không gửi thì null, không phải MIDI thì MIDI_INVALID, quá lớn thì FILE_TOO_LARGE. */
    private static byte[] decodeMidi(String base64) {
        if (base64 == null || base64.isBlank()) {
            return null;
        }
        if (base64.length() > MAX_RAW_MIDI_BYTES / 3 * 4 + 4) {
            throw new AppException(ScoreErrorCode.FILE_TOO_LARGE);
        }
        byte[] midi;
        try {
            midi = Base64.getDecoder().decode(base64);
        } catch (IllegalArgumentException e) {
            throw new AppException(ScoreErrorCode.MIDI_INVALID);
        }
        if (midi.length < 14 || midi[0] != 'M' || midi[1] != 'T' || midi[2] != 'h' || midi[3] != 'd') {
            throw new AppException(ScoreErrorCode.MIDI_INVALID);
        }
        return midi;
    }

    /** Tiêu đề đã bỏ khoảng trắng hai đầu; rỗng hoặc quá dài thì SCORE_TITLE_INVALID. */
    private static String cleanTitle(String raw) {
        String title = raw == null ? "" : raw.strip();
        if (title.isEmpty() || title.length() > MAX_TITLE) {
            throw new AppException(ScoreErrorCode.SCORE_TITLE_INVALID);
        }
        return title;
    }

    /** Tác giả đã bỏ khoảng trắng hai đầu, rỗng thì null; quá dài thì SCORE_COMPOSER_INVALID. */
    private static String cleanComposer(String raw) {
        String composer = raw == null ? "" : raw.strip();
        if (composer.length() > MAX_COMPOSER) {
            throw new AppException(ScoreErrorCode.SCORE_COMPOSER_INVALID);
        }
        return composer.isEmpty() ? null : composer;
    }

    /** Bản sao đã bỏ khoảng trắng hai đầu; sai tiêu đề/tác giả/tùy chọn thì ném lỗi tương ứng. */
    private static BlankScoreRequest validated(BlankScoreRequest request) {
        if (request == null) {
            throw new AppException(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        }
        String title = cleanTitle(request.getTitle());
        String composer = cleanComposer(request.getComposer());
        if (request.getPreset() == null
                || request.getMode() == null
                || !within(request.getKeyFifths(), MIN_KEY_FIFTHS, MAX_KEY_FIFTHS)
                || !within(request.getBeats(), MIN_BEATS, MAX_BEATS)
                || !BEAT_TYPES.contains(request.getBeatType())
                || !within(request.getTempoBpm(), MIN_TEMPO, MAX_TEMPO)
                || !within(request.getMeasures(), MIN_MEASURES, MAX_MEASURES)) {
            throw new AppException(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        }
        return BlankScoreRequest.builder()
                .title(title)
                .composer(composer)
                .preset(request.getPreset())
                .keyFifths(request.getKeyFifths())
                .mode(request.getMode())
                .beats(request.getBeats())
                .beatType(request.getBeatType())
                .tempoBpm(request.getTempoBpm())
                .measures(request.getMeasures())
                .build();
    }

    private static boolean within(Integer value, int min, int max) {
        return value != null && value >= min && value <= max;
    }

    private void store(byte[] xml, String storagePath) {
        try (ByteArrayInputStream in = new ByteArrayInputStream(xml)) {
            fileStorageService.store(in, storagePath);
        } catch (IOException e) {
            throw new AppException(ScoreErrorCode.FILE_STORAGE_ERROR);
        }
    }

    /** Cùng khóa với {@code ScoreEditServiceImpl#buildMeta} để lịch sử phiên bản hiển thị đúng người tạo. */
    private static String metaOf(Member member, MusicXmlSummary summary) {
        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("savedBy", member.getEmail());
        if (member.getFullName() != null) {
            meta.put("savedByName", member.getFullName());
        }
        meta.put("measureCount", summary.measureCount());
        try {
            return JSON.writeValueAsString(meta);
        } catch (JsonProcessingException e) {
            return "{}";
        }
    }
}
