package com.ptit.music_be.service.score;

import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.Score;
import com.ptit.music_be.repository.reward.PointsLedgerRepository;
import com.ptit.music_be.repository.score.ScoreRepository;
import com.ptit.music_be.repository.score.ScoreReviewRepository;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

/**
 * Xếp hạng lại danh sách bản nhạc công khai ứng viên theo {@link ScoreRanking}: nạp lượt chấm sao và mức đóng góp của
 * người đăng bằng đúng hai truy vấn gộp cho cả danh sách (không truy vấn từng bản).
 */
@Component
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
public class ScoreRanker {

    /** BEST: điểm tổng hợp. CONTRIBUTORS: người đóng góp nhiều lên trước, cùng mức thì theo điểm tổng hợp. */
    public enum Mode {
        BEST,
        CONTRIBUTORS
    }

    ScoreReviewRepository scoreReviewRepository;
    PointsLedgerRepository pointsLedgerRepository;
    ScoreRepository scoreRepository;

    @Transactional(readOnly = true)
    public List<Score> rank(List<Score> candidates, String keyword, Mode mode) {
        return rank(candidates, keyword, mode, null);
    }

    /**
     * Như {@link #rank(List, String, Mode)} nhưng lượt xem lấy từ {@code viewsOverride} (id bản nhạc -> lượt xem trong một
     * khoảng, dùng cho "Top" theo tuần / tháng / năm); null hoặc thiếu id thì dùng tổng lượt xem của bản nhạc.
     */
    public List<Score> rank(List<Score> candidates, String keyword, Mode mode, Map<String, Long> viewsOverride) {
        if (candidates.size() < 2) {
            return candidates;
        }
        Map<String, ScoreReviewRepository.ScoreRatingStats> ratings = new HashMap<>();
        scoreReviewRepository
                .getRatingStatsFor(candidates.stream().map(Score::getId).toList())
                .forEach(r -> ratings.put(r.getScoreId(), r));
        Map<String, Long> contribution = contributionOf(candidates);

        Map<String, Double> relevance = new HashMap<>();
        Map<String, Long> author = new HashMap<>();
        for (Score s : candidates) {
            long contrib = contribution.getOrDefault(ownerId(s), 0L);
            ScoreReviewRepository.ScoreRatingStats stats = ratings.get(s.getId());
            double avg = stats == null || stats.getAverage() == null ? 0 : stats.getAverage();
            long count = stats == null || stats.getRatingCount() == null ? 0 : stats.getRatingCount();
            long views = viewsOverride != null && viewsOverride.containsKey(s.getId())
                    ? viewsOverride.get(s.getId())
                    : s.getViewCount() == null ? 0 : s.getViewCount();
            author.put(s.getId(), contrib);
            relevance.put(
                    s.getId(),
                    ScoreRanking.relevance(
                            new ScoreRanking.Signals(s.getTitle(), s.getComposer(), views, avg, count, contrib),
                            keyword));
        }
        Comparator<Score> byRelevance = Comparator.comparingDouble((Score s) -> relevance.get(s.getId()))
                .reversed();
        Comparator<Score> order = mode == Mode.CONTRIBUTORS
                ? Comparator.comparingLong((Score s) -> author.get(s.getId()))
                        .reversed()
                        .thenComparing(byRelevance)
                : byRelevance;
        return candidates.stream().sorted(order.thenComparing(Score::getId)).toList();
    }

    /** Đóng góp = XP trong sổ điểm + điểm cho mỗi bản công khai, cho mọi người đăng trong danh sách. */
    private Map<String, Long> contributionOf(Collection<Score> scores) {
        List<String> owners = scores.stream()
                .map(ScoreRanker::ownerId)
                .filter(id -> id != null)
                .distinct()
                .toList();
        if (owners.isEmpty()) {
            return Map.of();
        }
        Map<String, Long> xp = rows(pointsLedgerRepository.sumXpByMembers(owners));
        Map<String, Long> publicScores = rows(scoreRepository.countPublicByMembers(owners));
        return owners.stream()
                .collect(Collectors.toMap(
                        id -> id,
                        id -> ScoreRanking.contribution(xp.getOrDefault(id, 0L), publicScores.getOrDefault(id, 0L))));
    }

    private static Map<String, Long> rows(List<Object[]> rows) {
        Map<String, Long> map = new HashMap<>();
        for (Object[] row : rows) {
            map.put((String) row[0], row[1] == null ? 0L : ((Number) row[1]).longValue());
        }
        return map;
    }

    private static String ownerId(Score s) {
        Member m = s.getMember();
        return m == null ? null : m.getId();
    }
}
