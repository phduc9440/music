package com.ptit.music_be.configuration;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.scheduling.annotation.Async;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionTemplate;

/** BUG-016: gửi mail không được giữ request; trong transaction thì chỉ gửi sau khi commit. */
class AsyncConfigTest {

    static class SlowMail {
        final CountDownLatch done = new CountDownLatch(1);
        final AtomicReference<String> thread = new AtomicReference<>();

        @Async
        public void send() {
            thread.set(Thread.currentThread().getName());
            done.countDown();
        }

        public boolean sentWithin(long millis) throws InterruptedException {
            return done.await(millis, TimeUnit.MILLISECONDS);
        }

        public String threadName() {
            return thread.get();
        }
    }

    /** Transaction không có DB, đủ để chạy các bước commit / rollback. */
    static class NoDbTransactions extends AbstractPlatformTransactionManager {
        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected void doBegin(Object transaction, org.springframework.transaction.TransactionDefinition definition) {}

        @Override
        protected void doCommit(DefaultTransactionStatus status) {}

        @Override
        protected void doRollback(DefaultTransactionStatus status) {}
    }

    AnnotationConfigApplicationContext context;
    SlowMail mail;
    final TransactionTemplate tx = new TransactionTemplate(new NoDbTransactions());

    @BeforeEach
    void setUp() {
        context = new AnnotationConfigApplicationContext(AsyncConfig.class, SlowMail.class);
        mail = context.getBean(SlowMail.class);
    }

    @AfterEach
    void tearDown() {
        context.close();
    }

    @Test
    void runsOnABackgroundThread() throws Exception {
        mail.send();
        assertThat(mail.sentWithin(5000)).isTrue();
        assertThat(mail.threadName()).startsWith("async-");
    }

    @Test
    void waitsForTheCommit() throws Exception {
        tx.executeWithoutResult(status -> {
            mail.send();
            assertThat(sent(200)).isFalse();
        });
        assertThat(mail.sentWithin(5000)).isTrue();
    }

    @Test
    void isDroppedWhenTheTransactionRollsBack() {
        tx.executeWithoutResult(status -> {
            mail.send();
            status.setRollbackOnly();
        });
        assertThat(sent(200)).isFalse();
    }

    private boolean sent(long millis) {
        try {
            return mail.sentWithin(millis);
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
    }
}
