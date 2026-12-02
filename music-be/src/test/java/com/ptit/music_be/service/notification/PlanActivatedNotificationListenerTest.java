package com.ptit.music_be.service.notification;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.Optional;

import org.junit.jupiter.api.Test;

import com.ptit.music_be.dto.enums.notification.NotificationType;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.event.PlanActivatedByPaymentEvent;
import com.ptit.music_be.repository.auth.MemberRepository;

class PlanActivatedNotificationListenerTest {

    private final MemberRepository members = mock(MemberRepository.class);
    private final NotificationService notifications = mock(NotificationService.class);
    private final PlanActivatedNotificationListener listener =
            new PlanActivatedNotificationListener(members, notifications);
    private final Member buyer = Member.builder().id("m").email("a@x.com").build();

    @Test
    void notifiesBuyerAfterPayment() {
        when(members.findById("m")).thenReturn(Optional.of(buyer));

        listener.onPlanActivated(new PlanActivatedByPaymentEvent("m", "Pro", "MU1"));

        verify(notifications).notify(eq(buyer), eq(null), eq(NotificationType.PLAN_ACTIVATED), eq(null), any(), any());
    }

    @Test
    void notificationFailureIsSwallowed() {
        when(members.findById("m")).thenReturn(Optional.of(buyer));
        doThrow(new IllegalStateException("ws down"))
                .when(notifications)
                .notify(any(), any(), any(), any(), any(), any());

        listener.onPlanActivated(new PlanActivatedByPaymentEvent("m", "Pro", "MU1"));
    }
}
