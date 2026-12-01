package com.ptit.music_be.service.collab.live;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.OptionalLong;
import java.util.function.Supplier;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Pageable;
import org.springframework.messaging.simp.SimpMessagingTemplate;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ptit.music_be.dto.enums.score.SuggestionSource;
import com.ptit.music_be.dto.response.score.ScoreContent;
import com.ptit.music_be.dto.response.score.ScoreSaveResponse;
import com.ptit.music_be.entity.ScoreLiveOp;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.exception.code.CollabErrorCode;
import com.ptit.music_be.exception.code.ScoreErrorCode;
import com.ptit.music_be.repository.score.ScoreLiveOpRepository;
import com.ptit.music_be.service.collab.live.LiveAccess.Access;
import com.ptit.music_be.service.collab.live.LiveMessages.HoldRequest;
import com.ptit.music_be.service.collab.live.LiveMessages.JoinRequest;
import com.ptit.music_be.service.collab.live.LiveMessages.JoinResult;
import com.ptit.music_be.service.collab.live.LiveMessages.LiveError;
import com.ptit.music_be.service.collab.live.LiveMessages.LockRequest;
import com.ptit.music_be.service.collab.live.LiveMessages.LockResult;
import com.ptit.music_be.service.collab.live.LiveMessages.MeasureChange;
import com.ptit.music_be.service.collab.live.LiveMessages.MeasureRef;
import com.ptit.music_be.service.collab.live.LiveMessages.OpBroadcast;
import com.ptit.music_be.service.collab.live.LiveMessages.OpRejected;
import com.ptit.music_be.service.collab.live.LiveMessages.OpsRequest;
import com.ptit.music_be.service.collab.live.LiveMessages.PresenceBroadcast;
import com.ptit.music_be.service.collab.live.LiveMessages.PresenceRequest;
import com.ptit.music_be.service.collab.live.LiveMessages.StructuralChange;
import com.ptit.music_be.service.collab.live.LiveMessages.VersionBroadcast;
import com.ptit.music_be.service.score.ScoreContentService;
import com.ptit.music_be.service.score.ScoreEditService;
import com.ptit.music_be.service.score.SuggestionService;
import com.ptit.music_be.utils.MeasureHasher;
import com.ptit.music_be.utils.MusicXmlInspector;

@ExtendWith(MockitoExtension.class)
class LiveCollabServiceTest {

    private static final String SCORE = "score-1";
    private static final String OWNER = "owner@mail.com";
    private static final String GUEST = "guest@mail.com";

    private static final String MEASURE_1 = "<measure number=\"1\"><attributes><divisions>1</divisions>"
            + "<time><beats>4</beats><beat-type>4</beat-type></time></attributes>" + note("C") + "</measure>";
    private static final String MEASURE_2 = "<measure number=\"2\">" + note("D") + "</measure>";
    private static final String XML = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><score-partwise version=\"4.0\">"
            + "<part-list><score-part id=\"P1\"><part-name>Piano</part-name></score-part></part-list>"
            + "<part id=\"P1\">" + MEASURE_1 + MEASURE_2 + "</part></score-partwise>";

    private static String note(String step) {
        return "<note><pitch><step>" + step + "</step><octave>4</octave></pitch><duration>4</duration>"
                + "<type>whole</type></note>";
    }

    private static String hashOf(String measureXml) {
        return MeasureHasher.hash(MusicXmlInspector.parseStored(measureXml.getBytes(StandardCharsets.UTF_8))
                .getDocumentElement());
    }

    /** Đồng hồ chạy tay để thử hết hạn nhịp tim và lưu khi yên. */
    private static final class TestClock extends Clock {
        Instant now = Instant.parse("2026-11-13T10:00:00Z");

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }

    @Mock
    LiveAccess access;

    @Mock
    LiveSecurity security;

    @Mock
    ScoreContentService scoreContentService;

    @Mock
    ScoreEditService scoreEditService;

    @Mock
    ScoreLiveOpRepository opRepository;

    @Mock
    SuggestionService suggestionService;

    @Mock
    SimpMessagingTemplate messaging;

    final LiveSessionRegistry registry = new LiveSessionRegistry();
    final MeasureLockManager locks = new MeasureLockManager();
    final TestClock clock = new TestClock();
    LiveCollabService service;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        service = new LiveCollabService(
                registry,
                locks,
                access,
                security,
                scoreContentService,
                scoreEditService,
                opRepository,
                suggestionService,
                messaging,
                new ObjectMapper(),
                clock);
        lenient()
                .when(access.resolve(eq(OWNER), eq(SCORE)))
                .thenReturn(new Access(SCORE, "m-owner", "m-owner", "Owner", true));
        lenient()
                .when(access.resolve(eq(GUEST), eq(SCORE)))
                .thenReturn(new Access(SCORE, "m-owner", "m-guest", "Guest", true));
        lenient()
                .when(security.runAs(any(String.class), any(Supplier.class)))
                .thenAnswer(inv -> ((Supplier<?>) inv.getArgument(1)).get());
        lenient()
                .when(scoreContentService.getMusicXml(SCORE))
                .thenReturn(new ScoreContent(XML.getBytes(StandardCharsets.UTF_8), 3));
        lenient().when(opRepository.maxSeq(SCORE)).thenReturn(0L);
        lenient().when(opRepository.save(any(ScoreLiveOp.class))).thenAnswer(inv -> inv.getArgument(0));
    }

    private JoinResult join(String session, String email, long lastSeq) {
        service.join(SCORE, session, email, new JoinRequest(true, lastSeq, null));
        ArgumentCaptor<Object> payload = ArgumentCaptor.forClass(Object.class);
        verify(messaging, org.mockito.Mockito.atLeastOnce())
                .convertAndSendToUser(eq(email), eq("/queue/live-join"), payload.capture());
        return (JoinResult) payload.getValue();
    }

    private void lock(String session, String email, MeasureRef... refs) {
        service.lock(SCORE, session, email, new LockRequest(List.of(refs), false, false));
    }

    private OpsRequest edit(String opId, long baseSeq, String before, String after) {
        return new OpsRequest(opId, baseSeq, List.of(new MeasureChange(0, 1, hashOf(before), after)), null);
    }

    @Test
    void firstEditorGetsTheWholeScoreAndLaterOnesGetOnlyMissingOps() {
        JoinResult first = join("A", OWNER, -1);
        assertThat(first.xml()).contains("<step>D</step>");
        assertThat(first.seq()).isZero();
        assertThat(first.baseVersion()).isEqualTo(3);
        assertThat(registry.isActive(SCORE)).isTrue();

        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));
        ArgumentCaptor<ScoreLiveOp> stored = ArgumentCaptor.forClass(ScoreLiveOp.class);
        verify(opRepository).save(stored.capture());
        when(opRepository.findByScoreIdAndSeqGreaterThanOrderBySeqAsc(eq(SCORE), eq(0L), any(Pageable.class)))
                .thenReturn(List.of(stored.getValue()));

        JoinResult second = join("B", GUEST, 0);
        assertThat(second.xml()).isNull();
        assertThat(second.seq()).isEqualTo(1);
        assertThat(second.ops()).hasSize(1);
        assertThat(second.ops().get(0).opId()).isEqualTo("op-1");
        assertThat(second.ops().get(0).measures().get(0).xml()).contains("<step>E</step>");
    }

    @Test
    void acceptedOpIsLoggedAndBroadcastWithSeq() {
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));

        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));

        ArgumentCaptor<Object> sent = ArgumentCaptor.forClass(Object.class);
        verify(messaging).convertAndSend(eq("/topic/scores/" + SCORE + "/ops"), sent.capture());
        OpBroadcast broadcast = (OpBroadcast) sent.getValue();
        assertThat(broadcast.seq()).isEqualTo(1);
        assertThat(broadcast.sessionId()).isEqualTo("A");
        assertThat(broadcast.measures().get(0).xml()).contains("<step>E</step>");
        verify(opRepository)
                .save(argThat(
                        (ScoreLiveOp op) -> op.getSeq() == 1 && op.getOpId().equals("op-1")));
    }

    @Test
    void opWithoutTheLockIsRejectedAndNothingChanges() {
        join("A", OWNER, -1);

        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));

        OpRejected rejected = lastRejected(OWNER);
        assertThat(rejected.reason()).isEqualTo("LOCK_REQUIRED");
        assertThat(rejected.measures().get(0).xml()).contains("<step>D</step>");
        verify(messaging, never()).convertAndSend(eq("/topic/scores/" + SCORE + "/ops"), any(Object.class));
    }

    @Test
    void secondEditorCannotLockOrSendForAMeasureTheFirstHolds() {
        join("A", OWNER, -1);
        join("B", GUEST, -1);
        lock("A", OWNER, new MeasureRef(0, 1));

        lock("B", GUEST, new MeasureRef(0, 1));
        ArgumentCaptor<Object> payload = ArgumentCaptor.forClass(Object.class);
        verify(messaging, org.mockito.Mockito.atLeastOnce())
                .convertAndSendToUser(eq(GUEST), eq("/queue/live-locks"), payload.capture());
        LockResult result = (LockResult) payload.getValue();
        assertThat(result.granted()).isFalse();
        assertThat(result.heldBy()).isEqualTo("A");
        assertThat(result.heldByName()).isEqualTo("Owner");

        service.ops(SCORE, "B", GUEST, edit("op-b", 0, MEASURE_2, "<measure number=\"2\">" + note("G") + "</measure>"));
        assertThat(lastRejected(GUEST).reason()).isEqualTo("LOCK_REQUIRED");
    }

    @Test
    void staleBeforeHashGivesConflictWithCurrentMeasure() {
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));

        // Gửi lại với hash của bản cũ (như thể chưa nhận được op-1)
        service.ops(SCORE, "A", OWNER, edit("op-2", 0, MEASURE_2, "<measure number=\"2\">" + note("F") + "</measure>"));

        OpRejected rejected = lastRejected(OWNER);
        assertThat(rejected.reason()).isEqualTo("CONFLICT");
        assertThat(rejected.measures().get(0).xml()).contains("<step>E</step>");
    }

    @Test
    void structuralNeedsTheWholeLock() {
        join("A", OWNER, -1);
        OpsRequest structural =
                new OpsRequest("s-1", 0, null, new StructuralChange(XML.replace("<beats>4", "<beats>3")));

        service.ops(SCORE, "A", OWNER, structural);
        assertThat(lastRejected(OWNER).reason()).isEqualTo("LOCK_REQUIRED");

        service.lock(SCORE, "A", OWNER, new LockRequest(List.of(), true, false));
        service.ops(SCORE, "A", OWNER, structural);
        verify(messaging)
                .convertAndSend(
                        eq("/topic/scores/" + SCORE + "/ops"),
                        argThat((Object o) -> o instanceof OpBroadcast b && b.structuralXml() != null));
    }

    @Test
    void invalidOpsAndRateLimitAreRefused() {
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));

        assertThatThrownBy(() -> service.ops(SCORE, "A", OWNER, new OpsRequest("", 0, List.of(), null)))
                .isInstanceOfSatisfying(AppException.class, e -> assertThat(e.getErrorCode())
                        .isEqualTo(CollabErrorCode.LIVE_OP_INVALID));
        assertThatThrownBy(() -> service.ops(SCORE, "ghost", OWNER, edit("x", 0, MEASURE_2, MEASURE_2)))
                .isInstanceOfSatisfying(
                        AppException.class, e -> assertThat(e.getErrorCode()).isEqualTo(AccountErrorCode.UNAUTHORIZED));
        for (int i = 0; i < LiveCollabService.MAX_OPS_PER_SECOND; i++) {
            service.ops(
                    SCORE,
                    "A",
                    OWNER,
                    edit("dup-" + i, 0, MEASURE_2, "<measure number=\"2\">" + note("A") + "</measure>"));
        }
        assertThatThrownBy(() -> service.ops(SCORE, "A", OWNER, edit("over", 0, MEASURE_2, MEASURE_2)))
                .isInstanceOfSatisfying(AppException.class, e -> assertThat(e.getErrorCode())
                        .isEqualTo(CollabErrorCode.LIVE_RATE_LIMITED));
    }

    @Test
    void viewerWithoutEditRightsCannotJoinAndFullSessionRefusesTheEleventh() {
        when(access.resolve("viewer@mail.com", SCORE)).thenReturn(new Access(SCORE, "m-owner", "m-v", "V", false));
        assertThatThrownBy(() -> service.join(SCORE, "V", "viewer@mail.com", new JoinRequest(true, -1, null)))
                .isInstanceOfSatisfying(
                        AppException.class, e -> assertThat(e.getErrorCode()).isEqualTo(AccountErrorCode.UNAUTHORIZED));

        for (int i = 0; i < LiveSessionRegistry.MAX_EDITORS; i++) {
            join("S" + i, OWNER, -1);
        }
        assertThatThrownBy(() -> service.join(SCORE, "late", GUEST, new JoinRequest(true, -1, null)))
                .isInstanceOfSatisfying(AppException.class, e -> assertThat(e.getErrorCode())
                        .isEqualTo(CollabErrorCode.LIVE_SESSION_FULL));
        assertThat(registry.find(SCORE, "late")).isNull();
    }

    @Test
    void savesAVersionAfterThirtySecondsOfSilenceAndOnLastLeave() {
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), any()))
                .thenReturn(ScoreSaveResponse.builder().version(4).build());
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));

        clock.now = clock.now.plus(Duration.ofSeconds(10));
        service.sweep();
        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());

        clock.now = clock.now.plus(Duration.ofSeconds(25));
        registry.upsert(SCORE, "A", OWNER, "m-owner", "Owner", true, null, clock.now);
        service.sweep();

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> meta = ArgumentCaptor.forClass(Map.class);
        verify(scoreEditService).saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), meta.capture());
        assertThat(meta.getValue())
                .containsEntry("source", "LIVE")
                .containsEntry("seqFrom", 1L)
                .containsEntry("seqTo", 1L);
        assertThat(meta.getValue().get("editors")).isEqualTo(List.of("Owner"));
        verify(messaging)
                .convertAndSend(
                        eq("/topic/scores/" + SCORE + "/version"), eq(new VersionBroadcast(SCORE, 4, 1, false)));

        // Người cuối rời: không còn gì chưa lưu nên chỉ đóng phiên
        service.leave(SCORE, "A");
        assertThat(registry.isActive(SCORE)).isFalse();
        assertThat(service.openScoreIds()).isEmpty();
    }

    @Test
    void heldSessionIsNotAutosavedUntilReleasedOrSavedByHand() {
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), any()))
                .thenReturn(ScoreSaveResponse.builder().version(4).build());
        join("A", OWNER, -1);
        service.holdAutosave(SCORE, "A", new HoldRequest(true));
        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));

        // Bản nháp hợp âm AI đang mở: yên bao lâu cũng không tự lưu
        clock.now = clock.now.plus(Duration.ofSeconds(120));
        registry.upsert(SCORE, "A", OWNER, "m-owner", "Owner", true, null, clock.now);
        service.sweep();
        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());

        // Nhả giữ: lần quét sau lưu như thường
        service.holdAutosave(SCORE, "A", new HoldRequest(false));
        service.sweep();
        verify(scoreEditService).saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), any());
    }

    @Test
    void changesThatEndWhereTheyStartedDoNotCreateADuplicateVersion() {
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));
        String changed = "<measure number=\"2\">" + note("E") + "</measure>";
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, changed));
        service.ops(SCORE, "A", OWNER, edit("op-2", 0, changed, MEASURE_2));

        service.save(SCORE, "A");

        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());
        verify(messaging)
                .convertAndSend(
                        eq("/topic/scores/" + SCORE + "/version"), eq(new VersionBroadcast(SCORE, 3, 2, false)));

        // Đã coi là lưu: người cuối rời cũng không tạo version
        service.leave(SCORE, "A");
        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());
        assertThat(service.openScoreIds()).isEmpty();
    }

    @Test
    void othersCannotSaveWhileSomeoneReviewsAnAiDraftButTheHolderCan() {
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), any()))
                .thenReturn(ScoreSaveResponse.builder().version(4).build());
        join("A", OWNER, -1);
        join("B", GUEST, -1);
        service.holdAutosave(SCORE, "A", new HoldRequest(true));
        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));

        assertThatThrownBy(() -> service.save(SCORE, "B"))
                .isInstanceOfSatisfying(AppException.class, e -> assertThat(e.getErrorCode())
                        .isEqualTo(CollabErrorCode.LIVE_DRAFT_PENDING));
        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());

        service.save(SCORE, "A");
        verify(scoreEditService).saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), any());
    }

    @Test
    void onlyOnePersonCanReviewAnAiDraftAtATime() {
        join("A", OWNER, -1);
        join("B", GUEST, -1);
        service.holdAutosave(SCORE, "A", new HoldRequest(true));

        assertThatThrownBy(() -> service.holdAutosave(SCORE, "B", new HoldRequest(true)))
                .isInstanceOfSatisfying(AppException.class, e -> assertThat(e.getErrorCode())
                        .isEqualTo(CollabErrorCode.LIVE_DRAFT_BUSY));
        // Người trong phiên biết ai đang xem bản nháp
        ArgumentCaptor<PresenceBroadcast> presence = ArgumentCaptor.forClass(PresenceBroadcast.class);
        verify(messaging, org.mockito.Mockito.atLeastOnce())
                .convertAndSend(eq("/topic/scores/" + SCORE + "/presence"), presence.capture());
        assertThat(presence.getValue().participants())
                .filteredOn(LiveMessages.Participant::reviewingDraft)
                .extracting(LiveMessages.Participant::sessionId)
                .containsExactly("A");

        // A xong (nhả) thì B mở được
        service.holdAutosave(SCORE, "A", new HoldRequest(false));
        service.holdAutosave(SCORE, "B", new HoldRequest(true));
    }

    @Test
    void forgottenHoldExpiresAfterFifteenMinutes() {
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), any(), any()))
                .thenReturn(ScoreSaveResponse.builder().version(4).build());
        join("A", OWNER, -1);
        join("B", GUEST, -1);
        service.holdAutosave(SCORE, "A", new HoldRequest(true));
        lock("B", GUEST, new MeasureRef(0, 1));
        service.ops(SCORE, "B", GUEST, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));

        clock.now = clock.now.plus(Duration.ofMinutes(LiveCollabService.HOLD_MAX_MINUTES));
        registry.upsert(SCORE, "A", OWNER, "m-owner", "Owner", true, null, clock.now);
        registry.upsert(SCORE, "B", GUEST, "m-guest", "Guest", true, null, clock.now);
        service.sweep();
        // Còn chờ web người giữ gỡ bản nháp: chưa cho lưu
        assertThatThrownBy(() -> service.save(SCORE, "B"))
                .isInstanceOfSatisfying(AppException.class, e -> assertThat(e.getErrorCode())
                        .isEqualTo(CollabErrorCode.LIVE_DRAFT_PENDING));
        // Người giữ không phản hồi: quá thời gian chờ thì lưu được
        clock.now = clock.now.plusSeconds(LiveCollabService.HOLD_RELEASE_GRACE_SECONDS);
        service.save(SCORE, "B");
        verify(scoreEditService).saveLiveSnapshot(eq(SCORE), any(byte[].class), any(), any());
    }

    @Test
    void sweepAnnouncesWhenAForgottenHoldExpires() {
        join("A", OWNER, -1);
        join("B", GUEST, -1);
        service.holdAutosave(SCORE, "A", new HoldRequest(true));

        clock.now = clock.now.plus(Duration.ofMinutes(LiveCollabService.HOLD_MAX_MINUTES));
        registry.upsert(SCORE, "A", OWNER, "m-owner", "Owner", true, null, clock.now);
        registry.upsert(SCORE, "B", GUEST, "m-guest", "Guest", true, null, clock.now);
        service.sweep();

        ArgumentCaptor<PresenceBroadcast> presence = ArgumentCaptor.forClass(PresenceBroadcast.class);
        verify(messaging, org.mockito.Mockito.atLeastOnce())
                .convertAndSend(eq("/topic/scores/" + SCORE + "/presence"), presence.capture());
        assertThat(presence.getValue().participants()).noneMatch(LiveMessages.Participant::reviewingDraft);
        // Người giữ được báo riêng để web gỡ bản nháp
        verify(messaging)
                .convertAndSendToUser(
                        OWNER,
                        "/queue/live-errors",
                        new LiveError(
                                CollabErrorCode.LIVE_DRAFT_EXPIRED.getCode(),
                                CollabErrorCode.LIVE_DRAFT_EXPIRED.getMessage()));
    }

    @Test
    void expiredHoldKeepsTheHoldersMeasureLocksSoTheDraftCanStillBeRemoved() {
        join("A", OWNER, -1);
        join("B", GUEST, -1);
        service.holdAutosave(SCORE, "A", new HoldRequest(true));
        lock("A", OWNER, new MeasureRef(0, 1));
        String aiChord = "<measure number=\"2\">" + note("E") + "</measure>";
        service.ops(SCORE, "A", OWNER, edit("op-ai", 0, MEASURE_2, aiChord));

        // 15 phút có người cùng sửa, cả hai vẫn gửi nhịp tim (khóa ô của A được gia hạn theo nhịp tim)
        for (int i = 0; i < LiveCollabService.HOLD_MAX_MINUTES * 4; i++) {
            clock.now = clock.now.plus(Duration.ofSeconds(15));
            service.presence(SCORE, "A", OWNER, new PresenceRequest(null));
            service.presence(SCORE, "B", GUEST, new PresenceRequest(null));
            service.sweep();
        }
        verify(messaging)
                .convertAndSendToUser(
                        OWNER,
                        "/queue/live-errors",
                        new LiveError(
                                CollabErrorCode.LIVE_DRAFT_EXPIRED.getCode(),
                                CollabErrorCode.LIVE_DRAFT_EXPIRED.getMessage()));

        // Ngay lần quét hết hạn và cả lúc B bấm Lưu: chưa lưu hợp âm AI (chờ A gỡ)
        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());
        assertThatThrownBy(() -> service.save(SCORE, "B"))
                .isInstanceOfSatisfying(AppException.class, e -> assertThat(e.getErrorCode())
                        .isEqualTo(CollabErrorCode.LIVE_DRAFT_PENDING));

        // Hết hạn không nhả khóa ô: B chưa chen vào ô có hợp âm AI được
        lock("B", GUEST, new MeasureRef(0, 1));
        ArgumentCaptor<Object> payload = ArgumentCaptor.forClass(Object.class);
        verify(messaging, org.mockito.Mockito.atLeastOnce())
                .convertAndSendToUser(eq(GUEST), eq("/queue/live-locks"), payload.capture());
        assertThat(((LockResult) payload.getValue()).granted()).isFalse();

        // Nên web của A gỡ được hợp âm AI rồi mới nhả khóa
        service.ops(SCORE, "A", OWNER, edit("op-undo", 1, aiChord, MEASURE_2));
        verify(messaging)
                .convertAndSend(
                        eq("/topic/scores/" + SCORE + "/ops"),
                        argThat((Object o) -> o instanceof OpBroadcast op && "op-undo".equals(op.opId())));
        service.lock(SCORE, "A", OWNER, new LockRequest(List.of(new MeasureRef(0, 1)), false, true));
        service.holdAutosave(SCORE, "A", new HoldRequest(false));
        lock("B", GUEST, new MeasureRef(0, 1));
        verify(messaging, org.mockito.Mockito.atLeastOnce())
                .convertAndSendToUser(eq(GUEST), eq("/queue/live-locks"), payload.capture());
        assertThat(((LockResult) payload.getValue()).granted()).isTrue();

        // Bản nhạc đã về như cũ: B bấm Lưu không tạo version nào, hợp âm AI không bị lưu
        service.save(SCORE, "B");
        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());
    }

    @Test
    void holdNeverExpiresWhileTheHolderIsAlone() {
        join("A", OWNER, -1);
        service.holdAutosave(SCORE, "A", new HoldRequest(true));

        clock.now = clock.now.plus(Duration.ofMinutes(60));
        registry.upsert(SCORE, "A", OWNER, "m-owner", "Owner", true, null, clock.now);
        service.sweep();

        // Có người vào: 15 phút tính từ lúc này, chưa bị bỏ ngay
        join("B", GUEST, -1);
        clock.now = clock.now.plus(Duration.ofMinutes(1));
        registry.upsert(SCORE, "A", OWNER, "m-owner", "Owner", true, null, clock.now);
        registry.upsert(SCORE, "B", GUEST, "m-guest", "Guest", true, null, clock.now);
        service.sweep();
        assertThatThrownBy(() -> service.save(SCORE, "B"))
                .isInstanceOfSatisfying(AppException.class, e -> assertThat(e.getErrorCode())
                        .isEqualTo(CollabErrorCode.LIVE_DRAFT_PENDING));
    }

    @Test
    void holdIsDroppedWhenTheHoldingTabLeaves() {
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), any(), any()))
                .thenReturn(ScoreSaveResponse.builder().version(4).build());
        join("A", OWNER, -1);
        join("B", GUEST, -1);
        service.holdAutosave(SCORE, "B", new HoldRequest(true));
        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));
        service.leave(SCORE, "B");

        clock.now = clock.now.plus(Duration.ofSeconds(35));
        registry.upsert(SCORE, "A", OWNER, "m-owner", "Owner", true, null, clock.now);
        service.sweep();
        verify(scoreEditService).saveLiveSnapshot(eq(SCORE), any(byte[].class), any(), any());
    }

    @Test
    void lastEditorLeavingFlushesUnsavedWorkAndClosesTheSession() {
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), any(), any()))
                .thenReturn(ScoreSaveResponse.builder().version(4).build());
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));

        service.leave(SCORE, "A");

        verify(scoreEditService).saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), any());
        assertThat(registry.isActive(SCORE)).isFalse();
        assertThat(locks.snapshot(SCORE, clock.now).locks()).isEmpty();
    }

    @Test
    void failedSaveKeepsTheSessionSoNothingIsLost() {
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), any(), any()))
                .thenThrow(new AppException(ScoreErrorCode.SCORE_BUSY));
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));

        service.leave(SCORE, "A");

        assertThat(registry.isActive(SCORE)).isTrue();
        assertThat(service.openScoreIds()).containsExactly(SCORE);
    }

    @Test
    void failedManualSaveIsReportedToTheUserInsteadOfHanging() {
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), any(), any()))
                .thenThrow(new AppException(ScoreErrorCode.SCORE_BUSY));
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, "<measure number=\"2\">" + note("E") + "</measure>"));

        assertThatThrownBy(() -> service.save(SCORE, "A"))
                .isInstanceOf(AppException.class)
                .extracting(e -> ((AppException) e).getErrorCode())
                .isEqualTo(ScoreErrorCode.SCORE_BUSY);
        assertThat(service.openScoreIds()).containsExactly(SCORE);
    }

    @Test
    void reconnectWithOlderThanStartSeqReloadsEverything() {
        when(opRepository.maxSeq(SCORE)).thenReturn(40L);

        JoinResult result = join("A", OWNER, 12);

        assertThat(result.xml()).isNotNull();
        assertThat(result.seq()).isEqualTo(40);
        verify(opRepository, never())
                .findByScoreIdAndSeqGreaterThanOrderBySeqAsc(any(), anyLong(), any(Pageable.class));
    }

    @Test
    void disconnectReleasesLocksAndRemovesPresence() {
        join("A", OWNER, -1);
        join("B", GUEST, -1);
        lock("A", OWNER, new MeasureRef(0, 1));

        service.onDisconnect(disconnectOf("A"));

        assertThat(registry.find(SCORE, "A")).isNull();
        assertThat(locks.snapshot(SCORE, clock.now).locks()).isEmpty();
        assertThat(registry.isActive(SCORE)).isTrue();
    }

    // ---------------------------------------------------------------- COL-T01: phát lại thao tác chưa lưu

    private static final String MEASURE_2_E = "<measure number=\"2\">" + note("E") + "</measure>";
    private static final String MEASURE_2_F = "<measure number=\"2\">" + note("F") + "</measure>";

    private static ScoreLiveOp logged(long seq, String opId, String measureXml) throws Exception {
        return logged(seq, opId, measureXml, false);
    }

    /** {@code draft}: thao tác gửi lúc người gửi đang mở bản nháp hợp âm AI. */
    private static ScoreLiveOp logged(long seq, String opId, String measureXml, boolean draft) throws Exception {
        OpBroadcast op = new OpBroadcast(
                SCORE,
                seq,
                opId,
                "old-session",
                "m-owner",
                List.of(new LiveMessages.MeasureXml(0, 1, measureXml, hashOf(measureXml))),
                null,
                null,
                draft);
        return ScoreLiveOp.builder()
                .scoreId(SCORE)
                .seq(seq)
                .opId(opId)
                .memberId("m-owner")
                .payload(new ObjectMapper().writeValueAsString(op))
                .build();
    }

    @Test
    void opsAfterTheLastLiveSnapshotAreReplayedAndSavedRightAway() throws Exception {
        when(scoreContentService.liveSeqOfCurrent(SCORE)).thenReturn(OptionalLong.of(0));
        when(opRepository.maxSeq(SCORE)).thenReturn(2L);
        when(opRepository.findByScoreIdAndSeqGreaterThanOrderBySeqAsc(eq(SCORE), eq(0L), any(Pageable.class)))
                .thenReturn(List.of(logged(1, "op-1", MEASURE_2_E), logged(2, "op-2", MEASURE_2_F)));
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), any()))
                .thenReturn(ScoreSaveResponse.builder().version(4).build());

        JoinResult result = join("A", OWNER, -1);

        assertThat(result.seq()).isEqualTo(2);
        assertThat(result.xml()).contains("<step>F</step>").doesNotContain("<step>D</step>");
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> meta = ArgumentCaptor.forClass(Map.class);
        ArgumentCaptor<byte[]> saved = ArgumentCaptor.forClass(byte[].class);
        verify(scoreEditService).saveLiveSnapshot(eq(SCORE), saved.capture(), eq("\"v3\""), meta.capture());
        assertThat(new String(saved.getValue(), StandardCharsets.UTF_8)).contains("<step>F</step>");
        assertThat(meta.getValue()).containsEntry("seqFrom", 1L).containsEntry("seqTo", 2L);
    }

    @Test
    void replayStopsAtAMissingOpButNeverReusesItsSeq() throws Exception {
        when(scoreContentService.liveSeqOfCurrent(SCORE)).thenReturn(OptionalLong.of(0));
        when(opRepository.maxSeq(SCORE)).thenReturn(3L);
        when(opRepository.findByScoreIdAndSeqGreaterThanOrderBySeqAsc(eq(SCORE), eq(0L), any(Pageable.class)))
                .thenReturn(List.of(logged(1, "op-1", MEASURE_2_E), logged(3, "op-3", MEASURE_2_F)));
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), any(), any()))
                .thenReturn(ScoreSaveResponse.builder().version(4).build());

        JoinResult result = join("A", OWNER, -1);

        assertThat(result.seq()).isEqualTo(3);
        assertThat(result.xml()).contains("<step>E</step>").doesNotContain("<step>F</step>");
    }

    @Test
    void opsSentWhileHoldingAnAiDraftAreMarkedAsDraftInTheLog() throws Exception {
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-plain", 0, MEASURE_2, MEASURE_2_E));
        service.holdAutosave(SCORE, "A", new HoldRequest(true));
        service.ops(SCORE, "A", OWNER, edit("op-draft", 1, MEASURE_2_E, MEASURE_2_F));

        ArgumentCaptor<ScoreLiveOp> rows = ArgumentCaptor.forClass(ScoreLiveOp.class);
        verify(opRepository, org.mockito.Mockito.times(2)).save(rows.capture());
        ObjectMapper mapper = new ObjectMapper();
        assertThat(mapper.readValue(rows.getAllValues().get(0).getPayload(), OpBroadcast.class)
                        .draft())
                .isFalse();
        assertThat(mapper.readValue(rows.getAllValues().get(1).getPayload(), OpBroadcast.class)
                        .draft())
                .isTrue();
    }

    @Test
    void unsavedAiDraftAfterARestartIsKeptAsASuggestionInsteadOfBeingSaved() throws Exception {
        when(scoreContentService.liveSeqOfCurrent(SCORE)).thenReturn(OptionalLong.of(0));
        when(opRepository.maxSeq(SCORE)).thenReturn(2L);
        // Thao tác 1 là sửa thật, thao tác 2 là bản nháp hợp âm AI chưa duyệt
        when(opRepository.findByScoreIdAndSeqGreaterThanOrderBySeqAsc(eq(SCORE), eq(0L), any(Pageable.class)))
                .thenReturn(List.of(logged(1, "op-1", MEASURE_2_E), logged(2, "op-ai", MEASURE_2_F, true)));

        JoinResult result = join("A", OWNER, 2);

        // Không lưu thành version
        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());
        // Mọi thay đổi chưa lưu (cả sửa thật) được giữ thành đề xuất trên version hiện hành
        ArgumentCaptor<byte[]> kept = ArgumentCaptor.forClass(byte[].class);
        verify(suggestionService)
                .createFromSystem(eq(SCORE), kept.capture(), eq(3), eq(SuggestionSource.LIVE_RECOVERY), any(), any());
        assertThat(new String(kept.getValue(), StandardCharsets.UTF_8)).contains("<step>F</step>");
        // Phiên trở về version đã lưu; client cũ (đã có tới seq 2) phải nhận cả bài mới
        assertThat(result.xml()).isNotNull();
        assertThat(result.seq()).isEqualTo(3);
        assertThat(result.xml()).contains("<step>D</step>").doesNotContain("<step>F</step>");
        verify(messaging)
                .convertAndSendToUser(
                        OWNER,
                        "/queue/live-errors",
                        new LiveError(
                                CollabErrorCode.LIVE_DRAFT_RECOVERED.getCode(),
                                CollabErrorCode.LIVE_DRAFT_RECOVERED.getMessage()));

        // Không còn gì chưa lưu: người cuối rời cũng không tạo version
        service.leave(SCORE, "A");
        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());
    }

    /** Máy chủ vừa khởi động lại: nhật ký còn thao tác 1 (sửa thật) và 2 (bản nháp AI) chưa lưu sau version 3. */
    private void restartWithUnsavedAiDraft() throws Exception {
        when(scoreContentService.liveSeqOfCurrent(SCORE)).thenReturn(OptionalLong.of(0));
        when(opRepository.maxSeq(SCORE)).thenReturn(2L);
        when(opRepository.findByScoreIdAndSeqGreaterThanOrderBySeqAsc(eq(SCORE), eq(0L), any(Pageable.class)))
                .thenReturn(List.of(logged(1, "op-1", MEASURE_2_E), logged(2, "op-ai", MEASURE_2_F, true)));
    }

    @Test
    void recoveryHappensOnceAndLaterJoinersAlsoGetTheRestoredScore() throws Exception {
        restartWithUnsavedAiDraft();
        join("A", OWNER, 2);

        // B vào sau, vẫn giữ bản cũ tới seq 2: cũng phải nhận cả bài đã trả về, không có đề xuất thứ hai
        JoinResult second = join("B", GUEST, 2);

        assertThat(second.xml()).contains("<step>D</step>").doesNotContain("<step>F</step>");
        verify(suggestionService, org.mockito.Mockito.times(1))
                .createFromSystem(any(), any(), anyInt(), any(), any(), any());
        verify(messaging, never())
                .convertAndSendToUser(
                        eq(GUEST),
                        eq("/queue/live-errors"),
                        argThat((Object o) -> o instanceof LiveError e
                                && e.code() == CollabErrorCode.LIVE_DRAFT_RECOVERED.getCode()));
    }

    @Test
    void recoverySuggestionExplainsWhatHappened() throws Exception {
        restartWithUnsavedAiDraft();

        join("A", OWNER, -1);

        ArgumentCaptor<String> title = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> description = ArgumentCaptor.forClass(String.class);
        verify(suggestionService)
                .createFromSystem(
                        eq(SCORE),
                        any(),
                        eq(3),
                        eq(SuggestionSource.LIVE_RECOVERY),
                        title.capture(),
                        description.capture());
        assertThat(title.getValue()).contains("bản nháp hợp âm AI");
        assertThat(description.getValue()).contains("thao tác 1–2");
    }

    @Test
    void editsAfterRecoveryAreSavedNormally() throws Exception {
        restartWithUnsavedAiDraft();
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), any()))
                .thenReturn(ScoreSaveResponse.builder().version(4).build());
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));

        // Sửa tiếp trên bản đã trả về (ô 2 là D) với seq hiện tại 3
        service.ops(SCORE, "A", OWNER, edit("op-new", 3, MEASURE_2, MEASURE_2_E));
        service.save(SCORE, "A");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> meta = ArgumentCaptor.forClass(Map.class);
        ArgumentCaptor<byte[]> saved = ArgumentCaptor.forClass(byte[].class);
        verify(scoreEditService).saveLiveSnapshot(eq(SCORE), saved.capture(), eq("\"v3\""), meta.capture());
        assertThat(new String(saved.getValue(), StandardCharsets.UTF_8))
                .contains("<step>E</step>")
                .doesNotContain("<step>F</step>");
        assertThat(meta.getValue()).containsEntry("seqFrom", 4L).containsEntry("seqTo", 4L);
    }

    @Test
    void opsDuringTheReleaseGraceAreStillMarkedAsDraft() throws Exception {
        join("A", OWNER, -1);
        join("B", GUEST, -1);
        service.holdAutosave(SCORE, "A", new HoldRequest(true));
        lock("A", OWNER, new MeasureRef(0, 1));
        for (int i = 0; i < LiveCollabService.HOLD_MAX_MINUTES * 4; i++) {
            clock.now = clock.now.plus(Duration.ofSeconds(15));
            service.presence(SCORE, "A", OWNER, new PresenceRequest(null));
            service.presence(SCORE, "B", GUEST, new PresenceRequest(null));
            service.sweep();
        }

        // Đã hết hạn, đang trong 30 giây chờ gỡ: lệnh gỡ của A vẫn tính là bản nháp
        service.ops(SCORE, "A", OWNER, edit("op-undo", 0, MEASURE_2, MEASURE_2_E));
        service.holdAutosave(SCORE, "A", new HoldRequest(false));
        service.ops(SCORE, "A", OWNER, edit("op-after", 1, MEASURE_2_E, MEASURE_2_F));

        ArgumentCaptor<ScoreLiveOp> rows = ArgumentCaptor.forClass(ScoreLiveOp.class);
        verify(opRepository, org.mockito.Mockito.times(2)).save(rows.capture());
        ObjectMapper mapper = new ObjectMapper();
        assertThat(mapper.readValue(rows.getAllValues().get(0).getPayload(), OpBroadcast.class)
                        .draft())
                .isTrue();
        assertThat(mapper.readValue(rows.getAllValues().get(1).getPayload(), OpBroadcast.class)
                        .draft())
                .isFalse();
    }

    @Test
    void aiDraftThatWasAlreadyRemovedBeforeTheRestartNeedsNoSuggestion() throws Exception {
        when(scoreContentService.liveSeqOfCurrent(SCORE)).thenReturn(OptionalLong.of(0));
        when(opRepository.maxSeq(SCORE)).thenReturn(2L);
        // Nạp bản nháp rồi gỡ: nội dung như version đã lưu
        when(opRepository.findByScoreIdAndSeqGreaterThanOrderBySeqAsc(eq(SCORE), eq(0L), any(Pageable.class)))
                .thenReturn(List.of(logged(1, "op-ai", MEASURE_2_F, true), logged(2, "op-undo", MEASURE_2, true)));

        join("A", OWNER, -1);

        verify(suggestionService, never()).createFromSystem(any(), any(), anyInt(), any(), any(), any());
        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());
    }

    @Test
    void suggestionFailureFallsBackToSavingSoNoWorkIsLost() throws Exception {
        when(scoreContentService.liveSeqOfCurrent(SCORE)).thenReturn(OptionalLong.of(0));
        when(opRepository.maxSeq(SCORE)).thenReturn(1L);
        when(opRepository.findByScoreIdAndSeqGreaterThanOrderBySeqAsc(eq(SCORE), eq(0L), any(Pageable.class)))
                .thenReturn(List.of(logged(1, "op-ai", MEASURE_2_F, true)));
        when(suggestionService.createFromSystem(any(), any(), anyInt(), any(), any(), any()))
                .thenThrow(new RuntimeException("disk full"));
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), any()))
                .thenReturn(ScoreSaveResponse.builder().version(4).build());

        join("A", OWNER, -1);

        verify(scoreEditService).saveLiveSnapshot(eq(SCORE), any(byte[].class), eq("\"v3\""), any());
    }

    @Test
    void nothingIsReplayedWhenTheCurrentVersionIsNotALiveSnapshot() {
        when(opRepository.maxSeq(SCORE)).thenReturn(5L);

        JoinResult result = join("A", OWNER, -1);

        assertThat(result.seq()).isEqualTo(5);
        assertThat(result.xml()).contains("<step>D</step>");
        verify(scoreEditService, never()).saveLiveSnapshot(any(), any(), any(), any());
    }

    // ---------------------------------------------------------------- COL-T02: lệch version thì giữ thành đề xuất

    @Test
    void versionConflictKeepsTheSessionWorkAsASuggestionAndTellsEditors() {
        when(scoreEditService.saveLiveSnapshot(eq(SCORE), any(byte[].class), any(), any()))
                .thenThrow(new AppException(ScoreErrorCode.SCORE_VERSION_CONFLICT));
        join("A", OWNER, -1);
        lock("A", OWNER, new MeasureRef(0, 1));
        service.ops(SCORE, "A", OWNER, edit("op-1", 0, MEASURE_2, MEASURE_2_E));

        service.save(SCORE, "A");

        ArgumentCaptor<byte[]> kept = ArgumentCaptor.forClass(byte[].class);
        verify(suggestionService)
                .createFromSystem(eq(SCORE), kept.capture(), eq(3), eq(SuggestionSource.LIVE_RECOVERY), any(), any());
        assertThat(new String(kept.getValue(), StandardCharsets.UTF_8)).contains("<step>E</step>");
        verify(messaging)
                .convertAndSendToUser(
                        eq(OWNER),
                        eq("/queue/live-errors"),
                        argThat((Object e) -> e instanceof LiveError le
                                && le.code() == CollabErrorCode.LIVE_SAVED_AS_SUGGESTION.getCode()));
        assertThat(service.openScoreIds()).isEmpty();
    }

    private OpRejected lastRejected(String email) {
        ArgumentCaptor<Object> payload = ArgumentCaptor.forClass(Object.class);
        verify(messaging, org.mockito.Mockito.atLeastOnce())
                .convertAndSendToUser(eq(email), eq("/queue/live-rejected"), payload.capture());
        return (OpRejected) payload.getValue();
    }

    private static org.springframework.web.socket.messaging.SessionDisconnectEvent disconnectOf(String sessionId) {
        return new org.springframework.web.socket.messaging.SessionDisconnectEvent(
                "src",
                org.springframework.messaging.support.MessageBuilder.createMessage(
                        new byte[0], new org.springframework.messaging.MessageHeaders(Map.of())),
                sessionId,
                org.springframework.web.socket.CloseStatus.NORMAL);
    }
}
