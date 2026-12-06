package com.ptit.music_be.worker;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ptit.music_be.client.AiServiceClient;
import com.ptit.music_be.configuration.AiServiceProperties;
import com.ptit.music_be.dto.enums.ai.AiTaskError;
import com.ptit.music_be.dto.enums.ai.AiTaskStatus;
import com.ptit.music_be.dto.enums.ai.AiTaskStep;
import com.ptit.music_be.dto.enums.ai.AiTaskType;
import com.ptit.music_be.dto.enums.score.FileType;
import com.ptit.music_be.entity.AiTask;
import com.ptit.music_be.entity.Score;
import com.ptit.music_be.entity.ScoreFile;
import com.ptit.music_be.repository.ai.AiTaskRepository;
import com.ptit.music_be.repository.score.ScoreFileRepository;
import com.ptit.music_be.service.ai.InternalAiTaskService;
import com.ptit.music_be.service.billing.EntitlementService;

/** Giao task OMR sang music-ai: lần gửi đầu và lần kiểm lại task QUEUED (music-ai khởi động lại làm mất hàng đợi). */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class AiTaskDispatcherTest {

    static final String TASK_ID = "task-1";
    static final String SCORE_ID = "s1";

    @Mock
    AiTaskRepository aiTaskRepository;

    @Mock
    ScoreFileRepository scoreFileRepository;

    @Mock
    InternalAiTaskService internalAiTaskService;

    @Mock
    EntitlementService entitlementService;

    @Mock
    AiServiceClient aiServiceClient;

    @Mock
    AiServiceProperties properties;

    @Mock
    PlatformTransactionManager transactionManager;

    AiTaskDispatcher dispatcher;
    AiTask task;

    @BeforeEach
    void setUp() {
        when(transactionManager.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
        when(properties.getStopAfter()).thenReturn("EXPORT");
        dispatcher = new AiTaskDispatcher(
                aiTaskRepository,
                scoreFileRepository,
                internalAiTaskService,
                entitlementService,
                aiServiceClient,
                properties,
                new ObjectMapper(),
                transactionManager);
        task = AiTask.builder()
                .id(TASK_ID)
                .score(Score.builder().id(SCORE_ID).currentVersion(0).build())
                .taskType(AiTaskType.OMR_CONVERSION)
                .status(AiTaskStatus.PENDING)
                .step(AiTaskStep.QUEUED.name())
                .build();
        when(aiTaskRepository.findById(TASK_ID)).thenReturn(Optional.of(task));
        when(scoreFileRepository.findByScoreIdAndFileTypeOrderByPageNumberAsc(SCORE_ID, FileType.ORIGINAL_PDF))
                .thenReturn(List.of(ScoreFile.builder()
                        .storagePath("scores/s1/original/a.pdf")
                        .build()));
    }

    @Test
    void recheckOfAJobMusicAiStillHoldsChangesNothing() {
        when(aiServiceClient.submitOmrJob(any())).thenReturn("duplicate");

        dispatcher.recheckQueued(TASK_ID);

        verify(internalAiTaskService, never()).markRequeued(anyString());
        verify(internalAiTaskService, never()).recordSendFailure(anyString());
    }

    @Test
    void recheckOfALostJobRequeuesIt() {
        when(aiServiceClient.submitOmrJob(any())).thenReturn("accepted");

        dispatcher.recheckQueued(TASK_ID);

        verify(internalAiTaskService).markRequeued(TASK_ID);
    }

    @Test
    void recheckWhileMusicAiIsDownDoesNotCountAsASendFailure() {
        // retry_count và updated_at giữ nguyên để hạn chờ trong hàng vẫn chạy và task không treo mãi
        when(aiServiceClient.submitOmrJob(any())).thenThrow(new ResourceAccessException("connection refused"));
        dispatcher.recheckQueued(TASK_ID);

        doThrow(HttpServerErrorException.create(HttpStatus.BAD_GATEWAY, "bad gateway", null, null, null))
                .when(aiServiceClient)
                .submitOmrJob(any());
        dispatcher.recheckQueued(TASK_ID);

        verify(internalAiTaskService, never()).recordSendFailure(anyString());
        verify(internalAiTaskService, never()).markRequeued(anyString());
        verify(internalAiTaskService, never()).fail(anyString(), anyString(), any());
    }

    @Test
    void firstSendThatFailsIsCountedForTheRetryJob() {
        task.setStep(null);
        when(aiServiceClient.submitOmrJob(any())).thenThrow(new ResourceAccessException("connection refused"));

        dispatcher.dispatch(TASK_ID);

        verify(internalAiTaskService).recordSendFailure(TASK_ID);
        verify(internalAiTaskService, never()).markQueued(anyString());
    }

    @Test
    void firstSendAcceptedMarksQueuedOnly() {
        task.setStep(null);
        when(aiServiceClient.submitOmrJob(any())).thenReturn("accepted");

        dispatcher.dispatch(TASK_ID);

        verify(internalAiTaskService).markQueued(TASK_ID);
        verify(internalAiTaskService, never()).markRequeued(anyString());
    }

    @Test
    void rejectedJobFailsTheTask() {
        task.setStep(null);
        when(aiServiceClient.submitOmrJob(any()))
                .thenThrow(HttpClientErrorException.create(HttpStatus.UNPROCESSABLE_ENTITY, "bad", null, null, null));

        dispatcher.dispatch(TASK_ID);

        verify(internalAiTaskService).fail(eq(TASK_ID), eq(AiTaskError.JOB_REJECTED.name()), anyString());
    }
}
