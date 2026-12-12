package com.ptit.music_be.worker;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import com.ptit.music_be.configuration.AiServiceProperties;
import com.ptit.music_be.dto.enums.ai.AiTaskError;
import com.ptit.music_be.dto.enums.ai.AiTaskStatus;
import com.ptit.music_be.dto.enums.ai.AiTaskStep;
import com.ptit.music_be.dto.enums.ai.AiTaskType;
import com.ptit.music_be.entity.AiTask;
import com.ptit.music_be.repository.ai.AiTaskRepository;
import com.ptit.music_be.service.ai.InternalAiTaskService;
import com.ptit.music_be.service.ai.OmrQueueEstimator;

@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class AiTaskWatchdogTest {

    @Mock
    AiTaskRepository aiTaskRepository;

    @Mock
    InternalAiTaskService internalAiTaskService;

    @Mock
    AiTaskDispatcher aiTaskDispatcher;

    @Mock
    AiServiceProperties properties;

    @Mock
    OmrQueueEstimator queueEstimator;

    AiTaskWatchdog watchdog;

    @BeforeEach
    void setUp() {
        when(properties.getPendingResendSeconds()).thenReturn(30);
        when(properties.getMaxResends()).thenReturn(2);
        when(properties.getProcessingTimeoutMinutes()).thenReturn(10);
        when(properties.getQueuedTimeoutMinutes()).thenReturn(120);
        when(properties.getQueuedRecheckSeconds()).thenReturn(120);
        watchdog = new AiTaskWatchdog(
                aiTaskRepository, internalAiTaskService, aiTaskDispatcher, properties, queueEstimator);
    }

    private static AiTask task(String id, AiTaskStatus status, String step, int minutesAgo) {
        LocalDateTime at = LocalDateTime.now().minusMinutes(minutesAgo);
        return AiTask.builder()
                .id(id)
                .taskType(AiTaskType.OMR_CONVERSION)
                .status(status)
                .step(step)
                .retryCount(0)
                .createdAt(at)
                .updatedAt(at)
                .build();
    }

    private void queuedTasks(AiTask... tasks) {
        when(aiTaskRepository.findByTaskTypeAndStatusAndStepAndUpdatedAtBefore(
                        eq(AiTaskType.OMR_CONVERSION), eq(AiTaskStatus.PENDING), eq(AiTaskStep.QUEUED.name()), any()))
                .thenReturn(List.of(tasks));
    }

    @Test
    void queuedTaskIsRecheckedAtMostOncePerInterval() {
        queuedTasks(task("q1", AiTaskStatus.PENDING, AiTaskStep.QUEUED.name(), 5));

        watchdog.sweep();
        watchdog.sweep();

        verify(aiTaskDispatcher, times(1)).recheckQueued("q1");
    }

    @Test
    void recheckCanBeTurnedOff() {
        when(properties.getQueuedRecheckSeconds()).thenReturn(0);
        queuedTasks(task("q1", AiTaskStatus.PENDING, AiTaskStep.QUEUED.name(), 5));

        watchdog.sweep();

        verify(aiTaskDispatcher, never()).recheckQueued(anyString());
    }

    @Test
    void silentProcessingTaskTimesOut() {
        when(aiTaskRepository.findByTaskTypeAndStatusAndUpdatedAtBefore(
                        eq(AiTaskType.OMR_CONVERSION), eq(AiTaskStatus.PROCESSING), any()))
                .thenReturn(List.of(task("p1", AiTaskStatus.PROCESSING, AiTaskStep.INFERENCE.name(), 11)));

        watchdog.sweep();

        verify(internalAiTaskService).fail("p1", AiTaskError.TASK_TIMEOUT.name(), null);
        verify(aiTaskDispatcher).cancelRemote("p1");
    }

    @Test
    void unsentTaskIsResentThenFailsAfterMaxResends() {
        AiTask fresh = task("u1", AiTaskStatus.PENDING, null, 1);
        AiTask exhausted = task("u2", AiTaskStatus.PENDING, null, 1);
        exhausted.setRetryCount(3);
        when(aiTaskRepository.findByTaskTypeAndStatusAndStepIsNullAndUpdatedAtBefore(
                        eq(AiTaskType.OMR_CONVERSION), eq(AiTaskStatus.PENDING), any()))
                .thenReturn(List.of(fresh, exhausted));

        watchdog.sweep();

        verify(aiTaskDispatcher).dispatch("u1");
        verify(internalAiTaskService).fail("u2", AiTaskError.AI_SERVICE_UNAVAILABLE.name(), null);
    }
}
