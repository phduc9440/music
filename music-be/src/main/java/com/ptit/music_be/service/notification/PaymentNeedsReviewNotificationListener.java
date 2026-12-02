package com.ptit.music_be.service.notification;

import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

import com.ptit.music_be.dto.enums.notification.NotificationType;
import com.ptit.music_be.event.PaymentNeedsReviewEvent;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;
import lombok.extern.slf4j.Slf4j;

/** Báo quản trị viên khi một người trả hai đơn sát nhau (P-04), sau khi giao dịch thanh toán đã commit. */
@Component
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@Slf4j
public class PaymentNeedsReviewNotificationListener {

    NotificationService notificationService;

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void onNeedsReview(PaymentNeedsReviewEvent event) {
        try {
            notificationService.notifyAdmins(
                    null,
                    NotificationType.PAYMENT_NEEDS_REVIEW,
                    null,
                    "Đơn " + event.orderCode() + " của " + event.email()
                            + " được trả trong vòng 30 phút sau một đơn khác, cần xem có phải trả nhầm không",
                    NotificationService.params("orderCode", event.orderCode(), "email", event.email()));
        } catch (RuntimeException e) {
            log.warn("Không báo được quản trị viên về đơn {}: {}", event.orderCode(), e.getMessage());
        }
    }
}
