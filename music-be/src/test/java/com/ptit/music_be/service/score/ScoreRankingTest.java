package com.ptit.music_be.service.score;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import org.junit.jupiter.api.Test;

import com.ptit.music_be.service.score.ScoreRanking.Signals;

/** Xếp hạng tìm kiếm: khớp từ khóa, lượt xem, điểm sao và đóng góp của người đăng. */
class ScoreRankingTest {

    private static Signals score(String title, long views, double avg, long ratings, long contribution) {
        return new Signals(title, "Ai đó", views, avg, ratings, contribution);
    }

    @Test
    void exactTitleBeatsPrefixBeatsWordBeatsContains() {
        assertThat(ScoreRanking.textScore("Nocturne", "", "nocturne")).isEqualTo(ScoreRanking.TEXT_EXACT);
        assertThat(ScoreRanking.textScore("Nocturne Op. 9", "", "noc")).isEqualTo(ScoreRanking.TEXT_PREFIX);
        assertThat(ScoreRanking.textScore("Op. 9 Nocturne", "", "noc")).isEqualTo(ScoreRanking.TEXT_WORD);
        assertThat(ScoreRanking.textScore("Prenocturne", "", "noc")).isEqualTo(ScoreRanking.TEXT_CONTAINS);
        assertThat(ScoreRanking.textScore("Khác", "Frédéric Chopin", "chopin")).isEqualTo(ScoreRanking.TEXT_COMPOSER);
        assertThat(ScoreRanking.textScore("Khác", "Bach", "chopin")).isZero();
    }

    @Test
    void matchingIgnoresVietnameseAccentsAndCase() {
        assertThat(ScoreRanking.fold("Hà Nội MÙA đông")).isEqualTo("ha noi mua dong");
        assertThat(ScoreRanking.textScore("Hà Nội mùa vắng", "", "ha noi")).isEqualTo(ScoreRanking.TEXT_PREFIX);
    }

    @Test
    void noKeywordMeansNoTextScore() {
        assertThat(ScoreRanking.textScore("Bất kỳ", "Ai đó", "")).isZero();
        assertThat(ScoreRanking.textScore("Bất kỳ", "Ai đó", null)).isZero();
    }

    @Test
    void moreViewsRankHigherButWithDiminishingReturns() {
        double low = ScoreRanking.relevance(score("A", 200, 0, 0, 0), "");
        double high = ScoreRanking.relevance(score("A", 2000, 0, 0, 0), "");
        assertThat(high).isGreaterThan(low);
        assertThat(high / low).isLessThan(1.5);
    }

    @Test
    void authorContributionPushesTheirScoresUp() {
        double newcomer = ScoreRanking.relevance(score("Canon", 100, 4, 5, 0), "canon");
        double veteran = ScoreRanking.relevance(score("Canon", 100, 4, 5, ScoreRanking.contribution(300, 6)), "canon");
        assertThat(veteran).isGreaterThan(newcomer);
    }

    @Test
    void contributionCountsXpPlusPointsPerPublicScore() {
        assertThat(ScoreRanking.contribution(120, 3)).isEqualTo(120 + 3 * ScoreRanking.POINTS_PER_PUBLIC_SCORE);
        assertThat(ScoreRanking.contribution(-5, -2)).isZero();
    }

    @Test
    void oneFiveStarRatingDoesNotBeatManyRatings() {
        double single = ScoreRanking.quality(5.0, 1);
        double many = ScoreRanking.quality(4.6, 8);
        assertThat(many).isGreaterThan(single);
        assertThat(ScoreRanking.quality(5.0, 5)).isCloseTo(ScoreRanking.RATING_WEIGHT * 5.0, within(1e-9));
        assertThat(ScoreRanking.quality(0, 0)).isZero();
    }

    @Test
    void aClearTitleMatchStillBeatsAPopularButWeakMatch() {
        double exactQuiet = ScoreRanking.relevance(score("Chopin", 20, 0, 0, 0), "chopin");
        double weakPopular = ScoreRanking.relevance(
                new Signals("Khác", "Frédéric Chopin", 2000, 4.8, 9, ScoreRanking.contribution(100, 3)), "chopin");
        assertThat(exactQuiet).isGreaterThan(weakPopular);
    }
}
