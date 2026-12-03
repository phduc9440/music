package com.ptit.music_be.service.admin.impl;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.Test;

import com.ptit.music_be.dto.enums.billing.BillingPeriod;
import com.ptit.music_be.dto.enums.billing.PaymentProviderType;
import com.ptit.music_be.dto.enums.billing.PaymentStatus;
import com.ptit.music_be.dto.response.admin.RevenueResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.PaymentOrder;
import com.ptit.music_be.entity.Plan;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.BillingErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.billing.PaymentEventRepository;
import com.ptit.music_be.repository.billing.PaymentOrderRepository;
import com.ptit.music_be.service.billing.SubscriptionService;

class AdminPaymentServiceImplTest {

    private final PaymentOrderRepository orders = mock(PaymentOrderRepository.class);
    private final SubscriptionService subscriptions = mock(SubscriptionService.class);
    private final MemberRepository members = mock(MemberRepository.class);
    private final PaymentEventRepository eventRepository = mock(PaymentEventRepository.class);
    private final AdminPaymentServiceImpl service =
            new AdminPaymentServiceImpl(orders, subscriptions, members, eventRepository);

    private final Member buyer = Member.builder().id("m").email("a@x.com").build();
    private final Plan pro = Plan.builder().id("p").code("PRO").name("Pro").build();

    private PaymentOrder order(PaymentStatus status, long amount, LocalDateTime paidAt) {
        return PaymentOrder.builder()
                .id("o")
                .member(buyer)
                .plan(pro)
                .period(BillingPeriod.MONTH)
                .amount(amount)
                .provider(PaymentProviderType.VNPAY)
                .status(status)
                .paidAt(paidAt)
                .expiresAt((paidAt == null ? LocalDateTime.now() : paidAt).plusMinutes(10))
                .build();
    }

    @Test
    void refundMarksRefundedAndRevokesPlanTime() {
        PaymentOrder o = order(PaymentStatus.PAID, 99000, LocalDateTime.now());
        when(orders.findByIdForUpdate("o")).thenReturn(Optional.of(o));

        service.refund("o");

        assertEquals(PaymentStatus.REFUNDED, o.getStatus());
        verify(subscriptions).revoke("m", pro, BillingPeriod.MONTH.duration());
    }

    @Test
    void refundLocksMemberBeforeOrder() {
        PaymentOrder o = order(PaymentStatus.PAID, 99000, LocalDateTime.now());
        when(orders.findMemberIdById("o")).thenReturn(Optional.of("m"));
        when(orders.findByIdForUpdate("o")).thenReturn(Optional.of(o));

        service.refund("o");

        var inOrder = org.mockito.Mockito.inOrder(orders, members);
        inOrder.verify(orders).findMemberIdById("o");
        inOrder.verify(members).findByIdForUpdate("m");
        inOrder.verify(orders).findByIdForUpdate("o");
    }

    @Test
    void eventsListsLogOfExistingOrderOnly() {
        when(orders.existsById("o")).thenReturn(true);
        when(eventRepository.findByOrderIdOrderByCreatedAtAsc("o"))
                .thenReturn(List.of(com.ptit.music_be.entity.PaymentEvent.builder()
                        .id("e1")
                        .source(com.ptit.music_be.dto.enums.billing.PaymentEventSource.IPN)
                        .result("OK")
                        .payload("{}")
                        .clientIp("203.0.113.1")
                        .build()));

        var events = service.events("o");

        assertEquals(1, events.size());
        assertEquals("IPN", events.get(0).getSource());
        assertEquals("203.0.113.1", events.get(0).getClientIp());
        AppException e = assertThrows(AppException.class, () -> service.events("missing"));
        assertEquals(BillingErrorCode.PAYMENT_ORDER_NOT_EXISTED, e.getErrorCode());
    }

    @Test
    void ordersFlagsOnlyPaymentsOfSameMemberWithin30Minutes() {
        LocalDateTime now = LocalDateTime.now();
        PaymentOrder first = order(PaymentStatus.PAID, 99000, now);
        first.setId("o1");
        PaymentOrder second = order(PaymentStatus.PAID, 99000, now.plusMinutes(10));
        second.setId("o2");
        PaymentOrder later = order(PaymentStatus.PAID, 99000, now.plusHours(3));
        later.setId("o3");
        when(orders.search(any(), any(), org.mockito.ArgumentMatchers.anyBoolean(), any()))
                .thenReturn(new org.springframework.data.domain.PageImpl<>(List.of(later, second, first)));
        when(orders.findPaidOfMembers(any(), any(), any())).thenReturn(List.of(first, second, later));

        var page = service.orders(null, null, false, 0, 20).getContent();

        assertEquals(
                List.of(false, true, true),
                page.stream().map(r -> r.getNeedsReview()).toList());
    }

    /** Đơn xác nhận muộn 3 giờ vẫn bị gắn cờ nếu đơn kia được mua trong lúc nó còn chờ. */
    @Test
    void ordersFlagsOrderConfirmedHoursAfterANewerOne() {
        LocalDateTime now = LocalDateTime.now();
        PaymentOrder late = order(PaymentStatus.PAID, 99000, now);
        late.setId("late");
        late.setExpiresAt(now.minusHours(3));
        PaymentOrder newer = order(PaymentStatus.PAID, 99000, now.minusHours(1));
        newer.setId("newer");
        PaymentOrder after = order(PaymentStatus.PAID, 99000, now.plusHours(2));
        after.setId("after");
        when(orders.search(any(), any(), org.mockito.ArgumentMatchers.anyBoolean(), any()))
                .thenReturn(new org.springframework.data.domain.PageImpl<>(List.of(after, newer, late)));
        when(orders.findPaidOfMembers(any(), any(), any())).thenReturn(List.of(late, newer, after));

        assertEquals(
                List.of(false, true, true),
                service.orders(null, null, false, 0, 20).getContent().stream()
                        .map(r -> r.getNeedsReview())
                        .toList());
    }

    @Test
    void refundRejectsOrdersThatWereNotPaid() {
        PaymentOrder o = order(PaymentStatus.PENDING, 99000, null);
        when(orders.findByIdForUpdate("o")).thenReturn(Optional.of(o));

        AppException e = assertThrows(AppException.class, () -> service.refund("o"));

        assertEquals(BillingErrorCode.PAYMENT_ORDER_NOT_REFUNDABLE, e.getErrorCode());
        verify(subscriptions, never()).revoke(any(), any(), any());
    }

    @Test
    void revenueSeparatesPaidFromRefundedAndFillsEmptyDays() {
        LocalDate today = LocalDate.now();
        when(orders.findPaidBetween(any(), any(), any()))
                .thenReturn(List.of(
                        order(PaymentStatus.PAID, 99000, today.atTime(10, 0)),
                        order(PaymentStatus.PAID, 990000, today.atTime(11, 0)),
                        order(PaymentStatus.REFUNDED, 99000, today.minusDays(1).atTime(9, 0))));

        RevenueResponse r = service.revenue(today.minusDays(2), today);

        assertEquals(1089000, r.getTotalAmount());
        assertEquals(2, r.getOrderCount());
        assertEquals(99000, r.getRefundedAmount());
        assertEquals(1, r.getRefundedCount());
        assertEquals(3, r.getByDay().size());
        assertEquals(1089000, r.getByDay().get(2).amount());
        assertEquals(0, r.getByDay().get(0).amount());
        assertEquals("PRO", r.getByPlan().get(0).planCode());
        assertEquals(2, r.getByPlan().get(0).count());
    }

    @Test
    void revenueRejectsTooLongOrReversedRange() {
        LocalDate today = LocalDate.now();

        assertEquals(
                BillingErrorCode.PAYMENT_RANGE_INVALID,
                assertThrows(AppException.class, () -> service.revenue(today.minusDays(400), today))
                        .getErrorCode());
        assertEquals(
                BillingErrorCode.PAYMENT_RANGE_INVALID,
                assertThrows(AppException.class, () -> service.revenue(today, today.minusDays(1)))
                        .getErrorCode());
    }
}
