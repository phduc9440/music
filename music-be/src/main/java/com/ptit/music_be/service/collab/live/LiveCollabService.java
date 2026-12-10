package com.ptit.music_be.service.collab.live;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.OptionalLong;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.event.EventListener;
import org.springframework.data.domain.PageRequest;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.socket.messaging.SessionDisconnectEvent;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ptit.music_be.dto.enums.score.SuggestionSource;
import com.ptit.music_be.dto.response.score.ScoreContent;
import com.ptit.music_be.dto.response.score.ScoreSaveResponse;
import com.ptit.music_be.entity.ScoreLiveOp;
import com.ptit.music_be.event.ScoreAccessChangedEvent;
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
import com.ptit.music_be.service.collab.live.LiveMessages.VersionBroadcast;
import com.ptit.music_be.service.collab.live.MeasureLockManager.Grant;
import com.ptit.music_be.service.collab.live.MeasureLockManager.Key;
import com.ptit.music_be.service.score.ScoreContentService;
import com.ptit.music_be.service.score.ScoreEditService;
import com.ptit.music_be.service.score.SuggestionService;
import com.ptit.music_be.service.score.impl.LiveDocument;
import com.ptit.music_be.service.score.impl.LiveDocument.MeasureEdit;
import com.ptit.music_be.service.score.impl.LiveDocument.Outcome;
import com.ptit.music_be.service.score.impl.LiveDocument.Reason;

import lombok.extern.slf4j.Slf4j;

/**
 * Điều phối đồng chỉnh sửa thời gian thực (mục 4.4): hiện diện, khóa mềm theo ô, đồng bộ thao tác và gom thao tác thành
 * version. Server là nơi quyết định duy nhất; không dùng CRDT vì MusicXML có ràng buộc giữa các phần tử (tổng trường độ
 * của ô, dấu nối qua ô, chùm ba) mà trộn tự động có thể làm sai.
 *
 * <p>Vòng đời một phiên: người sửa đầu tiên {@link #join vào} thì nạp MusicXML hiện hành vào {@link LiveDocument}; mỗi
 * thao tác hợp lệ được cấp seq, ghi {@code score_live_ops} và phát cho cả phiên; khi yên {@value #IDLE_SAVE_SECONDS} giây
 * (trừ lúc có người đang {@link #holdAutosave giữ} vì còn bản nháp chưa duyệt), khi người cuối rời hoặc khi có người bấm
 * Lưu thì lưu thành version mới qua
 * {@link ScoreEditService#saveLiveSnapshot}. Trong lúc có phiên, mọi đường lưu khác bị chặn (3122).
 */
@Service
@Slf4j
public class LiveCollabService {

    static final int IDLE_SAVE_SECONDS = 30;
    /** Giữ không cho lưu (bản nháp hợp âm AI) tối đa chừng này phút, để một tab bỏ quên không chặn cả phiên mãi. */
    static final int HOLD_MAX_MINUTES = 15;
    /**
     * Hết hạn giữ rồi vẫn chặn lưu thêm chừng này giây, chờ web người giữ gỡ hợp âm AI và báo nhả; không thì lần quét đó
     * (hoặc người khác bấm Lưu ngay) sẽ lưu luôn bản nháp chưa duyệt.
     */
    static final int HOLD_RELEASE_GRACE_SECONDS = 30;

    static final int MAX_OPS_PER_SECOND = 20;
    static final int MAX_MEASURE_OP_BYTES = 256 * 1024;
    static final int MAX_STRUCTURAL_BYTES = 1024 * 1024;
    static final int MAX_LOCK_KEYS = 64;
    /** Số thao tác tối đa phát lại cho client kết nối lại; nhiều hơn thì bắt tải lại cả bài. */
    static final int MAX_REPLAY = 1000;

    /** Một phiên đang mở: tài liệu, lần sửa gần nhất và những người đã sửa (mới nhất cuối). */
    private static final class Live {
        final LiveDocument document;
        volatile Instant lastOpAt;
        final Map<String, String> editors = Collections.synchronizedMap(new LinkedHashMap<>());
        /** Vừa phát lại thao tác chưa lưu từ nhật ký: lưu thành version ngay khi có người vào (đã biết lưu bằng quyền ai). */
        final AtomicBoolean needsSnapshot = new AtomicBoolean(false);
        /**
         * Thao tác chưa lưu vừa phát lại có thao tác của bản nháp hợp âm AI chưa duyệt: khi có người vào thì giữ chúng
         * thành đề xuất và trả bản nhạc về version đã lưu, thay vì lưu thành version.
         */
        final AtomicBoolean needsDraftRecovery = new AtomicBoolean(false);
        /**
         * Tab đang giữ (sessionId → lúc bắt đầu giữ): đang xem bản nháp hợp âm AI, chỉ thành version khi chính người đó
         * bấm Lưu nên không tự lưu khi yên và người khác không bấm Lưu được. Tab rời phiên / mất nhịp tim thì tự nhả; chặn
         * người khác quá {@value #HOLD_MAX_MINUTES} phút thì bị bỏ (xem {@link LiveCollabService#sweep}).
         */
        final Map<String, Instant> autosaveHolds = new ConcurrentHashMap<>();
        /**
         * Tab vừa hết hạn giữ (sessionId → hạn chót): bản nháp không còn tính là mở (người khác mở được bản nháp mới khi
         * nó gỡ xong), nhưng tới hạn chót vẫn chặn lưu để web kịp gỡ hợp âm AI. Web báo nhả thì bỏ ngay.
         */
        final Map<String, Instant> releasingHolds = new ConcurrentHashMap<>();

        /** Các tab đang chặn lưu: đang giữ, hoặc vừa hết hạn mà chưa gỡ xong (bỏ những tab đã quá hạn chót). */
        Set<String> activeHolds(Instant now) {
            releasingHolds.values().removeIf(deadline -> !now.isBefore(deadline));
            Set<String> active = new java.util.HashSet<>(autosaveHolds.keySet());
            active.addAll(releasingHolds.keySet());
            return active;
        }

        /** Nhả hẳn (web báo nhả, tab rời phiên); true nếu tab này đang giữ bản nháp mở. */
        boolean release(String sessionId) {
            releasingHolds.remove(sessionId);
            return autosaveHolds.remove(sessionId) != null;
        }

        /** Chuyển các lần giữ đã quá hạn sang chờ gỡ; trả về sessionId của các tab bị chuyển. */
        List<String> expireHolds(Instant now) {
            List<String> expired = new ArrayList<>();
            autosaveHolds.forEach((sessionId, since) -> {
                if (Duration.between(since, now).toMinutes() >= HOLD_MAX_MINUTES
                        && autosaveHolds.remove(sessionId, since)) {
                    releasingHolds.put(sessionId, now.plusSeconds(HOLD_RELEASE_GRACE_SECONDS));
                    expired.add(sessionId);
                }
            });
            return expired;
        }
        /** Lỗi của lần lưu gần nhất (null nếu lần đó lưu được): báo lại cho người bấm Lưu thay vì im lặng. */
        volatile AppException lastSaveError;

        Live(LiveDocument document, Instant now) {
            this.document = document;
            this.lastOpAt = now;
        }

        void touchEditor(String email, String name) {
            editors.remove(email);
            editors.put(email, name);
        }

        /** Email người sửa, người mới nhất trước: người này gần như chắc chắn còn quyền lưu. */
        List<String> emailsNewestFirst() {
            synchronized (editors) {
                List<String> emails = new ArrayList<>(editors.keySet());
                Collections.reverse(emails);
                return emails;
            }
        }

        List<String> names() {
            synchronized (editors) {
                return new ArrayList<>(editors.values());
            }
        }
    }

    private final LiveSessionRegistry registry;
    private final MeasureLockManager locks;
    private final LiveAccess access;
    private final LiveSecurity security;
    private final ScoreContentService scoreContentService;
    private final ScoreEditService scoreEditService;
    private final ScoreLiveOpRepository opRepository;
    private final SuggestionService suggestionService;
    private final SimpMessagingTemplate messaging;
    private final ObjectMapper json;
    private final Clock clock;

    private final Map<String, Live> lives = new ConcurrentHashMap<>();

    @Autowired
    public LiveCollabService(
            LiveSessionRegistry registry,
            MeasureLockManager locks,
            LiveAccess access,
            LiveSecurity security,
            ScoreContentService scoreContentService,
            ScoreEditService scoreEditService,
            ScoreLiveOpRepository opRepository,
            SuggestionService suggestionService,
            SimpMessagingTemplate messaging,
            ObjectMapper json) {
        this(
                registry,
                locks,
                access,
                security,
                scoreContentService,
                scoreEditService,
                opRepository,
                suggestionService,
                messaging,
                json,
                Clock.systemUTC());
    }

    /** Cho kiểm thử: đồng hồ giả để thử hết hạn nhịp tim, khóa và lưu khi yên. */
    LiveCollabService(
            LiveSessionRegistry registry,
            MeasureLockManager locks,
            LiveAccess access,
            LiveSecurity security,
            ScoreContentService scoreContentService,
            ScoreEditService scoreEditService,
            ScoreLiveOpRepository opRepository,
            SuggestionService suggestionService,
            SimpMessagingTemplate messaging,
            ObjectMapper json,
            Clock clock) {
        this.registry = registry;
        this.locks = locks;
        this.access = access;
        this.security = security;
        this.scoreContentService = scoreContentService;
        this.scoreEditService = scoreEditService;
        this.opRepository = opRepository;
        this.suggestionService = suggestionService;
        this.messaging = messaging;
        this.json = json;
        this.clock = clock;
    }

    // ---------------------------------------------------------------- vào, rời, hiện diện

    /**
     * Vào phiên để sửa (hoặc vào lại sau khi mất mạng). Trả lời riêng người vào: cả bài nếu họ chưa có seq hợp lệ, hoặc
     * các thao tác còn thiếu.
     *
     * @throws AppException UNAUTHORIZED (1002) nếu không có quyền sửa; LIVE_COLLAB_NOT_AVAILABLE (3123) nếu gói không
     *     cho; LIVE_SESSION_FULL (3121) khi đã đủ người sửa (người vào bị từ chối, không có quyền sửa)
     */
    public void join(String scoreId, String sessionId, String email, JoinRequest request) {
        Access who = access.resolve(email, scoreId);
        if (!who.canEdit()) {
            throw new AppException(AccountErrorCode.UNAUTHORIZED);
        }
        access.requireCollab(who);
        Instant now = clock.instant();
        LiveSessionRegistry.Joined joined = registry.upsert(
                scoreId, sessionId, email, who.memberId(), who.memberName(), true, request.selection(), now);
        if (joined.fullDenied()) {
            // Không giữ chỗ người xem trong phiên sửa: rời hẳn để không chiếm màu và danh sách
            registry.remove(scoreId, sessionId);
            throw new AppException(CollabErrorCode.LIVE_SESSION_FULL);
        }
        registry.setAvatar(scoreId, sessionId, who.avatarUrl());
        Live live;
        try {
            live = open(scoreId, email);
        } catch (RuntimeException e) {
            registry.remove(scoreId, sessionId);
            throw e;
        }
        live.touchEditor(email, who.memberName());
        if (live.needsDraftRecovery.compareAndSet(true, false)) {
            recoverDraft(scoreId, live, email);
        }
        if (live.needsSnapshot.compareAndSet(true, false)) {
            flush(scoreId, false);
        }
        broadcastPresence(scoreId);
        replyToUser(email, "/queue/live-join", joinResult(scoreId, sessionId, live, request.lastSeq()));
    }

    /** Nhịp tim và vùng chọn. Chỉ phát lại danh sách người khi vùng chọn đổi. */
    public void presence(String scoreId, String sessionId, String email, PresenceRequest request) {
        LiveParticipant participant = requireEditor(scoreId, sessionId);
        Instant now = clock.instant();
        boolean changed = !java.util.Objects.equals(participant.selection, request.selection());
        registry.upsert(
                scoreId, sessionId, email, participant.memberId(), participant.name(), true, request.selection(), now);
        locks.renew(scoreId, sessionId, now);
        if (changed) {
            broadcastPresence(scoreId);
        }
    }

    /** Rời phiên theo ý người dùng (đóng Editor, tắt chế độ cộng tác). */
    public void leave(String scoreId, String sessionId) {
        LiveParticipant participant = registry.remove(scoreId, sessionId);
        if (participant != null) {
            afterRemoved(scoreId, participant);
        }
    }

    /**
     * Quyền chia sẻ của một người vừa đổi (C-05): đưa họ ra khỏi phiên, nhả khóa và báo qua live-errors để web tải lại
     * trang với quyền mới (hạ xuống Xem thì thành chỉ xem, được nâng quyền thì vào lại phiên). Chạy sau khi giao dịch đổi
     * quyền đã ghi xong.
     */
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public void onAccessChanged(ScoreAccessChangedEvent event) {
        List<LiveParticipant> affected = registry.participants(event.scoreId()).stream()
                .filter(p -> event.memberId().equals(p.memberId()))
                .toList();
        for (LiveParticipant participant : affected) {
            LiveParticipant removed = registry.remove(event.scoreId(), participant.sessionId());
            if (removed != null) {
                afterRemoved(event.scoreId(), removed);
            }
        }
        if (!affected.isEmpty()) {
            CollabErrorCode code = CollabErrorCode.LIVE_ACCESS_CHANGED;
            replyToUser(
                    affected.getFirst().email(),
                    "/queue/live-errors",
                    new LiveError(code.getCode(), code.getMessage()));
        }
    }

    /** Mất kết nối WebSocket: bỏ người này khỏi mọi phiên, nhả khóa. */
    @EventListener
    public void onDisconnect(SessionDisconnectEvent event) {
        for (LiveSessionRegistry.Removed removed : registry.removeSession(event.getSessionId())) {
            afterRemoved(removed.scoreId(), removed.participant());
        }
    }

    // ---------------------------------------------------------------- khóa

    public void lock(String scoreId, String sessionId, String email, LockRequest request) {
        requireEditor(scoreId, sessionId);
        Live live = lives.get(scoreId);
        if (live == null) {
            throw new AppException(CollabErrorCode.LIVE_OP_INVALID);
        }
        List<Key> keys = keysOf(live, request.measures());
        Instant now = clock.instant();
        if (request.release()) {
            boolean changed = locks.release(scoreId, sessionId, keys, request.whole());
            replyToUser(email, "/queue/live-locks", new LockResult(scoreId, sessionId, true, true, null, null));
            if (changed) {
                broadcastLocks(scoreId);
            }
            return;
        }
        Grant grant = locks.acquire(scoreId, sessionId, keys, request.whole(), now);
        String heldByName = null;
        if (!grant.granted()) {
            LiveParticipant holder = registry.find(scoreId, grant.heldBy());
            heldByName = holder == null ? null : holder.name();
        }
        replyToUser(
                email,
                "/queue/live-locks",
                new LockResult(scoreId, sessionId, grant.granted(), false, grant.heldBy(), heldByName));
        if (grant.granted()) {
            broadcastLocks(scoreId);
        }
    }

    // ---------------------------------------------------------------- thao tác

    /**
     * Nhận một gói thao tác. Hợp lệ thì cấp seq, ghi nhật ký và phát cho cả phiên; không thì gửi riêng người gửi
     * {@code live-rejected} kèm nội dung hiện tại của các ô để họ tải lại.
     */
    public void ops(String scoreId, String sessionId, String email, OpsRequest request) {
        LiveParticipant participant = requireEditor(scoreId, sessionId);
        validate(request);
        Instant now = clock.instant();
        if (!participant.allowOp(now, MAX_OPS_PER_SECOND)) {
            throw new AppException(CollabErrorCode.LIVE_RATE_LIMITED);
        }
        Live live = lives.get(scoreId);
        if (live == null) {
            sendRejected(email, scoreId, request.opId(), "STALE", 0, List.of(), null);
            return;
        }

        boolean structural = request.structural() != null;
        List<Key> keys = structural
                ? List.of()
                : request.measures().stream()
                        .map(m -> new Key(m.partIndex(), m.measureIndex()))
                        .toList();
        if (!locks.holds(scoreId, sessionId, keys, structural, now)) {
            sendRejected(
                    email,
                    scoreId,
                    request.opId(),
                    "LOCK_REQUIRED",
                    live.document.seq(),
                    currentOf(live, request),
                    null);
            return;
        }

        synchronized (live.document.lock()) {
            Outcome outcome = structural
                    ? live.document.applyStructural(
                            request.opId(),
                            request.baseSeq(),
                            request.structural().afterXml())
                    : live.document.applyMeasures(request.opId(), editsOf(request.measures()));
            if (outcome.duplicate()) {
                return;
            }
            if (!outcome.applied()) {
                sendRejected(
                        email,
                        scoreId,
                        request.opId(),
                        outcome.reason().name(),
                        outcome.seq(),
                        toMessages(outcome.measures()),
                        outcome.reason() == Reason.STALE ? live.document.fullXml() : null);
                return;
            }
            OpBroadcast broadcast = new OpBroadcast(
                    scoreId,
                    outcome.seq(),
                    request.opId(),
                    sessionId,
                    participant.memberId(),
                    toMessages(outcome.measures()),
                    outcome.structuralXml(),
                    outcome.structuralXml() == null ? null : live.document.hashes(),
                    live.autosaveHolds.containsKey(sessionId) || live.releasingHolds.containsKey(sessionId));
            persist(broadcast, participant.memberId(), now);
            live.lastOpAt = now;
            live.touchEditor(email, participant.name());
            locks.renew(scoreId, sessionId, now);
            messaging.convertAndSend(topic(scoreId, "ops"), broadcast);
        }
    }

    /**
     * Giữ ({@code hold = true}) hoặc nhả việc tự lưu khi yên của phiên. Web giữ trong lúc người dùng xem bản nháp hợp âm
     * AI (nghe thử, đổi phương án...) để bản nháp không tự thành version trước khi họ bấm Lưu. Mỗi phiên chỉ một người
     * giữ: hai bản nháp cùng lúc thì người nào lưu cũng lưu luôn hợp âm chưa duyệt của người kia.
     *
     * @throws AppException LIVE_DRAFT_BUSY (3125) nếu người khác đang giữ
     */
    public void holdAutosave(String scoreId, String sessionId, HoldRequest request) {
        requireEditor(scoreId, sessionId);
        Live live = lives.get(scoreId);
        if (live == null) {
            return;
        }
        if (request.hold()) {
            synchronized (live.autosaveHolds) {
                if (live.activeHolds(clock.instant()).stream().anyMatch(holder -> !holder.equals(sessionId))) {
                    throw new AppException(CollabErrorCode.LIVE_DRAFT_BUSY);
                }
                live.autosaveHolds.putIfAbsent(sessionId, clock.instant());
            }
        } else if (!live.release(sessionId)) {
            return;
        }
        broadcastPresence(scoreId);
    }

    /**
     * Lưu ngay thành version (người dùng bấm Lưu).
     *
     * @throws AppException LIVE_DRAFT_PENDING (3129) nếu người khác trong phiên đang xem bản nháp hợp âm AI: lưu lúc này
     *     sẽ lưu luôn các hợp âm họ chưa duyệt
     */
    public void save(String scoreId, String sessionId) {
        requireEditor(scoreId, sessionId);
        Live held = lives.get(scoreId);
        if (held != null && held.activeHolds(clock.instant()).stream().anyMatch(holder -> !holder.equals(sessionId))) {
            throw new AppException(CollabErrorCode.LIVE_DRAFT_PENDING);
        }
        flush(scoreId, false);
        // Không lưu được (hết dung lượng, bản nhạc đang được số hóa lại...): ném lại để người bấm Lưu nhận lỗi qua
        // /user/queue/live-errors, không đứng mãi ở "Đang lưu thành phiên bản mới"
        Live live = lives.get(scoreId);
        if (live != null && live.document.hasUnsaved() && live.lastSaveError != null) {
            throw live.lastSaveError;
        }
    }

    // ---------------------------------------------------------------- việc nền

    /**
     * Gọi định kỳ: bỏ người quá hạn nhịp tim, bỏ khóa hết hạn, lưu các phiên đã yên đủ lâu và dọn phiên mồ côi (không còn
     * ai sửa nhưng lần lưu cuối đã lỗi).
     */
    public void sweep() {
        Instant now = clock.instant();
        for (LiveSessionRegistry.Removed removed : registry.expire(now)) {
            afterRemoved(removed.scoreId(), removed.participant());
        }
        for (String scoreId : locks.expire(now)) {
            broadcastLocks(scoreId);
        }
        for (Map.Entry<String, Live> entry : lives.entrySet()) {
            String scoreId = entry.getKey();
            Live live = entry.getValue();
            expireDraftHolds(scoreId, live, now);
            if (registry.editorCount(scoreId) == 0) {
                flush(scoreId, true);
            } else if (live.document.hasUnsaved()
                    && live.activeHolds(now).isEmpty()
                    && Duration.between(live.lastOpAt, now).getSeconds() >= IDLE_SAVE_SECONDS) {
                flush(scoreId, false);
            }
        }
    }

    /**
     * Bản nháp hợp âm AI chỉ chặn người khác tối đa {@value #HOLD_MAX_MINUTES} phút, tính từ lúc trong phiên có người
     * khác (ngồi một mình thì không chặn ai, cứ giữ). Quá hạn: báo riêng người giữ (web gỡ bản nháp, gợi ý vẫn mở, rồi
     * báo nhả) và báo lại danh sách người. Trong {@value #HOLD_RELEASE_GRACE_SECONDS} giây chờ gỡ vẫn chặn lưu; khóa ô
     * của người giữ không bị nhả nên không ai chen vào ô có hợp âm AI trước khi gỡ.
     */
    private void expireDraftHolds(String scoreId, Live live, Instant now) {
        if (live.autosaveHolds.isEmpty()) {
            return;
        }
        if (registry.editorCount(scoreId) <= 1) {
            live.autosaveHolds.replaceAll((sessionId, since) -> now);
            return;
        }
        List<String> expired = live.expireHolds(now);
        if (expired.isEmpty()) {
            return;
        }
        CollabErrorCode code = CollabErrorCode.LIVE_DRAFT_EXPIRED;
        for (String sessionId : expired) {
            LiveParticipant holder = registry.find(scoreId, sessionId);
            if (holder != null) {
                replyToUser(holder.email(), "/queue/live-errors", new LiveError(code.getCode(), code.getMessage()));
            }
        }
        broadcastPresence(scoreId);
    }

    /** Xóa nhật ký thao tác cũ hơn 7 ngày. */
    public int purgeOldOps() {
        return opRepository.deleteCreatedBefore(LocalDateTime.now().minusDays(7));
    }

    // ---------------------------------------------------------------- nội bộ

    private Live open(String scoreId, String email) {
        Live existing = lives.get(scoreId);
        if (existing != null) {
            return existing;
        }
        // Đọc ngoài computeIfAbsent: không giữ khóa bảng băm trong lúc truy cập DB và đĩa
        ScoreContent content = security.runAs(email, () -> scoreContentService.getMusicXml(scoreId));
        long lastLogged = opRepository.maxSeq(scoreId);
        // Version hiện hành do phiên trước lưu tới seqTo mà nhật ký còn thao tác sau đó: máy chủ đã dừng trước lần lưu
        // kế
        OptionalLong savedTo = scoreContentService.liveSeqOfCurrent(scoreId);
        boolean unsavedOps = savedTo.isPresent() && savedTo.getAsLong() < lastLogged;
        LiveDocument document =
                LiveDocument.open(content.bytes(), content.version(), unsavedOps ? savedTo.getAsLong() : lastLogged);
        Live created = new Live(document, clock.instant());
        if (unsavedOps) {
            boolean draftOps = replay(scoreId, document, lastLogged);
            if (document.hasUnsaved()) {
                // Nội dung như version đã lưu (nạp rồi gỡ bản nháp...) thì lần lưu đó tự bỏ qua, không tạo version
                if (draftOps && !document.matchesSaved()) {
                    created.needsDraftRecovery.set(true);
                } else {
                    created.needsSnapshot.set(true);
                }
            }
        }
        Live winner = lives.putIfAbsent(scoreId, created);
        registry.markActive(scoreId);
        return winner != null ? winner : created;
    }

    /**
     * Phát lại các thao tác đã được chấp nhận nhưng chưa nằm trong version đã lưu (máy chủ dừng giữa hai lần lưu), theo
     * đúng thứ tự seq. Gặp thao tác thiếu hoặc không áp được thì dừng ở thao tác trước đó và ghi log; seq vẫn được đẩy tới
     * {@code lastLogged} để không dùng lại seq cũ.
     */
    private boolean replay(String scoreId, LiveDocument document, long lastLogged) {
        long from = document.seq();
        String stopReason = null;
        boolean draftOps = false;
        while (stopReason == null && document.seq() < lastLogged) {
            List<ScoreLiveOp> batch = opRepository.findByScoreIdAndSeqGreaterThanOrderBySeqAsc(
                    scoreId, document.seq(), PageRequest.of(0, MAX_REPLAY));
            if (batch.isEmpty()) {
                stopReason = "nhật ký hết trước seq " + lastLogged;
                break;
            }
            for (ScoreLiveOp row : batch) {
                OpBroadcast op;
                try {
                    op = readOp(row);
                } catch (IllegalStateException e) {
                    stopReason = e.getMessage();
                    break;
                }
                boolean applied = op.structuralXml() != null
                        ? document.replayStructural(row.getSeq(), op.opId(), op.structuralXml())
                        : document.replayMeasures(row.getSeq(), op.opId(), toDocument(op.measures()));
                if (!applied) {
                    stopReason = "không áp được thao tác " + row.getSeq();
                    break;
                }
                draftOps |= op.draft();
            }
        }
        long reached = document.seq();
        document.finishReplay(lastLogged);
        if (stopReason == null) {
            log.info("Phiên cộng tác {}: phát lại thao tác {}–{} chưa lưu", scoreId, from + 1, reached);
        } else {
            log.error(
                    "Phiên cộng tác {}: phát lại dừng ở {} (cần tới {}): {}", scoreId, reached, lastLogged, stopReason);
        }
        return draftOps;
    }

    /**
     * Máy chủ dừng khi còn bản nháp hợp âm AI chưa duyệt (cờ giữ chỉ nằm trong bộ nhớ nên đã mất): giữ mọi thay đổi chưa
     * lưu thành một đề xuất (không mất sửa đổi thật nào, cũng không lưu hợp âm AI chưa duyệt), trả bản nhạc của phiên về
     * version đã lưu và báo người vào. Không tạo được đề xuất thì lưu như thường để không mất thay đổi.
     */
    private void recoverDraft(String scoreId, Live live, String email) {
        LiveDocument doc = live.document;
        synchronized (doc.lock()) {
            long seqFrom = doc.firstUnsavedSeq();
            long seqTo = doc.seq();
            try {
                suggestionService.createFromSystem(
                        scoreId,
                        doc.toBytes(),
                        doc.baseVersion(),
                        SuggestionSource.LIVE_RECOVERY,
                        "Thay đổi chưa lưu của phiên cùng sửa (có bản nháp hợp âm AI)",
                        "Máy chủ khởi động lại khi phiên cùng sửa còn bản nháp hợp âm AI chưa duyệt (thao tác "
                                + seqFrom
                                + "–" + seqTo + "). Các thay đổi chưa lưu được giữ ở đây thay vì tự lưu; chấp nhận đề"
                                + " xuất để lấy lại chúng.");
            } catch (RuntimeException e) {
                log.error(
                        "Không giữ được bản nháp của phiên cộng tác {} thành đề xuất, lưu như thường: {}",
                        scoreId,
                        e.getMessage());
                live.needsSnapshot.set(true);
                return;
            }
            doc.discardUnsaved();
        }
        log.info("Phiên cộng tác {}: thay đổi chưa lưu có bản nháp hợp âm AI, đã giữ thành đề xuất", scoreId);
        CollabErrorCode code = CollabErrorCode.LIVE_DRAFT_RECOVERED;
        replyToUser(email, "/queue/live-errors", new LiveError(code.getCode(), code.getMessage()));
    }

    private static List<LiveDocument.MeasureXml> toDocument(List<LiveMessages.MeasureXml> measures) {
        if (measures == null) {
            return List.of();
        }
        return measures.stream()
                .map(m -> new LiveDocument.MeasureXml(m.partIndex(), m.measureIndex(), m.xml(), m.hash()))
                .toList();
    }

    /**
     * Phiên không lưu được vì bản nhạc đã có version mới ngoài phiên: giữ nội dung của phiên thành một đề xuất hệ thống
     * (dựa trên version phiên đã mở) để chủ bản nhạc xem và chấp nhận, rồi báo từng người đã sửa.
     */
    private void preserveAsSuggestion(String scoreId, Live live, byte[] bytes, long seqFrom, long seqTo) {
        List<String> names = live.names();
        String description = "Phiên cùng sửa của " + String.join(", ", names)
                + " không lưu được vì bản nhạc đã có phiên bản mới ngoài phiên (thao tác " + seqFrom + "–" + seqTo
                + "). Chấp nhận đề xuất để lấy lại các thay đổi này.";
        try {
            suggestionService.createFromSystem(
                    scoreId,
                    bytes,
                    live.document.baseVersion(),
                    SuggestionSource.LIVE_RECOVERY,
                    "Thay đổi chưa lưu của phiên cùng sửa",
                    description);
        } catch (RuntimeException e) {
            log.error("Không giữ được thay đổi của phiên cộng tác {} thành đề xuất: {}", scoreId, e.getMessage());
            return;
        }
        LiveError notice = new LiveError(
                CollabErrorCode.LIVE_SAVED_AS_SUGGESTION.getCode(),
                CollabErrorCode.LIVE_SAVED_AS_SUGGESTION.getMessage());
        for (String email : live.emailsNewestFirst()) {
            replyToUser(email, "/queue/live-errors", notice);
        }
    }

    private JoinResult joinResult(String scoreId, String sessionId, Live live, long lastSeq) {
        LiveDocument doc = live.document;
        synchronized (doc.lock()) {
            long seq = doc.seq();
            boolean replayable = lastSeq >= doc.startSeq() && lastSeq <= seq && seq - lastSeq <= MAX_REPLAY;
            if (!replayable) {
                return fullJoinResult(scoreId, sessionId, doc, seq);
            }
            List<OpBroadcast> missing = new ArrayList<>();
            if (seq > lastSeq) {
                for (ScoreLiveOp op : opRepository.findByScoreIdAndSeqGreaterThanOrderBySeqAsc(
                        scoreId, lastSeq, PageRequest.of(0, MAX_REPLAY + 1))) {
                    missing.add(readOp(op));
                }
                if (missing.size() != seq - lastSeq || missing.stream().anyMatch(op -> op.structuralXml() != null)) {
                    // Nhật ký thiếu (ghi lỗi) hoặc có thao tác cấu trúc (không kèm mã băm): gửi cả bài
                    return fullJoinResult(scoreId, sessionId, doc, seq);
                }
            }
            return new JoinResult(scoreId, sessionId, true, seq, doc.baseVersion(), null, null, missing);
        }
    }

    private static JoinResult fullJoinResult(String scoreId, String sessionId, LiveDocument doc, long seq) {
        return new JoinResult(scoreId, sessionId, true, seq, doc.baseVersion(), doc.fullXml(), doc.hashes(), List.of());
    }

    private LiveParticipant requireEditor(String scoreId, String sessionId) {
        LiveParticipant participant = registry.find(scoreId, sessionId);
        if (participant == null || !participant.editing()) {
            throw new AppException(AccountErrorCode.UNAUTHORIZED);
        }
        return participant;
    }

    private void afterRemoved(String scoreId, LiveParticipant participant) {
        Live live = lives.get(scoreId);
        if (live != null) {
            live.release(participant.sessionId());
        }
        if (locks.releaseAll(scoreId, participant.sessionId())) {
            broadcastLocks(scoreId);
        }
        broadcastPresence(scoreId);
        if (registry.editorCount(scoreId) == 0) {
            flush(scoreId, true);
        }
    }

    /**
     * Lưu các thao tác chưa lưu thành version mới; {@code close} thì đóng phiên nếu đã lưu xong và không còn ai sửa. Thử
     * lần lượt từng người đã sửa (người mới nhất trước) vì quyền sửa của một người có thể vừa bị thu hồi.
     */
    void flush(String scoreId, boolean close) {
        Live live = lives.get(scoreId);
        if (live == null) {
            return;
        }
        LiveDocument doc = live.document;
        synchronized (doc.lock()) {
            if (doc.hasUnsaved() && !saveSnapshot(scoreId, live)) {
                return;
            }
            if (close && registry.editorCount(scoreId) == 0) {
                lives.remove(scoreId);
                registry.markIdle(scoreId);
                locks.clear(scoreId);
                messaging.convertAndSend(
                        topic(scoreId, "version"), new VersionBroadcast(scoreId, doc.baseVersion(), doc.seq(), true));
            }
        }
    }

    /** Lưu; trả true nếu đã lưu. Gọi khi đang giữ khóa của tài liệu. */
    private boolean saveSnapshot(String scoreId, Live live) {
        LiveDocument doc = live.document;
        long seqTo = doc.seq();
        if (doc.matchesSaved()) {
            // Thao tác rồi hoàn tác (nạp rồi bỏ hợp âm AI...): nội dung như version hiện hành, không tạo version trùng.
            // Vẫn phát version (số cũ) để client bỏ trạng thái "chưa lưu" và người bấm Lưu không phải chờ.
            doc.markUnchanged(seqTo);
            live.lastSaveError = null;
            messaging.convertAndSend(
                    topic(scoreId, "version"), new VersionBroadcast(scoreId, doc.baseVersion(), seqTo, false));
            return true;
        }
        byte[] bytes = doc.toBytes();
        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("source", "LIVE");
        meta.put("editors", live.names());
        meta.put("seqFrom", doc.firstUnsavedSeq());
        meta.put("seqTo", seqTo);
        String ifMatch = "\"v" + doc.baseVersion() + "\"";
        for (String email : live.emailsNewestFirst()) {
            try {
                ScoreSaveResponse saved =
                        security.runAs(email, () -> scoreEditService.saveLiveSnapshot(scoreId, bytes, ifMatch, meta));
                doc.markSaved(seqTo, saved.getVersion());
                live.lastSaveError = null;
                messaging.convertAndSend(
                        topic(scoreId, "version"), new VersionBroadcast(scoreId, saved.getVersion(), seqTo, false));
                return true;
            } catch (AppException e) {
                if (e.getErrorCode() == ScoreErrorCode.SCORE_VERSION_CONFLICT) {
                    // Có version mới ngoài phiên: không còn lưu chồng lên được. Đóng phiên để mọi người tải lại.
                    log.error("Phiên cộng tác {} lệch version, giữ thay đổi thành đề xuất và đóng phiên", scoreId);
                    preserveAsSuggestion(scoreId, live, bytes, doc.firstUnsavedSeq(), seqTo);
                    lives.remove(scoreId);
                    registry.markIdle(scoreId);
                    locks.clear(scoreId);
                    messaging.convertAndSend(
                            topic(scoreId, "version"), new VersionBroadcast(scoreId, doc.baseVersion(), seqTo, true));
                    return false;
                }
                log.warn("Không lưu được phiên cộng tác {} bằng quyền của {}: {}", scoreId, email, e.getMessage());
                live.lastSaveError = e;
            }
        }
        return false;
    }

    private void validate(OpsRequest request) {
        boolean hasMeasures = request.measures() != null && !request.measures().isEmpty();
        boolean hasStructural =
                request.structural() != null && request.structural().afterXml() != null;
        if (request.opId() == null
                || request.opId().isBlank()
                || request.opId().length() > 36
                || hasMeasures == hasStructural) {
            throw new AppException(CollabErrorCode.LIVE_OP_INVALID);
        }
        if (hasStructural) {
            if (request.structural().afterXml().length() > MAX_STRUCTURAL_BYTES) {
                throw new AppException(CollabErrorCode.LIVE_OP_INVALID);
            }
            return;
        }
        int total = 0;
        for (MeasureChange change : request.measures()) {
            if (change == null || change.afterXml() == null || change.beforeHash() == null) {
                throw new AppException(CollabErrorCode.LIVE_OP_INVALID);
            }
            total += change.afterXml().length();
        }
        if (total > MAX_MEASURE_OP_BYTES || request.measures().size() > MAX_LOCK_KEYS) {
            throw new AppException(CollabErrorCode.LIVE_OP_INVALID);
        }
    }

    private List<Key> keysOf(Live live, List<MeasureRef> refs) {
        List<Integer> shape = live.document.shape();
        List<Key> keys = new ArrayList<>();
        if (refs == null) {
            return keys;
        }
        if (refs.size() > MAX_LOCK_KEYS) {
            throw new AppException(CollabErrorCode.LIVE_OP_INVALID);
        }
        for (MeasureRef ref : refs) {
            if (ref.partIndex() < 0
                    || ref.partIndex() >= shape.size()
                    || ref.measureIndex() < 0
                    || ref.measureIndex() >= shape.get(ref.partIndex())) {
                throw new AppException(CollabErrorCode.LIVE_OP_INVALID);
            }
            keys.add(new Key(ref.partIndex(), ref.measureIndex()));
        }
        return keys;
    }

    private static List<MeasureEdit> editsOf(List<MeasureChange> changes) {
        return changes.stream()
                .map(c -> new MeasureEdit(c.partIndex(), c.measureIndex(), c.beforeHash(), c.afterXml()))
                .toList();
    }

    private static List<LiveMessages.MeasureXml> toMessages(List<LiveDocument.MeasureXml> measures) {
        return measures.stream()
                .map(m -> new LiveMessages.MeasureXml(m.partIndex(), m.measureIndex(), m.xml(), m.hash()))
                .toList();
    }

    /** Nội dung hiện tại của các ô trong gói bị từ chối vì thiếu khóa, để người gửi tải lại. */
    private static List<LiveMessages.MeasureXml> currentOf(Live live, OpsRequest request) {
        if (request.measures() == null) {
            return List.of();
        }
        List<LiveMessages.MeasureXml> current = new ArrayList<>();
        for (MeasureChange change : request.measures()) {
            LiveDocument.MeasureXml measure = live.document.measure(change.partIndex(), change.measureIndex());
            if (measure != null) {
                current.add(new LiveMessages.MeasureXml(
                        measure.partIndex(), measure.measureIndex(), measure.xml(), measure.hash()));
            }
        }
        return current;
    }

    private void persist(OpBroadcast broadcast, String memberId, Instant now) {
        try {
            opRepository.save(ScoreLiveOp.builder()
                    .scoreId(broadcast.scoreId())
                    .seq(broadcast.seq())
                    .opId(broadcast.opId())
                    .memberId(memberId)
                    .payload(json.writeValueAsString(broadcast))
                    .createdAt(LocalDateTime.now(clock))
                    .build());
        } catch (JsonProcessingException | RuntimeException e) {
            // Tài liệu trong bộ nhớ vẫn đúng; chỉ mất khả năng phát lại thao tác này cho client kết nối lại
            log.warn("Không ghi được thao tác {} của bản {}: {}", broadcast.seq(), broadcast.scoreId(), e.getMessage());
        }
    }

    private OpBroadcast readOp(ScoreLiveOp op) {
        try {
            return json.readValue(op.getPayload(), OpBroadcast.class);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Thao tác %d của bản %s hỏng".formatted(op.getSeq(), op.getScoreId()), e);
        }
    }

    private void sendRejected(
            String email,
            String scoreId,
            String opId,
            String reason,
            long seq,
            List<LiveMessages.MeasureXml> measures,
            String structuralXml) {
        replyToUser(email, "/queue/live-rejected", new OpRejected(scoreId, opId, reason, seq, measures, structuralXml));
    }

    private void broadcastPresence(String scoreId) {
        Live live = lives.get(scoreId);
        // Chỉ bản nháp đang mở; bản vừa hết hạn đang chờ gỡ thì không tính
        Set<String> holds = live == null ? Set.of() : live.autosaveHolds.keySet();
        List<LiveMessages.Participant> people = registry.participants(scoreId).stream()
                .map(p -> p.toMessage(holds.contains(p.sessionId())))
                .toList();
        messaging.convertAndSend(topic(scoreId, "presence"), new PresenceBroadcast(scoreId, people));
    }

    private void broadcastLocks(String scoreId) {
        messaging.convertAndSend(topic(scoreId, "locks"), locks.snapshot(scoreId, clock.instant()));
    }

    private void replyToUser(String email, String queue, Object payload) {
        messaging.convertAndSendToUser(email, queue, payload);
    }

    private static String topic(String scoreId, String channel) {
        return "/topic/scores/" + scoreId + "/" + channel;
    }

    /** Tên các bản nhạc đang có phiên (cho kiểm thử và chẩn đoán). */
    Set<String> openScoreIds() {
        return Set.copyOf(lives.keySet());
    }
}
