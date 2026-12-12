package com.ptit.music_be.service.score;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

import java.util.Collections;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.Score;
import com.ptit.music_be.repository.reward.PointsLedgerRepository;
import com.ptit.music_be.repository.score.ScoreRepository;
import com.ptit.music_be.repository.score.ScoreReviewRepository;

/** Xếp hạng lại danh sách ứng viên: lượt xem, đóng góp của người đăng và hai chế độ sắp xếp. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class ScoreRankerTest {

    @Mock
    ScoreReviewRepository scoreReviewRepository;

    @Mock
    PointsLedgerRepository pointsLedgerRepository;

    @Mock
    ScoreRepository scoreRepository;

    @InjectMocks
    ScoreRanker ranker;

    Score popularNewcomer;
    Score quietVeteran;

    @BeforeEach
    void setUp() {
        Member newcomer = Member.builder().id("new").build();
        Member veteran = Member.builder().id("vet").build();
        popularNewcomer = Score.builder()
                .id("s-pop")
                .title("Canon in D")
                .member(newcomer)
                .viewCount(600L)
                .build();
        quietVeteran = Score.builder()
                .id("s-vet")
                .title("Canon in D")
                .member(veteran)
                .viewCount(300L)
                .build();
        when(scoreReviewRepository.getRatingStatsFor(any())).thenReturn(Collections.emptyList());
        when(scoreRepository.countPublicByMembers(any()))
                .thenReturn(List.of(new Object[] {"new", 1L}, new Object[] {"vet", 8L}));
        when(pointsLedgerRepository.sumXpByMembers(any()))
                .thenReturn(Collections.singletonList(new Object[] {"vet", 900L}));
    }

    @Test
    void veteranContributorOutranksSlightlyMoreViewedNewcomer() {
        List<Score> ranked = ranker.rank(List.of(popularNewcomer, quietVeteran), "canon", ScoreRanker.Mode.BEST);

        assertThat(ranked).extracting(Score::getId).containsExactly("s-vet", "s-pop");
    }

    @Test
    void contributorsModePutsTheMostContributingAuthorFirstRegardlessOfViews() {
        Score hugeViewsNoContribution = Score.builder()
                .id("s-viral")
                .title("Canon in D")
                .member(Member.builder().id("new").build())
                .viewCount(50_000L)
                .build();

        List<Score> ranked =
                ranker.rank(List.of(hugeViewsNoContribution, quietVeteran), "canon", ScoreRanker.Mode.CONTRIBUTORS);

        assertThat(ranked).extracting(Score::getId).containsExactly("s-vet", "s-viral");
    }

    @Test
    void viewsInThePeriodReplaceTotalViewsWhenRanking() {
        // tổng lượt xem: newcomer nhiều hơn; nhưng trong khoảng đang xét thì bản của người kỳ cựu được xem nhiều hơn
        // hẳn
        java.util.Map<String, Long> inPeriod = java.util.Map.of("s-pop", 5L, "s-vet", 900L);

        List<Score> ranked = ranker.rank(List.of(popularNewcomer, quietVeteran), "", ScoreRanker.Mode.BEST, inPeriod);

        assertThat(ranked).extracting(Score::getId).containsExactly("s-vet", "s-pop");
    }

    @Test
    void singleCandidateIsReturnedUntouched() {
        assertThat(ranker.rank(List.of(quietVeteran), "canon", ScoreRanker.Mode.BEST))
                .containsExactly(quietVeteran);
    }

    @Test
    void ties_fallBackToIdSoPagingIsStable() {
        Member same = Member.builder().id("new").build();
        Score a = Score.builder().id("a").title("X").member(same).viewCount(10L).build();
        Score b = Score.builder().id("b").title("X").member(same).viewCount(10L).build();

        assertThat(ranker.rank(List.of(b, a), "", ScoreRanker.Mode.BEST))
                .extracting(Score::getId)
                .containsExactly("a", "b");
    }
}
