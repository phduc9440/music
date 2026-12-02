package com.ptit.music_be.service.notification;

import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

import com.ptit.music_be.dto.enums.notification.NotificationType;
import com.ptit.music_be.event.PlanActivatedByPaymentEvent;
import com.ptit.music_be.repository.auth.MemberRepository;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;
import lombok.extern.slf4j.Slf4j;

/** Báo "thanh toán thành công" cho người mua, sau khi giao dịch thanh toán đã commit (P-06). */
@Component
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@Slf4j
public class PlanActivatedNotificationListener {

    MemberRepository memberRepository;
    NotificationService notificationService;

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void onPlanActivated(PlanActivatedByPaymentEvent event) {
        try {
            memberRepository
                    .findById(event.memberId())
                    .ifPresent(member -> notificationService.notify(
                            member,
                            null,
                            NotificationType.PLAN_ACTIVATED,
                            null,
                            "Thanh toán thành công, gói " + event.planName() + " đã được kích hoạt",
                            NotificationService.params("plan", event.planName(), "orderCode", event.orderCode())));
        } catch (RuntimeException e) {
            // Thông báo là phần phụ: tiền đã nhận và gói đã bật, không để lỗi ở đây làm hỏng gì
            log.warn("Không gửi được thông báo thanh toán đơn {}: {}", event.orderCode(), e.getMessage());
        }
    }
}
