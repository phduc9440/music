package com.ptit.music_be.service.payment.impl;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.transaction.PlatformTransactionManager;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ptit.music_be.dto.enums.billing.BillingPeriod;
import com.ptit.music_be.dto.enums.billing.PaymentEventSource;
import com.ptit.music_be.dto.enums.billing.PaymentProviderType;
import com.ptit.music_be.dto.enums.billing.PaymentStatus;
import com.ptit.music_be.dto.enums.billing.SubscriptionSource;
import com.ptit.music_be.dto.request.billing.CreatePaymentOrderRequest;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.PaymentOrder;
import com.ptit.music_be.entity.Plan;
import com.ptit.music_be.event.PlanActivatedByPaymentEvent;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.BillingErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.billing.PaymentOrderRepository;
import com.ptit.music_be.repository.billing.PlanRepository;
import com.ptit.music_be.service.billing.SubscriptionService;
import com.ptit.music_be.service.payment.PaymentEventService;
import com.ptit.music_be.service.payment.PaymentProvider;
import com.ptit.music_be.service.payment.PaymentProvider.PaymentCallback;
import com.ptit.music_be.service.payment.PaymentService.IpnResult;

class PaymentServiceImplTest {

    private final PaymentOrderRepository orders = mock(PaymentOrderRepository.class);
    private final PlanRepository plans = mock(PlanRepository.class);
    private final org.springframework.context.ApplicationEventPublisher publisher =
            mock(org.springframework.context.ApplicationEventPublisher.class);
    private final MemberRepository members = mock(MemberRepository.class);
    private final SubscriptionService subscriptions = mock(SubscriptionService.class);
    private final PaymentProvider provider = mock(PaymentProvider.class);
    private PaymentServiceImpl service;

    private final Member buyer = Member.builder().id("m").email("a@x.com").build();
    private final Plan pro = Plan.builder()
            .id("p")
            .code("PRO")
            .name("Pro")
            .priceMonth(99000)
            .priceYear(990000)
            .build();
    private PaymentOrder order;
    private final PlatformTransactionManager txManager = mock(PlatformTransactionManager.class);
    private final PaymentEventService events = mock(PaymentEventService.class);

    /** Đơn quá hạn mà job đối soát sẽ thấy: chỉ mã, rồi đọc lại đơn trong giao dịch riêng. */
    private void overdue(String... codes) {
        order.setExpiresAt(LocalDateTime.now().minusMinutes(1));
        when(orders.findCodesByStatusAndExpiresAtBefore(eq(PaymentStatus.PENDING), any()))
                .thenReturn(List.of(codes));
        when(orders.findByOrderCode("MU1")).thenReturn(Optional.of(order));
    }

    @BeforeEach
    void setUp() {
        when(provider.type()).thenReturn(PaymentProviderType.VNPAY);
        when(provider.isConfigured()).thenReturn(true);
        service = new PaymentServiceImpl(
                orders,
                plans,
                members,
                subscriptions,
                publisher,
                events,
                new ObjectMapper(),
                List.of(provider),
                txManager);
        order = PaymentOrder.builder()
                .orderCode("MU1")
                .member(buyer)
                .plan(pro)
                .period(BillingPeriod.MONTH)
                .amount(99000)
                .provider(PaymentProviderType.VNPAY)
                .status(PaymentStatus.PENDING)
                .expiresAt(LocalDateTime.now().plusMinutes(10))
                .build();
        when(orders.findByOrderCodeForUpdate("MU1")).thenReturn(Optional.of(order));
        when(orders.findMemberIdByOrderCode("MU1")).thenReturn(Optional.of("m"));
        when(members.findByIdForUpdate("m")).thenReturn(Optional.of(buyer));
        when(members.findByEmailForUpdate("a@x.com")).thenReturn(Optional.of(buyer));
    }

    private void callback(boolean valid, String code, long amount, boolean success) {
        when(provider.parseCallback(any())).thenReturn(new PaymentCallback(valid, code, amount, "TXN1", success));
    }

    @Test
    void successfulIpnMarksPaidAndActivatesPlanOnce() {
        callback(true, "MU1", 99000, true);

        assertEquals(IpnResult.OK, service.handleIpn(PaymentProviderType.VNPAY, Map.of(), "9.9.9.9"));
        verify(publisher, times(1)).publishEvent(new PlanActivatedByPaymentEvent("m", "Pro", "MU1"));
        assertEquals(PaymentStatus.PAID, order.getStatus());
        assertEquals("TXN1", order.getProviderTxnId());
        verify(subscriptions)
                .activate(eq(buyer), eq(pro), eq(BillingPeriod.MONTH.duration()), eq(SubscriptionSource.PAYMENT));

        // Cổng gọi lại lần hai: không kích hoạt thêm
        assertEquals(IpnResult.ALREADY_CONFIRMED, service.handleIpn(PaymentProviderType.VNPAY, Map.of(), "9.9.9.9"));
        verify(subscriptions, times(1)).activate(any(), any(), any(), any());
    }

    @Test
    void ipnLocksMemberBeforeOrder() {
        callback(true, "MU1", 99000, true);

        service.handleIpn(PaymentProviderType.VNPAY, Map.of(), "9.9.9.9");

        // Thứ tự khóa member → order, giống createOrder: không deadlock
        var inOrder = org.mockito.Mockito.inOrder(orders, members);
        inOrder.verify(orders).findMemberIdByOrderCode("MU1");
        inOrder.verify(members).findByIdForUpdate("m");
        inOrder.verify(orders).findByOrderCodeForUpdate("MU1");
    }

    @Test
    void everyIpnAndReturnIsLoggedWithResultAndIp() {
        callback(false, null, 0, false);
        service.handleIpn(PaymentProviderType.VNPAY, Map.of("vnp_TxnRef", "MU1"), "9.9.9.9");
        verify(events).record(eq(PaymentEventSource.IPN), eq("MU1"), any(), eq("INVALID_SIGNATURE"), eq("9.9.9.9"));

        callback(true, "MU1", 99000, true);
        loginAsBuyer();
        when(orders.findByOrderCode("MU1")).thenReturn(Optional.of(order));
        service.confirmReturn(PaymentProviderType.VNPAY, Map.of("vnp_TxnRef", "MU1"), "8.8.8.8");
        verify(events).record(eq(PaymentEventSource.RETURN), eq("MU1"), any(), eq("OK"), eq("8.8.8.8"));
    }

    @Test
    void ipnThatFailsMidwayIsStillLoggedWithoutResult() {
        callback(true, "MU1", 99000, true);
        when(orders.findMemberIdByOrderCode("MU1")).thenThrow(new IllegalStateException("db down"));

        assertThrows(
                IllegalStateException.class,
                () -> service.handleIpn(PaymentProviderType.VNPAY, Map.of("vnp_TxnRef", "MU1"), "9.9.9.9"));
        verify(events).record(eq(PaymentEventSource.IPN), eq("MU1"), any(), eq(null), eq("9.9.9.9"));
    }

    @Test
    void reconcileLogsEveryGatewayQuery() {
        overdue("MU1");
        when(provider.queryTransaction(any()))
                .thenReturn(Optional.of(new PaymentCallback(true, "MU1", 99000, "TXN9", true)));

        service.expirePending();

        verify(events)
                .record(
                        eq(PaymentEventSource.QUERYDR),
                        eq("MU1"),
                        argThat(m -> Boolean.TRUE.equals(m.get("trusted"))),
                        eq("PAID"),
                        eq(null));
    }

    @Test
    void paymentSoonAfterAnotherPaidOrderOfSameMemberAlertsAdmins() {
        callback(true, "MU1", 99000, true);
        PaymentOrder earlier = PaymentOrder.builder()
                .orderCode("MU0")
                .member(buyer)
                .plan(pro)
                .status(PaymentStatus.PAID)
                .build();
        when(orders.findOtherPaidOfMember(eq("m"), any(), any(), any())).thenReturn(List.of(earlier));

        assertEquals(IpnResult.OK, service.handleIpn(PaymentProviderType.VNPAY, Map.of(), "9.9.9.9"));

        // Vẫn PAID và bật gói (tiền đã về), chỉ báo admin xem lại
        assertEquals(PaymentStatus.PAID, order.getStatus());
        verify(subscriptions, times(1)).activate(any(), any(), any(), any());
        verify(publisher).publishEvent(new com.ptit.music_be.event.PaymentNeedsReviewEvent("MU1", "a@x.com"));
    }

    @Test
    void invalidSignatureTouchesNothing() {
        callback(false, null, 0, false);

        assertEquals(IpnResult.INVALID_SIGNATURE, service.handleIpn(PaymentProviderType.VNPAY, Map.of(), "9.9.9.9"));
        verify(orders, never()).findByOrderCodeForUpdate(any());
        verify(subscriptions, never()).activate(any(), any(), any(), any());
    }

    @Test
    void wrongAmountIsRejectedAndOrderStaysPending() {
        callback(true, "MU1", 1000, true);

        assertEquals(IpnResult.INVALID_AMOUNT, service.handleIpn(PaymentProviderType.VNPAY, Map.of(), "9.9.9.9"));
        assertEquals(PaymentStatus.PENDING, order.getStatus());
        verify(subscriptions, never()).activate(any(), any(), any(), any());
    }

    @Test
    void unknownOrderIsReported() {
        callback(true, "NOPE", 99000, true);
        when(orders.findByOrderCodeForUpdate("NOPE")).thenReturn(Optional.empty());

        assertEquals(IpnResult.ORDER_NOT_FOUND, service.handleIpn(PaymentProviderType.VNPAY, Map.of(), "9.9.9.9"));
    }

    @Test
    void failedPaymentMarksFailedWithoutActivating() {
        callback(true, "MU1", 99000, false);

        assertEquals(IpnResult.OK, service.handleIpn(PaymentProviderType.VNPAY, Map.of(), "9.9.9.9"));
        assertEquals(PaymentStatus.FAILED, order.getStatus());
        assertNull(order.getProviderTxnId());
        verify(subscriptions, never()).activate(any(), any(), any(), any());
    }

    @Test
    void lateSuccessOnExpiredOrderStillActivates() {
        order.setStatus(PaymentStatus.EXPIRED);
        callback(true, "MU1", 99000, true);

        assertEquals(IpnResult.OK, service.handleIpn(PaymentProviderType.VNPAY, Map.of(), "9.9.9.9"));
        assertEquals(PaymentStatus.PAID, order.getStatus());
        verify(subscriptions).activate(any(), any(), any(), any());
    }

    @Test
    void refundedOrderIsNotReactivatedByRepeatedIpn() {
        order.setStatus(PaymentStatus.REFUNDED);
        callback(true, "MU1", 99000, true);

        assertEquals(IpnResult.ALREADY_CONFIRMED, service.handleIpn(PaymentProviderType.VNPAY, Map.of(), "9.9.9.9"));
        verify(subscriptions, never()).activate(any(), any(), any(), any());
    }

    @Test
    void createOrderFailsWhenProviderNotConfigured() {
        loginAsBuyer();
        when(provider.isConfigured()).thenReturn(false);

        AppException e = assertThrows(
                AppException.class,
                () -> service.createOrder(new CreatePaymentOrderRequest("PRO", BillingPeriod.MONTH, null), "1.1.1.1"));
        assertEquals(BillingErrorCode.PAYMENT_PROVIDER_UNAVAILABLE, e.getErrorCode());
    }

    @Test
    void freePlanCannotBePurchased() {
        loginAsBuyer();
        Plan free = Plan.builder().code("FREE").priceMonth(0).priceYear(0).build();
        when(plans.findByCode("FREE")).thenReturn(Optional.of(free));

        AppException e = assertThrows(
                AppException.class,
                () -> service.createOrder(new CreatePaymentOrderRequest("FREE", BillingPeriod.YEAR, null), "1.1.1.1"));
        assertEquals(BillingErrorCode.PAYMENT_PLAN_NOT_PURCHASABLE, e.getErrorCode());
    }

    @Test
    void expirePendingMarksOverdueOrders() {
        overdue("MU1");

        assertEquals(1, service.expirePending());
        assertEquals(PaymentStatus.EXPIRED, order.getStatus());
    }

    @Test
    void expirePendingDoesNotOverwriteOrderPaidByIpnWhileQueryingGateway() {
        overdue("MU1");
        // IPN commit PAID trong lúc job đang hỏi cổng (chưa giữ khóa)
        when(provider.queryTransaction(any())).thenAnswer(i -> {
            order.setStatus(PaymentStatus.PAID);
            return Optional.of(new PaymentCallback(true, "MU1", 99000, "TXN9", true));
        });

        assertEquals(0, service.expirePending());
        assertEquals(PaymentStatus.PAID, order.getStatus());
        verify(subscriptions, never()).activate(any(), any(), any(), any());
    }

    @Test
    void expirePendingQueriesGatewayBeforeTakingLocks() {
        overdue("MU1");
        when(provider.queryTransaction(any())).thenReturn(Optional.empty());

        service.expirePending();

        var inOrder = org.mockito.Mockito.inOrder(provider, members, orders);
        inOrder.verify(provider).queryTransaction(any());
        inOrder.verify(members).findByIdForUpdate("m");
        inOrder.verify(orders).findByOrderCodeForUpdate("MU1");
    }

    @Test
    void expirePendingSkipsOrderResumedMeanwhile() {
        overdue("MU1");
        when(provider.queryTransaction(any())).thenAnswer(i -> {
            order.setExpiresAt(LocalDateTime.now().plusMinutes(15));
            return Optional.of(new PaymentCallback(true, "MU1", 99000, null, false));
        });

        assertEquals(0, service.expirePending());
        assertEquals(PaymentStatus.PENDING, order.getStatus());
    }

    @Test
    void expirePendingFailureOfOneOrderDoesNotStopTheOthers() {
        overdue("BROKEN", "MU1");
        when(orders.findByOrderCode("BROKEN")).thenThrow(new IllegalStateException("db"));

        assertEquals(1, service.expirePending());
        assertEquals(PaymentStatus.EXPIRED, order.getStatus());
    }

    @Test
    void expirePendingActivatesPlanWhenGatewayReportsPayment() {
        overdue("MU1");
        when(provider.queryTransaction(order))
                .thenReturn(Optional.of(new PaymentCallback(true, "MU1", 99000, "TXN9", true)));

        service.expirePending();

        assertEquals(PaymentStatus.PAID, order.getStatus());
        verify(subscriptions, times(1)).activate(any(), any(), any(), eq(SubscriptionSource.PAYMENT));
    }

    /** Cổng lỗi: đơn giữ PENDING, lần chạy sau hỏi lại và bật gói khi cổng báo đã trả. */
    @Test
    void expirePendingAsksAgainWhenGatewayDoesNotAnswer() {
        overdue("MU1");
        when(provider.queryTransaction(order))
                .thenThrow(new PaymentProvider.NoAnswerException("mã 99"))
                .thenReturn(Optional.of(new PaymentCallback(true, "MU1", 99000, "TXN9", true)));

        assertEquals(0, service.expirePending());
        assertEquals(PaymentStatus.PENDING, order.getStatus());
        verify(events).record(any(), eq("MU1"), any(), eq("NO_ANSWER"), any());

        assertEquals(1, service.expirePending());
        assertEquals(PaymentStatus.PAID, order.getStatus());
        verify(subscriptions, times(1)).activate(any(), any(), any(), eq(SubscriptionSource.PAYMENT));
    }

    @Test
    void expirePendingGivesUpAfterRetryWindow() {
        overdue("MU1");
        order.setExpiresAt(
                LocalDateTime.now().minus(PaymentServiceImpl.QUERY_RETRY_WINDOW).minusMinutes(1));
        when(provider.queryTransaction(order)).thenThrow(new PaymentProvider.NoAnswerException("mã 99"));

        assertEquals(1, service.expirePending());
        assertEquals(PaymentStatus.EXPIRED, order.getStatus());
    }

    /** Mua lại khi đơn cũ quá hạn còn chờ đối soát: tạo đơn mới, không đóng đơn cũ trước khi hỏi được cổng. */
    @Test
    void buyingAgainLeavesOverdueOrderForReconcileJob() {
        loginAsBuyer();
        order.setExpiresAt(LocalDateTime.now().minusMinutes(1));
        when(plans.findByCode("PRO")).thenReturn(Optional.of(pro));
        when(orders.findByMemberEmailOrderByCreatedAtDesc("a@x.com")).thenReturn(List.of(order));
        when(orders.save(any())).thenAnswer(i -> i.getArgument(0));
        when(provider.createPayment(any(), any())).thenReturn(new PaymentProvider.PaymentInit("https://pay/url"));

        var result = service.createOrder(new CreatePaymentOrderRequest("PRO", BillingPeriod.MONTH, null), "1.1.1.1");

        assertEquals(PaymentStatus.PENDING, order.getStatus());
        org.junit.jupiter.api.Assertions.assertNotEquals("MU1", result.getOrderCode());
    }

    @Test
    void expirePendingIgnoresGatewayAnswerWithWrongAmount() {
        overdue("MU1");
        when(provider.queryTransaction(order))
                .thenReturn(Optional.of(new PaymentCallback(true, "MU1", 1000, "TXN9", true)));

        service.expirePending();

        assertEquals(PaymentStatus.EXPIRED, order.getStatus());
        verify(subscriptions, never()).activate(any(), any(), any(), any());
    }

    @AfterEach
    void clearSecurity() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void confirmReturnWithValidSignatureActivatesPlanAndReturnsOrder() {
        SecurityContextHolder.getContext()
                .setAuthentication(new UsernamePasswordAuthenticationToken("a@x.com", null, List.of()));
        when(orders.findByOrderCode("MU1")).thenReturn(Optional.of(order));
        callback(true, "MU1", 99000, true);

        var result = service.confirmReturn(PaymentProviderType.VNPAY, Map.of("vnp_TxnRef", "MU1"), "8.8.8.8");

        assertEquals("PAID", result.getStatus());
        verify(subscriptions, times(1)).activate(any(), any(), any(), eq(SubscriptionSource.PAYMENT));
    }

    @Test
    void confirmReturnWithBadSignatureIsRejected() {
        callback(false, null, 0, false);

        assertThrows(
                AppException.class,
                () -> service.confirmReturn(PaymentProviderType.VNPAY, Map.of("vnp_TxnRef", "MU1"), "8.8.8.8"));
        verify(subscriptions, never()).activate(any(), any(), any(), any());
    }

    private void loginAsBuyer() {
        SecurityContextHolder.getContext()
                .setAuthentication(new UsernamePasswordAuthenticationToken("a@x.com", null, List.of()));
    }

    @Test
    void buyingSamePlanAgainReusesPendingOrderInsteadOfCreatingSecondRow() {
        loginAsBuyer();
        when(plans.findByCode("PRO")).thenReturn(Optional.of(pro));
        when(members.findByEmailForUpdate("a@x.com")).thenReturn(Optional.of(buyer));
        when(orders.findByMemberEmailOrderByCreatedAtDesc("a@x.com")).thenReturn(List.of(order));
        when(provider.createPayment(any(), any())).thenReturn(new PaymentProvider.PaymentInit("https://pay/url"));

        var result = service.createOrder(new CreatePaymentOrderRequest("PRO", BillingPeriod.MONTH, null), "1.1.1.1");

        assertEquals("MU1", result.getOrderCode());
        assertEquals("https://pay/url", result.getPayUrl());
        verify(orders, never()).save(argThat(o -> !o.getOrderCode().equals("MU1")));
    }

    @Test
    void createOrderLocksBuyerBeforeAnyOtherRead() {
        loginAsBuyer();
        when(plans.findByCode("PRO")).thenReturn(Optional.of(pro));
        when(orders.findByMemberEmailOrderByCreatedAtDesc("a@x.com")).thenReturn(List.of(order));
        when(provider.createPayment(any(), any())).thenReturn(new PaymentProvider.PaymentInit("https://pay/url"));

        service.createOrder(new CreatePaymentOrderRequest("PRO", BillingPeriod.MONTH, null), "1.1.1.1");

        // P-01: bấm mua 2 lần thì lần sau chờ khóa member rồi mới đọc đơn, thấy đơn PENDING vừa tạo
        var inOrder = org.mockito.Mockito.inOrder(members, plans, orders);
        inOrder.verify(members).findByEmailForUpdate("a@x.com");
        inOrder.verify(plans).findByCode("PRO");
        inOrder.verify(orders).findByMemberEmailOrderByCreatedAtDesc("a@x.com");
        verify(members, never()).findByEmail(any());
    }

    @Test
    void resumeLocksBuyerBeforeOrderAndHidesOthersOrders() {
        loginAsBuyer();
        when(provider.createPayment(any(), any())).thenReturn(new PaymentProvider.PaymentInit("https://pay/again"));

        service.resumeOrder("MU1", "1.1.1.1");

        var inOrder = org.mockito.Mockito.inOrder(members, orders);
        inOrder.verify(members).findByEmailForUpdate("a@x.com");
        inOrder.verify(orders).findByOrderCodeForUpdate("MU1");

        order.setMember(Member.builder().id("other").email("b@x.com").build());
        AppException e = assertThrows(AppException.class, () -> service.resumeOrder("MU1", "1.1.1.1"));
        assertEquals(BillingErrorCode.PAYMENT_ORDER_NOT_EXISTED, e.getErrorCode());
    }

    @Test
    void buyingDifferentPlanLeavesOldPendingOrderForReconcileJob() {
        loginAsBuyer();
        Plan team = Plan.builder()
                .id("t")
                .code("TEAM")
                .name("Team")
                .priceMonth(199000)
                .priceYear(1990000)
                .build();
        when(plans.findByCode("TEAM")).thenReturn(Optional.of(team));
        when(members.findByEmailForUpdate("a@x.com")).thenReturn(Optional.of(buyer));
        when(orders.findByMemberEmailOrderByCreatedAtDesc("a@x.com")).thenReturn(List.of(order));
        when(orders.save(any())).thenAnswer(i -> i.getArgument(0));
        when(provider.createPayment(any(), any())).thenReturn(new PaymentProvider.PaymentInit("https://pay/url"));

        var result = service.createOrder(new CreatePaymentOrderRequest("TEAM", BillingPeriod.MONTH, null), "1.1.1.1");

        assertEquals(PaymentStatus.PENDING, order.getStatus());
        assertEquals("TEAM", result.getPlanCode());
    }

    @Test
    void resumeReturnsPayUrlForPendingOrderAndRejectsExpiredOne() {
        loginAsBuyer();
        when(provider.createPayment(any(), any())).thenReturn(new PaymentProvider.PaymentInit("https://pay/again"));

        assertEquals("https://pay/again", service.resumeOrder("MU1", "1.1.1.1").getPayUrl());

        order.setStatus(PaymentStatus.EXPIRED);
        AppException e = assertThrows(AppException.class, () -> service.resumeOrder("MU1", "1.1.1.1"));
        assertEquals(BillingErrorCode.PAYMENT_ORDER_NOT_PAYABLE, e.getErrorCode());
    }

    @Test
    void historyHidesAbandonedOrders() {
        loginAsBuyer();
        PaymentOrder expired = PaymentOrder.builder()
                .orderCode("MU2")
                .member(buyer)
                .plan(pro)
                .period(BillingPeriod.MONTH)
                .amount(99000)
                .provider(PaymentProviderType.VNPAY)
                .status(PaymentStatus.EXPIRED)
                .expiresAt(LocalDateTime.now().minusDays(1))
                .build();
        when(orders.findByMemberEmailOrderByCreatedAtDesc("a@x.com")).thenReturn(List.of(order, expired));

        var history = service.listMyOrders();

        assertEquals(1, history.size());
        assertEquals("MU1", history.get(0).getOrderCode());
    }

    @Test
    void orderIsRenewalOnlyWhenBuyerAlreadyHasThatPlan() {
        loginAsBuyer();
        when(plans.findByCode("PRO")).thenReturn(Optional.of(pro));
        when(members.findByEmailForUpdate("a@x.com")).thenReturn(Optional.of(buyer));
        when(orders.findByMemberEmailOrderByCreatedAtDesc("a@x.com")).thenReturn(List.of());
        when(orders.save(any())).thenAnswer(i -> i.getArgument(0));
        when(provider.createPayment(any(), any())).thenReturn(new PaymentProvider.PaymentInit("https://pay/url"));
        var request = new CreatePaymentOrderRequest("PRO", BillingPeriod.MONTH, null);

        when(subscriptions.holdsPlan("m", pro.getId())).thenReturn(false);
        assertEquals("NEW", service.createOrder(request, "1.1.1.1").getKind());

        // Có gói Pro (kể cả khi gói chính là gói team cao hơn) thì mua Pro là gia hạn
        when(subscriptions.holdsPlan("m", pro.getId())).thenReturn(true);
        assertEquals("RENEW", service.createOrder(request, "1.1.1.1").getKind());
    }

    @Test
    void superAdminCannotBuyAndAdminCannotBuyPro() {
        when(plans.findByCode("PRO")).thenReturn(Optional.of(pro));
        when(members.findByEmailForUpdate(any())).thenReturn(Optional.of(buyer));
        var request = new CreatePaymentOrderRequest("PRO", BillingPeriod.MONTH, null);

        SecurityContextHolder.getContext()
                .setAuthentication(new org.springframework.security.authentication.TestingAuthenticationToken(
                        "boss@x.com", "x", "ROLE_ADMIN", "ROLE_SUPER_ADMIN"));
        AppException e = assertThrows(AppException.class, () -> service.createOrder(request, "1.1.1.1"));
        assertEquals(BillingErrorCode.PAYMENT_NOT_NEEDED, e.getErrorCode());

        SecurityContextHolder.getContext()
                .setAuthentication(new org.springframework.security.authentication.TestingAuthenticationToken(
                        "mod@x.com", "x", "ROLE_ADMIN"));
        e = assertThrows(AppException.class, () -> service.createOrder(request, "1.1.1.1"));
        assertEquals(BillingErrorCode.PAYMENT_NOT_NEEDED, e.getErrorCode());
    }

    @Test
    void bannedMemberCannotBuy() {
        loginAsBuyer();
        when(plans.findByCode("PRO")).thenReturn(Optional.of(pro));
        when(members.findByEmailForUpdate("a@x.com")).thenReturn(Optional.of(buyer));
        when(subscriptions.planBannedUntil("m", "PRO"))
                .thenReturn(LocalDateTime.now().plusMonths(1));

        AppException e = assertThrows(
                AppException.class,
                () -> service.createOrder(new CreatePaymentOrderRequest("PRO", BillingPeriod.MONTH, null), "1.1.1.1"));
        assertEquals(BillingErrorCode.PLAN_BANNED, e.getErrorCode());
    }
}
