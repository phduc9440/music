package com.ptit.music_be.service.billing;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;

import java.time.YearMonth;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import com.ptit.music_be.dto.enums.ai.AiTaskStatus;
import com.ptit.music_be.dto.enums.ai.AiTaskType;
import com.ptit.music_be.dto.enums.auth.MemberStatus;
import com.ptit.music_be.dto.enums.billing.UsageMetric;
import com.ptit.music_be.dto.enums.score.FileType;
import com.ptit.music_be.dto.request.ai.ChordSuggestionRequest;
import com.ptit.music_be.dto.request.export.ExportRequest;
import com.ptit.music_be.entity.AiTask;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.Score;
import com.ptit.music_be.entity.ScoreFile;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.BillingErrorCode;
import com.ptit.music_be.repository.ai.AiTaskRepository;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.score.ScoreFileRepository;
import com.ptit.music_be.repository.score.ScoreRepository;
import com.ptit.music_be.service.ai.ChordSuggestionService;
import com.ptit.music_be.service.ai.MuseScoreCliService;
import com.ptit.music_be.service.export.ExportService;
import com.ptit.music_be.worker.ChordGenerationWorker;
import com.ptit.music_be.worker.ExportWorker;

/**
 * Hạn mức tháng khi một người gửi nhiều yêu cầu cùng lúc trên MySQL thật (BUG-021, BUG-022): thành viên Free còn đúng một
 * lượt, mỗi luồng dùng một bản nhạc khác nhau để không bị chặn bởi kiểm trùng task.
 */
@SpringBootTest
class QuotaConcurrencyFlowTest {

    private static final int THREADS = 8;

    @Autowired
    ExportService exportService;

    @Autowired
    ChordSuggestionService chordService;

    @Autowired
    EntitlementService entitlementService;

    @Autowired
    MemberRepository memberRepository;

    @Autowired
    ScoreRepository scoreRepository;

    @Autowired
    ScoreFileRepository scoreFileRepository;

    @Autowired
    AiTaskRepository aiTaskRepository;

    @Autowired
    JdbcTemplate jdbc;

    @MockitoBean
    MuseScoreCliService museScore;

    // Worker chạy thật sẽ làm task FAILED và trả lại lượt
    @MockitoBean
    ExportWorker exportWorker;

    @MockitoBean
    ChordGenerationWorker chordWorker;

    private Member member;
    private final List<Score> scores = new ArrayList<>();

    @BeforeEach
    void setUp() {
        when(museScore.isAvailable()).thenReturn(true);
        member = memberRepository.save(Member.builder()
                .email("quota-" + UUID.randomUUID() + "@test.local")
                .fullName("Quota test")
                .status(MemberStatus.ACTIVE)
                .build());
        for (int i = 0; i < THREADS; i++) {
            Score score = scoreRepository.save(Score.builder()
                    .member(member)
                    .title("Quota " + i)
                    .visibility("PRIVATE")
                    .isOfficial(false)
                    .processingStatus("COMPLETED")
                    .sourceType("MANUAL")
                    .measureCount(4)
                    .currentVersion(1)
                    .build());
            scoreFileRepository.save(ScoreFile.builder()
                    .score(score)
                    .fileType(FileType.MUSICXML)
                    .storagePath("scores/" + score.getId() + "/musicxml/v1.musicxml")
                    .version(1)
                    .isCurrent(true)
                    .build());
            scores.add(score);
        }
    }

    @AfterEach
    void cleanUp() {
        if (member == null) {
            return;
        }
        String id = member.getId();
        jdbc.update("DELETE FROM notifications WHERE recipient_id = ?", id);
        jdbc.update("DELETE FROM ai_tasks WHERE member_id = ?", id);
        jdbc.update("DELETE FROM score_files WHERE score_id IN (SELECT id FROM scores WHERE member_id = ?)", id);
        jdbc.update("DELETE FROM scores WHERE member_id = ?", id);
        jdbc.update("DELETE FROM subscriptions WHERE member_id = ?", id);
        jdbc.update("DELETE FROM members WHERE id = ?", id);
    }

    @Test
    void concurrentExportsStopAtTheMonthlyLimit() throws Exception {
        raceForLastUse(
                UsageMetric.EXPORTS,
                AiTaskType.FORMAT_CONVERSION,
                "{\"targetFormat\":\"PDF\"}",
                scoreId -> exportService.requestExport(
                        scoreId, ExportRequest.builder().targetFormat("PDF").build()));
    }

    @Test
    void concurrentChordRequestsStopAtTheMonthlyLimit() throws Exception {
        raceForLastUse(
                UsageMetric.CHORD_GENERATIONS,
                AiTaskType.CHORD_GENERATION,
                "{}",
                scoreId -> chordService.request(scoreId, new ChordSuggestionRequest()));
    }

    /** Dùng sẵn limit - 1 lượt rồi thả mọi luồng cùng lúc: đúng một yêu cầu qua, còn lại nhận PLAN_LIMIT_REACHED. */
    private void raceForLastUse(UsageMetric metric, AiTaskType type, String input, Consumer<String> request)
            throws Exception {
        Integer limit = metric == UsageMetric.EXPORTS
                ? entitlementService.limitsOf(member.getId()).exportsPerMonth()
                : entitlementService.limitsOf(member.getId()).chordGenerationsPerMonth();
        for (int i = 0; i < limit - 1; i++) {
            aiTaskRepository.save(AiTask.builder()
                    .member(member)
                    .score(scores.get(0))
                    .taskType(type)
                    .status(AiTaskStatus.COMPLETED)
                    .progress(100)
                    .inputData(input)
                    .build());
        }

        // Đưa về đầu tháng để không chạm giới hạn 10 lần xuất mỗi giờ, chỉ còn hạn mức tháng chặn
        jdbc.update(
                "UPDATE ai_tasks SET created_at = ? WHERE member_id = ?",
                YearMonth.now().atDay(1).atStartOfDay(),
                member.getId());

        ExecutorService pool = Executors.newFixedThreadPool(THREADS);
        CountDownLatch go = new CountDownLatch(1);
        List<Object> results = new ArrayList<>();
        try {
            List<Future<Object>> futures = new ArrayList<>();
            for (Score score : scores) {
                futures.add(pool.submit(() -> {
                    go.await();
                    SecurityContextHolder.getContext()
                            .setAuthentication(new TestingAuthenticationToken(member.getEmail(), "x", "ROLE_USER"));
                    try {
                        request.accept(score.getId());
                        return "OK";
                    } catch (AppException e) {
                        return e.getErrorCode();
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                }));
            }
            go.countDown();
            for (Future<Object> future : futures) {
                results.add(future.get(60, TimeUnit.SECONDS));
            }
        } finally {
            pool.shutdownNow();
        }

        assertThat(entitlementService.usedThisMonth(member.getId(), metric)).isEqualTo(limit);
        assertThat(results).filteredOn("OK"::equals).hasSize(1);
        assertThat(results)
                .filteredOn(BillingErrorCode.PLAN_LIMIT_REACHED::equals)
                .hasSize(THREADS - 1);
    }
}
