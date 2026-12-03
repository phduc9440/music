package com.ptit.music_be.configuration;

import java.util.concurrent.Executor;

import jakarta.annotation.PreDestroy;

import org.springframework.context.annotation.Configuration;
import org.springframework.core.task.TaskRejectedException;
import org.springframework.scheduling.annotation.AsyncConfigurer;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import lombok.extern.slf4j.Slf4j;

/**
 * Bật {@code @Async} (hiện chỉ dùng để gửi email). Gọi trong transaction thì việc chỉ được giao cho luồng nền sau khi
 * commit: người dùng không phải chờ máy chủ mail, và transaction bị hủy thì email không được gửi. Vì vậy
 * không gọi {@code @Async} từ listener AFTER_COMMIT: lúc đó đăng ký chờ commit đã quá muộn, việc sẽ không chạy.
 *
 * <p>Bộ luồng không khai báo thành bean để các executor tự cấu hình của Spring Boot vẫn giữ nguyên.
 */
@Configuration
@EnableAsync
@Slf4j
public class AsyncConfig implements AsyncConfigurer {

    private final ThreadPoolTaskExecutor pool = createPool();

    private static ThreadPoolTaskExecutor createPool() {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(2);
        executor.setMaxPoolSize(2);
        executor.setThreadNamePrefix("async-");
        // Tắt máy chủ thì chờ các email đang gửi, không bỏ dở
        executor.setWaitForTasksToCompleteOnShutdown(true);
        executor.setAwaitTerminationSeconds(20);
        executor.initialize();
        return executor;
    }

    @Override
    public Executor getAsyncExecutor() {
        return task -> {
            if (!TransactionSynchronizationManager.isSynchronizationActive()) {
                submit(task);
                return;
            }
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    submit(task);
                }
            });
        };
    }

    /** Dữ liệu đã lưu xong, nên không giao được việc (máy chủ đang tắt) cũng không báo lỗi cho người gọi. */
    private void submit(Runnable task) {
        try {
            pool.execute(task);
        } catch (TaskRejectedException e) {
            log.error("Không giao được việc chạy nền", e);
        }
    }

    @PreDestroy
    void shutdown() {
        pool.shutdown();
    }
}
