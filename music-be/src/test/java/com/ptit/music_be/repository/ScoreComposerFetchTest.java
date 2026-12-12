package com.ptit.music_be.repository;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;

import jakarta.persistence.EntityManagerFactory;

import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import com.ptit.music_be.entity.Score;
import com.ptit.music_be.repository.score.ScoreRepository;

/**
 * Score.composer là EAGER kèm @NotFound nên Hibernate nạp nhạc sĩ bằng câu SELECT riêng sau câu chính. Tải một danh sách
 * bản nhạc của nhiều nhạc sĩ không được tốn một câu cho mỗi nhạc sĩ (N+1). Cần DB mẫu có bản nhạc gắn nhạc sĩ.
 */
@SpringBootTest(properties = "spring.jpa.properties.hibernate.generate_statistics=true")
class ScoreComposerFetchTest {

    @Autowired
    ScoreRepository scoreRepository;

    @Autowired
    EntityManagerFactory entityManagerFactory;

    @Autowired
    TransactionTemplate transactionTemplate;

    @Autowired
    JdbcTemplate jdbc;

    @Test
    void loadingScoresOfManyComposersDoesNotQueryOneComposerAtATime() {
        List<String> ids = jdbc.queryForList(
                "SELECT MIN(id) FROM scores WHERE composer_id IS NOT NULL GROUP BY composer_id LIMIT 20", String.class);
        Assumptions.assumeTrue(ids.size() >= 5, "cần bản nhạc của ít nhất 5 nhạc sĩ khác nhau trong DB mẫu");

        Statistics statistics =
                entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
        statistics.clear();
        transactionTemplate.executeWithoutResult(status -> {
            List<Score> scores = scoreRepository.findAllById(ids);
            assertThat(scores).hasSize(ids.size());
        });

        // 1 câu lấy bản nhạc + nhạc sĩ nạp theo lô; trước đây là 1 + số nhạc sĩ
        assertThat(statistics.getPrepareStatementCount()).isLessThanOrEqualTo(3);
    }
}
