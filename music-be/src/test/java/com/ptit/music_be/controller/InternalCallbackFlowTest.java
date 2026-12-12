package com.ptit.music_be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.sql.Timestamp;
import java.time.LocalDateTime;
import java.util.UUID;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import com.ptit.music_be.configuration.AiServiceProperties;

/**
 * Callbacks from music-ai on {@code /internal/ai-tasks/**}: the X-Internal-Key / internal-network guard and the task
 * state rules (progress only moves forward, finished tasks are ignored, the heartbeat keeps a long step alive).
 * Needs MySQL with the seed data (member user@music.com).
 */
@SpringBootTest
@AutoConfigureMockMvc
class InternalCallbackFlowTest {

    @Autowired
    MockMvc mvc;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    AiServiceProperties properties;

    String scoreId;
    String taskId;

    @BeforeEach
    void createTask() {
        Assumptions.assumeTrue(
                properties.getInternalKey() != null
                        && !properties.getInternalKey().isBlank(),
                "an internal key must be configured");
        String memberId = jdbc.queryForObject("SELECT id FROM members WHERE email = 'user@music.com'", String.class);
        scoreId = UUID.randomUUID().toString();
        taskId = UUID.randomUUID().toString();
        LocalDateTime now = LocalDateTime.now();
        jdbc.update(
                "INSERT INTO scores (id, member_id, title, processing_status, visibility, current_version,"
                        + " allow_download, allow_arrange, created_at, updated_at)"
                        + " VALUES (?, ?, 'internal callback test', 'PROCESSING', 'PRIVATE', 0, 0, 0, ?, ?)",
                scoreId,
                memberId,
                Timestamp.valueOf(now),
                Timestamp.valueOf(now));
        jdbc.update(
                "INSERT INTO ai_tasks (id, member_id, score_id, task_type, status, progress, retry_count, step,"
                        + " created_at, updated_at) VALUES (?, ?, ?, 'OMR_CONVERSION', 'PENDING', 0, 0, 'QUEUED', ?, ?)",
                taskId,
                memberId,
                scoreId,
                Timestamp.valueOf(now),
                Timestamp.valueOf(now));
    }

    @AfterEach
    void cleanUp() {
        if (scoreId != null) {
            jdbc.update("DELETE FROM ai_tasks WHERE id = ?", taskId);
            jdbc.update("DELETE FROM scores WHERE id = ?", scoreId);
        }
    }

    private MockHttpServletRequestBuilder progress(int value, String step) {
        return post("/internal/ai-tasks/" + taskId + "/progress")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"progress\":" + value + ",\"step\":\"" + step + "\"}");
    }

    private MockHttpServletRequestBuilder withKey(MockHttpServletRequestBuilder request) {
        return request.header(AiServiceProperties.INTERNAL_KEY_HEADER, properties.getInternalKey());
    }

    private String taskStatus() {
        return jdbc.queryForObject("SELECT status FROM ai_tasks WHERE id = ?", String.class, taskId);
    }

    @Test
    void missingOrWrongKeyIsRejected() throws Exception {
        mvc.perform(progress(10, "PREPROCESS")).andExpect(status().isUnauthorized());
        mvc.perform(progress(10, "PREPROCESS").header(AiServiceProperties.INTERNAL_KEY_HEADER, "wrong-key"))
                .andExpect(status().isUnauthorized());
        assertThat(taskStatus()).isEqualTo("PENDING");
    }

    @Test
    void requestFromOutsideTheInternalNetworkIsForbiddenEvenWithTheKey() throws Exception {
        mvc.perform(withKey(progress(10, "PREPROCESS")).with(request -> {
                    request.setRemoteAddr("8.8.8.8");
                    return request;
                }))
                .andExpect(status().isForbidden());
        assertThat(taskStatus()).isEqualTo("PENDING");
    }

    @Test
    void userJwtCannotReachInternalEndpoints() throws Exception {
        // No X-Internal-Key: a browser session (cookie or bearer) is not enough for /internal/**
        mvc.perform(progress(10, "PREPROCESS").header("Authorization", "Bearer not-a-real-token"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void progressMovesTaskToProcessingAndCannotGoBackwards() throws Exception {
        mvc.perform(withKey(progress(30, "INFERENCE"))).andExpect(status().isOk());
        assertThat(taskStatus()).isEqualTo("PROCESSING");
        assertThat(jdbc.queryForObject("SELECT progress FROM ai_tasks WHERE id = ?", Integer.class, taskId))
                .isEqualTo(30);

        mvc.perform(withKey(progress(20, "INFERENCE"))).andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject("SELECT progress FROM ai_tasks WHERE id = ?", Integer.class, taskId))
                .isEqualTo(30);
    }

    @Test
    void heartbeatWithUnchangedProgressStillRefreshesUpdatedAt() throws Exception {
        mvc.perform(withKey(progress(40, "INFERENCE"))).andExpect(status().isOk());
        // Pretend the last callback was 20 minutes ago: the watchdog would call this task stuck. Shift inside SQL and
        // compare as text so the JDBC time zone conversion cannot skew the check.
        jdbc.update("UPDATE ai_tasks SET updated_at = updated_at - INTERVAL 20 MINUTE WHERE id = ?", taskId);
        String stale =
                jdbc.queryForObject("SELECT CAST(updated_at AS CHAR) FROM ai_tasks WHERE id = ?", String.class, taskId);

        // music-ai's heartbeat re-sends exactly the same progress and step
        mvc.perform(withKey(progress(40, "INFERENCE"))).andExpect(status().isOk());

        Long minutesLater = jdbc.queryForObject(
                "SELECT TIMESTAMPDIFF(MINUTE, CAST(? AS DATETIME(6)), updated_at) FROM ai_tasks WHERE id = ?",
                Long.class,
                stale,
                taskId);
        assertThat(minutesLater).isGreaterThanOrEqualTo(19);
    }

    @Test
    void callbacksForAFinishedTaskAreIgnored() throws Exception {
        jdbc.update("UPDATE ai_tasks SET status = 'COMPLETED', progress = 100 WHERE id = ?", taskId);

        mvc.perform(withKey(progress(50, "INFERENCE"))).andExpect(status().isOk());
        mvc.perform(withKey(post("/internal/ai-tasks/" + taskId + "/fail")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"errorCode\":\"INTERNAL_ERROR\"}")))
                .andExpect(status().isOk());

        assertThat(taskStatus()).isEqualTo("COMPLETED");
    }

    @Test
    void unknownTaskIsNotFound() throws Exception {
        mvc.perform(withKey(post("/internal/ai-tasks/" + UUID.randomUUID() + "/progress")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"progress\":10,\"step\":\"PREPROCESS\"}")))
                .andExpect(status().isNotFound());
    }
}
