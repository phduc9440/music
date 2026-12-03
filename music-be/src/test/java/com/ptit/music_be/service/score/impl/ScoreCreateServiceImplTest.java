package com.ptit.music_be.service.score.impl;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.io.InputStream;
import java.util.Optional;
import java.util.function.Consumer;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import com.ptit.music_be.dto.enums.score.BlankPreset;
import com.ptit.music_be.dto.enums.score.FileType;
import com.ptit.music_be.dto.enums.score.KeyMode;
import com.ptit.music_be.dto.request.score.BlankScoreRequest;
import com.ptit.music_be.dto.request.score.RecordedScoreRequest;
import com.ptit.music_be.dto.response.score.BlankScoreResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.Score;
import com.ptit.music_be.entity.ScoreFile;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.ErrorCode;
import com.ptit.music_be.exception.code.BillingErrorCode;
import com.ptit.music_be.exception.code.ScoreErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.score.ScoreFileRepository;
import com.ptit.music_be.repository.score.ScoreRepository;
import com.ptit.music_be.service.billing.EntitlementService;
import com.ptit.music_be.service.storage.FileStorageService;

/** CR-1, CR-3, CR-4: tạo bản trống lưu đúng dòng dữ liệu và file; sai tùy chọn thì không lưu gì. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class ScoreCreateServiceImplTest {

    @Mock
    ScoreRepository scoreRepository;

    @Mock
    ScoreFileRepository scoreFileRepository;

    @Mock
    MemberRepository memberRepository;

    @Mock
    FileStorageService fileStorageService;

    @Mock
    EntitlementService entitlementService;

    ScoreCreateServiceImpl service;

    @BeforeEach
    void setUp() {
        service = new ScoreCreateServiceImpl(
                scoreRepository, scoreFileRepository, memberRepository, fileStorageService, entitlementService);
        Member owner = Member.builder()
                .id("m-1")
                .email("owner@mail.com")
                .fullName("Chủ bản")
                .build();
        when(memberRepository.findByEmailForUpdate("owner@mail.com")).thenReturn(Optional.of(owner));
        when(scoreRepository.save(any())).thenAnswer(inv -> {
            Score saved = inv.getArgument(0);
            saved.setId("score-1");
            return saved;
        });
        SecurityContextHolder.getContext()
                .setAuthentication(new TestingAuthenticationToken("owner@mail.com", "x", "ROLE_USER"));
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static BlankScoreRequest valid() {
        return BlankScoreRequest.builder()
                .title("  Bản của tôi  ")
                .composer("  ")
                .preset(BlankPreset.PIANO)
                .keyFifths(1)
                .mode(KeyMode.MAJOR)
                .beats(3)
                .beatType(4)
                .tempoBpm(96)
                .measures(16)
                .build();
    }

    private static BlankScoreRequest with(Consumer<BlankScoreRequest> change) {
        BlankScoreRequest request = valid();
        change.accept(request);
        return request;
    }

    private ErrorCode errorOf(BlankScoreRequest request) {
        return catchThrowableOfType(AppException.class, () -> service.createBlank(request))
                .getErrorCode();
    }

    @Test
    void createsAManualPrivateScoreWithMusicXmlVersionOne() {
        BlankScoreResponse response = service.createBlank(valid());

        assertThat(response.getScoreId()).isEqualTo("score-1");
        assertThat(response.getVersion()).isEqualTo(1);

        ArgumentCaptor<Score> score = ArgumentCaptor.forClass(Score.class);
        verify(scoreRepository).save(score.capture());
        Score saved = score.getValue();
        assertThat(saved.getTitle()).isEqualTo("Bản của tôi");
        assertThat(saved.getComposer()).isNull();
        assertThat(saved.getSourceType()).isEqualTo("MANUAL");
        assertThat(saved.getProcessingStatus()).isEqualTo("COMPLETED");
        assertThat(saved.getVisibility()).isEqualTo("PRIVATE");
        assertThat(saved.getCurrentVersion()).isEqualTo(1);
        assertThat(saved.getMeasureCount()).isEqualTo(16);
        assertThat(saved.getKeySignature()).isEqualTo("G");
        assertThat(saved.getTimeSignature()).isEqualTo("3/4");
        assertThat(saved.getTempoBpm()).isEqualTo(96);
        assertThat(saved.getStaffCount()).isEqualTo(2);
        assertThat(saved.getMember().getId()).isEqualTo("m-1");
    }

    @Test
    void writesTheFileAndItsCurrentRow() {
        service.createBlank(valid());

        verify(fileStorageService).store(any(InputStream.class), eq("scores/score-1/musicxml/v1.musicxml"));
        ArgumentCaptor<ScoreFile> file = ArgumentCaptor.forClass(ScoreFile.class);
        verify(scoreFileRepository).save(file.capture());
        ScoreFile row = file.getValue();
        assertThat(row.getFileType()).isEqualTo(FileType.MUSICXML);
        assertThat(row.getVersion()).isEqualTo(1);
        assertThat(row.getIsCurrent()).isTrue();
        assertThat(row.getStoragePath()).isEqualTo("scores/score-1/musicxml/v1.musicxml");
        assertThat(row.getSizeBytes()).isPositive();
        assertThat(row.getMeta())
                .contains("\"savedBy\":\"owner@mail.com\"")
                .contains("\"savedByName\":\"Chủ bản\"")
                .contains("\"measureCount\":16");
    }

    /** CR-3 */
    @Test
    void invalidOptionsAreRejectedWithoutSavingAnything() {
        assertThat(errorOf(with(r -> r.setBeatType(3)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setMeasures(0)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setMeasures(201)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setKeyFifths(8)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setKeyFifths(-8)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setBeats(13)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setBeats(0)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setTempoBpm(19)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setTempoBpm(301)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setPreset(null)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setMode(null)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(with(r -> r.setBeats(null)))).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);
        assertThat(errorOf(null)).isEqualTo(ScoreErrorCode.BLANK_SCORE_OPTION_INVALID);

        verify(scoreRepository, never()).save(any());
        verify(fileStorageService, never()).store(any(), any());
    }

    /** PL-5: kho đã đầy thì không tạo gì. */
    @Test
    void storageLimitStopsTheCreationBeforeAnythingIsSaved() {
        doThrow(new AppException(BillingErrorCode.PLAN_LIMIT_REACHED))
                .when(entitlementService)
                .checkStorage(eq("m-1"), anyLong());

        assertThat(errorOf(valid())).isEqualTo(BillingErrorCode.PLAN_LIMIT_REACHED);

        verify(scoreRepository, never()).save(any());
        verify(fileStorageService, never()).store(any(), any());
    }

    @Test
    void storageIsCheckedForTheSizeOfTheNewFile() {
        service.createBlank(valid());

        ArgumentCaptor<ScoreFile> row = ArgumentCaptor.forClass(ScoreFile.class);
        verify(scoreFileRepository).save(row.capture());
        verify(entitlementService).checkStorage("m-1", row.getValue().getSizeBytes());
    }

    @Test
    void boundaryOptionsAreAccepted() {
        BlankScoreRequest edge = with(r -> {
            r.setKeyFifths(-7);
            r.setBeats(12);
            r.setBeatType(16);
            r.setTempoBpm(300);
            r.setMeasures(200);
            r.setMode(KeyMode.MINOR);
        });

        assertThat(service.createBlank(edge).getVersion()).isEqualTo(1);
    }

    /** CR-4 */
    @Test
    void blankOrTooLongTitleAndComposerAreRejected() {
        assertThat(errorOf(with(r -> r.setTitle("   ")))).isEqualTo(ScoreErrorCode.SCORE_TITLE_INVALID);
        assertThat(errorOf(with(r -> r.setTitle(null)))).isEqualTo(ScoreErrorCode.SCORE_TITLE_INVALID);
        assertThat(errorOf(with(r -> r.setTitle("x".repeat(81))))).isEqualTo(ScoreErrorCode.SCORE_TITLE_INVALID);
        assertThat(errorOf(with(r -> r.setComposer("x".repeat(256))))).isEqualTo(ScoreErrorCode.SCORE_COMPOSER_INVALID);

        verify(scoreRepository, never()).save(any());
    }

    @Test
    void composerIsKeptWhenGiven() {
        service.createBlank(with(r -> r.setComposer("  Mozart ")));

        ArgumentCaptor<Score> score = ArgumentCaptor.forClass(Score.class);
        verify(scoreRepository).save(score.capture());
        assertThat(score.getValue().getComposer()).isEqualTo("Mozart");
    }

    // ------------------------------------------------------------------ ghi từ đàn MIDI (/scores/record)

    /** MusicXML piano hai khuông, {@code measures} ô 4/4, Rê trưởng, ♩ = 90; ô nào cũng là dấu lặng nguyên ô. */
    private static String recordedXml(int measures) {
        StringBuilder body = new StringBuilder();
        for (int i = 1; i <= measures; i++) {
            body.append("<measure number=\"").append(i).append("\">");
            if (i == 1) {
                body.append("<attributes><divisions>8</divisions><key><fifths>2</fifths><mode>major</mode></key>"
                        + "<time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves>"
                        + "<clef number=\"1\"><sign>G</sign><line>2</line></clef>"
                        + "<clef number=\"2\"><sign>F</sign><line>4</line></clef></attributes>"
                        + "<direction placement=\"above\"><direction-type><metronome><beat-unit>quarter</beat-unit>"
                        + "<per-minute>90</per-minute></metronome></direction-type><sound tempo=\"90\"/></direction>");
            }
            body.append("<note><pitch><step>D</step><octave>4</octave></pitch><duration>32</duration><voice>1</voice>"
                    + "<type>whole</type><staff>1</staff></note><backup><duration>32</duration></backup>"
                    + "<note><rest measure=\"yes\"/><duration>32</duration><voice>5</voice><staff>2</staff></note>"
                    + "</measure>");
        }
        return "<?xml version=\"1.0\" encoding=\"UTF-8\"?><score-partwise version=\"4.0\">"
                + "<part-list><score-part id=\"P1\"><part-name>Piano</part-name></score-part></part-list>"
                + "<part id=\"P1\">" + body + "</part></score-partwise>";
    }

    private static RecordedScoreRequest recorded(String xml) {
        return RecordedScoreRequest.builder()
                .title("  Ghi từ đàn  ")
                .composer(" ")
                .musicXml(xml)
                .build();
    }

    private ErrorCode recordedErrorOf(RecordedScoreRequest request) {
        return catchThrowableOfType(AppException.class, () -> service.createRecorded(request))
                .getErrorCode();
    }

    @Test
    void recordedScoreIsSavedAsAManualScoreWithTheGivenMusicXml() throws Exception {
        String xml = recordedXml(3);
        BlankScoreResponse response = service.createRecorded(recorded(xml));

        assertThat(response.getScoreId()).isEqualTo("score-1");
        assertThat(response.getVersion()).isEqualTo(1);
        ArgumentCaptor<Score> score = ArgumentCaptor.forClass(Score.class);
        verify(scoreRepository).save(score.capture());
        Score saved = score.getValue();
        assertThat(saved.getTitle()).isEqualTo("Ghi từ đàn");
        assertThat(saved.getComposer()).isNull();
        assertThat(saved.getSourceType()).isEqualTo("MANUAL");
        assertThat(saved.getVisibility()).isEqualTo("PRIVATE");
        assertThat(saved.getMeasureCount()).isEqualTo(3);
        assertThat(saved.getKeySignature()).isEqualTo("D");
        assertThat(saved.getTempoBpm()).isEqualTo(90);
        assertThat(saved.getStaffCount()).isEqualTo(2);

        ArgumentCaptor<InputStream> stored = ArgumentCaptor.forClass(InputStream.class);
        verify(fileStorageService).store(stored.capture(), eq("scores/score-1/musicxml/v1.musicxml"));
        assertThat(new String(stored.getValue().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8))
                .isEqualTo(xml);
        verify(entitlementService).checkStorage(eq("m-1"), anyLong());
    }

    @Test
    void recordedScoreKeepsTheRawMidiNextToTheMusicXml() throws Exception {
        byte[] midi = {'M', 'T', 'h', 'd', 0, 0, 0, 6, 0, 0, 0, 1, 3, (byte) 0xC0, 'M', 'T', 'r', 'k'};
        String xml = recordedXml(1);
        RecordedScoreRequest request = recorded(xml);
        request.setRawMidi(java.util.Base64.getEncoder().encodeToString(midi));
        service.createRecorded(request);

        ArgumentCaptor<InputStream> stored = ArgumentCaptor.forClass(InputStream.class);
        verify(fileStorageService).store(stored.capture(), eq("scores/score-1/original/recording.mid"));
        assertThat(stored.getValue().readAllBytes()).isEqualTo(midi);
        ArgumentCaptor<ScoreFile> files = ArgumentCaptor.forClass(ScoreFile.class);
        verify(scoreFileRepository, org.mockito.Mockito.times(2)).save(files.capture());
        assertThat(files.getAllValues().get(1).getFileType()).isEqualTo(FileType.ORIGINAL_MIDI);
        long xmlBytes = xml.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
        verify(entitlementService).checkStorage("m-1", xmlBytes + midi.length);
    }

    @Test
    void recordedScoreRejectsARawFileThatIsNotMidi() {
        for (String raw :
                new String[] {"not base64!", java.util.Base64.getEncoder().encodeToString(new byte[40])}) {
            RecordedScoreRequest request = recorded(recordedXml(1));
            request.setRawMidi(raw);
            assertThat(recordedErrorOf(request)).isEqualTo(ScoreErrorCode.MIDI_INVALID);
        }
        RecordedScoreRequest huge = recorded(recordedXml(1));
        huge.setRawMidi("A".repeat(2 * 1024 * 1024));
        assertThat(recordedErrorOf(huge)).isEqualTo(ScoreErrorCode.FILE_TOO_LARGE);
        verify(scoreRepository, never()).save(any());
    }

    @Test
    void recordedScoreRejectsBrokenOrUnsafeMusicXmlWithoutSaving() {
        assertThat(recordedErrorOf(recorded(null))).isEqualTo(ScoreErrorCode.MUSICXML_INVALID);
        assertThat(recordedErrorOf(recorded("  "))).isEqualTo(ScoreErrorCode.MUSICXML_INVALID);
        assertThat(recordedErrorOf(recorded("<score-partwise><part"))).isEqualTo(ScoreErrorCode.MUSICXML_INVALID);
        assertThat(recordedErrorOf(recorded("<score-timewise version=\"4.0\"/>")))
                .isEqualTo(ScoreErrorCode.MUSICXML_INVALID);
        String withDoctype = "<?xml version=\"1.0\"?><!DOCTYPE x [<!ENTITY e SYSTEM \"file:///etc/passwd\">]>"
                + recordedXml(1).substring(recordedXml(1).indexOf("<score-partwise"));
        assertThat(recordedErrorOf(recorded(withDoctype))).isEqualTo(ScoreErrorCode.MUSICXML_INVALID);

        verify(scoreRepository, never()).save(any());
    }

    @Test
    void recordedScoreOverTwoHundredMeasuresOrTwoMegabytesIsRejected() {
        assertThat(service.createRecorded(recorded(recordedXml(200))).getVersion())
                .isEqualTo(1);
        assertThat(recordedErrorOf(recorded(recordedXml(201)))).isEqualTo(ScoreErrorCode.RECORDED_SCORE_TOO_LONG);
        String huge = recordedXml(1)
                .replace("<part-name>Piano</part-name>", "<part-name>" + "x".repeat(2 * 1024 * 1024) + "</part-name>");
        assertThat(recordedErrorOf(recorded(huge))).isEqualTo(ScoreErrorCode.FILE_TOO_LARGE);
    }

    @Test
    void recordedScoreChecksTitleAndComposer() {
        RecordedScoreRequest noTitle = recorded(recordedXml(1));
        noTitle.setTitle("  ");
        assertThat(recordedErrorOf(noTitle)).isEqualTo(ScoreErrorCode.SCORE_TITLE_INVALID);
        RecordedScoreRequest longComposer = recorded(recordedXml(1));
        longComposer.setComposer("x".repeat(256));
        assertThat(recordedErrorOf(longComposer)).isEqualTo(ScoreErrorCode.SCORE_COMPOSER_INVALID);

        verify(scoreRepository, never()).save(any());
    }

    @Test
    void recordedScoreStopsAtTheStorageLimit() {
        doThrow(new AppException(BillingErrorCode.PLAN_LIMIT_REACHED))
                .when(entitlementService)
                .checkStorage(eq("m-1"), anyLong());

        assertThat(recordedErrorOf(recorded(recordedXml(2)))).isEqualTo(BillingErrorCode.PLAN_LIMIT_REACHED);
        verify(scoreRepository, never()).save(any());
    }
}
