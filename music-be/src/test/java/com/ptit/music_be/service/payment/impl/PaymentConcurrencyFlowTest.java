package com.ptit.music_be.service.payment.impl;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.util.ReflectionTestUtils;

import com.ptit.music_be.dto.enums.auth.MemberStatus;
import com.ptit.music_be.dto.enums.billing.BillingPeriod;
import com.ptit.music_be.dto.enums.billing.PaymentKind;
import com.ptit.music_be.dto.enums.billing.PaymentProviderType;
import com.ptit.music_be.dto.enums.billing.PaymentStatus;
import com.ptit.music_be.dto.request.billing.CreatePaymentOrderRequest;
import com.ptit.music_be.dto.response.billing.PaymentOrderResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.PaymentOrder;
import com.ptit.music_be.entity.Plan;
import com.ptit.music_be.entity.Subscription;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.billing.PaymentOrderRepository;
import com.ptit.music_be.repository.billing.PlanRepository;
import com.ptit.music_be.repository.billing.SubscriptionRepository;
import com.ptit.music_be.service.payment.PaymentProvider;
import com.ptit.music_be.service.payment.PaymentProvider.PaymentCallback;
import com.ptit.music_be.service.payment.PaymentProvider.PaymentInit;
import com.ptit.music_be.service.payment.PaymentService;
import com.ptit.music_be.service.payment.PaymentService.IpnResult;

/**
 * Các kịch bản đồng thời của thanh toán (mục 2.3 trong plan rà soát 02/12) chạy trên MySQL thật: nhiều luồng được thả
 * cùng lúc bằng CountDownLatch, mỗi luồng một giao dịch như request thật. Cổng VNPay được thay bằng mock: chữ ký coi là
 * đúng khi tham số {@code sig=ok}. Mỗi ca dùng một thành viên mới tạo, xóa sạch sau ca.
 */
@SpringBootTest
class PaymentConcurrencyFlowTest {

    private static final int THREADS = 8;
    private static final long PRO_MONTH = 99000;

    @Autowired
    PaymentService payments;

    @Autowired
    PaymentOrderRepository orderRepository;

    @Autowired
    SubscriptionRepository subscriptionRepository;

    @Autowired
    MemberRepository memberRepository;

    @Autowired
    PlanRepository planRepository;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    com.ptit.music_be.service.admin.AdminPaymentService adminPayments;

    /** Cổng giả thay cho VnPayProvider trong bean PaymentServiceImpl thật, chỉ trong lúc chạy ca. */
    private final PaymentProvider vnpay = mock(PaymentProvider.class);

    private Map<PaymentProviderType, PaymentProvider> providers;
    private PaymentProvider realVnpay;
    private Member buyer;
    private Plan pro;

    @BeforeEach
    void setUp() {
        pro = planRepository.findByCode("PRO").orElseThrow();
        buyer = memberRepository.save(Member.builder()
                .email("race-" + UUID.randomUUID() + "@test.local")
                .fullName("Race test")
                .status(MemberStatus.ACTIVE)
                .build());
        when(vnpay.type()).thenReturn(PaymentProviderType.VNPAY);
        when(vnpay.isConfigured()).thenReturn(true);
        when(vnpay.createPayment(any(), any())).thenReturn(new PaymentInit("https://sandbox/pay"));
        when(vnpay.parseCallback(any())).thenAnswer(i -> {
            Map<String, String> p = i.getArgument(0);
            return new PaymentCallback(
                    "ok".equals(p.get("sig")),
                    p.get("vnp_TxnRef"),
                    Long.parseLong(p.getOrDefault("amount", "0")),
                    p.get("txn"),
                    "00".equals(p.get("code")));
        });
        when(vnpay.queryTransaction(any())).thenReturn(Optional.empty());
        providers = providersOfService();
        realVnpay = providers.put(PaymentProviderType.VNPAY, vnpay);
    }

    @AfterEach
    void cleanUp() {
        SecurityContextHolder.clearContext();
        if (providers != null) {
            providers.put(PaymentProviderType.VNPAY, realVnpay);
        }
        if (buyer != null) {
            String id = buyer.getId();
            jdbc.update("DELETE FROM notifications WHERE recipient_id = ?", id);
            jdbc.update(
                    "DELETE FROM notifications WHERE type = 'PAYMENT_NEEDS_REVIEW' AND params LIKE ?",
                    "%" + buyer.getEmail() + "%");
            jdbc.update(
                    "DELETE FROM payment_events WHERE order_id IN (SELECT id FROM payment_orders WHERE member_id = ?)",
                    id);
            jdbc.update("DELETE FROM subscriptions WHERE member_id = ?", id);
            jdbc.update("DELETE FROM payment_orders WHERE member_id = ?", id);
            jdbc.update("DELETE FROM members WHERE id = ?", id);
        }
    }

    // ------------------------------------------------------------------------------------------------ các kịch bản

    /** Ca 1 (P-01): bấm mua nhiều lần cùng lúc → đúng một đơn PENDING, mọi lần bấm nhận cùng một mã đơn. */
    @Test
    void concurrentCreateOrderMakesExactlyOnePendingOrder() throws Exception {
        List<Object> results = race(
                THREADS,
                () -> asBuyer(() -> payments.createOrder(
                        new CreatePaymentOrderRequest("PRO", BillingPeriod.MONTH, null), "1.1.1.1")));

        List<PaymentOrder> pending = ordersWith(PaymentStatus.PENDING);
        assertEquals(1, pending.size(), "chỉ được có một đơn PENDING");
        for (Object r : results) {
            assertEquals(pending.get(0).getOrderCode(), ((PaymentOrderResponse) r).getOrderCode());
        }
    }

    /** Ca 2: IPN thành công của cùng một đơn đến nhiều lần cùng lúc → PAID một lần, gói cộng đúng một kỳ. */
    @Test
    void concurrentSuccessfulIpnActivatesPlanOnce() throws Exception {
        PaymentOrder order = pendingOrder(LocalDateTime.now().plusMinutes(15));

        List<Object> results =
                race(THREADS, () -> payments.handleIpn(PaymentProviderType.VNPAY, paid(order, "TXN-A"), "203.0.113.1"));

        assertEquals(1, results.stream().filter(IpnResult.OK::equals).count());
        assertEquals(
                THREADS - 1,
                results.stream().filter(IpnResult.ALREADY_CONFIRMED::equals).count(),
                "các IPN còn lại nhận mã 02");
        assertOnePaidPeriod(order, 1);
        // P-05: mỗi lần IPN đến là một dòng nhật ký, kết quả khớp mã đã trả cho cổng
        assertEquals(1, eventCount(order, "IPN", "OK"));
        assertEquals(THREADS - 1, eventCount(order, "IPN", "ALREADY_CONFIRMED"));
        // P-06: thông báo "thanh toán thành công" gửi sau commit, đúng một lần
        assertEquals(
                1,
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM notifications WHERE recipient_id = ? AND type = 'PLAN_ACTIVATED'",
                        Integer.class,
                        buyer.getId()));
    }

    /** Ca 3: IPN và trang return của cùng đơn đến cùng lúc → như ca 2. */
    @Test
    void concurrentIpnAndReturnActivatePlanOnce() throws Exception {
        PaymentOrder order = pendingOrder(LocalDateTime.now().plusMinutes(15));

        List<Callable<Object>> tasks = new ArrayList<>();
        for (int i = 0; i < THREADS; i++) {
            tasks.add(
                    i % 2 == 0
                            ? () -> payments.handleIpn(PaymentProviderType.VNPAY, paid(order, "TXN-B"), "203.0.113.1")
                            : () -> asBuyer(() -> payments.confirmReturn(
                                    PaymentProviderType.VNPAY, paid(order, "TXN-B"), "198.51.100.7")));
        }
        List<Object> results = race(tasks);

        for (Object r : results) {
            if (r instanceof PaymentOrderResponse response) {
                assertEquals("PAID", response.getStatus(), "trang return luôn thấy đơn đã trả");
            }
        }
        assertOnePaidPeriod(order, 1);
    }

    /**
     * Ca 4 (P-03): job đối soát đã lấy danh sách hai đơn quá hạn và đang chờ cổng trả lời về đơn thứ nhất; trong lúc đó
     * IPN trả tiền đơn thứ hai và commit. Khi job tới đơn thứ hai: đơn phải vẫn PAID (không bị ghi đè EXPIRED) và gói
     * chỉ được cộng một kỳ, dù cổng có báo "đã trả" cho đơn đó hay không.
     */
    @Test
    void ipnCommittedWhileReconcileJobRunsIsNotOverwritten() throws Exception {
        for (boolean gatewayAnswers : new boolean[] {true, false}) {
            PaymentOrder a = pendingOrder(LocalDateTime.now().minusMinutes(1));
            PaymentOrder b = pendingOrder(LocalDateTime.now().minusMinutes(1));
            Map<String, PaymentOrder> ours = Map.of(a.getOrderCode(), a, b.getOrderCode(), b);
            CountDownLatch firstQueryStarted = new CountDownLatch(1);
            AtomicReference<String> firstAsked = new AtomicReference<>();
            doAnswer(i -> {
                        PaymentOrder asked = i.getArgument(0);
                        if (!ours.containsKey(asked.getOrderCode())) {
                            return Optional.empty(); // đơn quá hạn khác còn trong DB test
                        }
                        if (firstAsked.compareAndSet(null, asked.getOrderCode())) {
                            firstQueryStarted.countDown();
                            Thread.sleep(500); // querydr chậm ở đơn thứ nhất
                            return Optional.empty();
                        }
                        return gatewayAnswers
                                ? Optional.of(new PaymentCallback(
                                        true, asked.getOrderCode(), PRO_MONTH, "TXN-Q-" + gatewayAnswers, true))
                                : Optional.empty();
                    })
                    .when(vnpay)
                    .queryTransaction(any());

            List<Object> results = race(List.of(() -> payments.expirePending(), () -> {
                assertTrue(firstQueryStarted.await(10, TimeUnit.SECONDS), "job không hỏi cổng");
                PaymentOrder other = ours.get(firstAsked.get()) == a ? b : a;
                return payments.handleIpn(
                        PaymentProviderType.VNPAY, paid(other, "TXN-C-" + gatewayAnswers), "203.0.113.1");
            }));

            assertEquals(IpnResult.OK, results.get(1));
            PaymentOrder other = ours.get(firstAsked.get()) == a ? b : a;
            assertOnePaidPeriod(other, 1);
            assertEquals(
                    PaymentStatus.EXPIRED,
                    orderRepository
                            .findByOrderCode(firstAsked.get())
                            .orElseThrow()
                            .getStatus());
            // P-05: lần hỏi cổng về đơn thứ nhất có nhật ký; đơn thứ hai đã PAID trước khi job tới nên không hỏi cổng,
            // còn lần IPN của nó có nhật ký OK
            assertEquals(1, eventCount(ours.get(firstAsked.get()), "QUERYDR", "EXPIRED"));
            assertEquals(0, eventCount(other, "QUERYDR", "ALREADY_HANDLED"));
            assertEquals(1, eventCount(other, "IPN", "OK"));
            jdbc.update("DELETE FROM subscriptions WHERE member_id = ?", buyer.getId());
        }
    }

    /** Ca 5 (P-02): IPN của hai đơn khác nhau của cùng người đến cùng lúc → một dòng ACTIVE, hạn cộng đủ hai kỳ. */
    @Test
    void concurrentIpnOfTwoOrdersOfSameMemberAddsBothPeriods() throws Exception {
        PaymentOrder first = pendingOrder(LocalDateTime.now().plusMinutes(15));
        PaymentOrder second = pendingOrder(LocalDateTime.now().plusMinutes(15));

        List<Object> results = race(List.of(
                () -> payments.handleIpn(PaymentProviderType.VNPAY, paid(first, "TXN-D1"), "203.0.113.1"),
                () -> payments.handleIpn(PaymentProviderType.VNPAY, paid(second, "TXN-D2"), "203.0.113.1")));

        assertEquals(List.of(IpnResult.OK, IpnResult.OK), results);
        List<Subscription> active = subscriptionRepository.findCurrent(buyer.getId(), LocalDateTime.now());
        assertEquals(1, active.size(), "không được có hai dòng ACTIVE cùng gói");
        assertAbout(LocalDateTime.now().plusMonths(2), active.get(0).getExpiresAt());

        // P-04: hai đơn trả sát nhau → cả hai hiện ở bộ lọc "cần xem lại", và quản trị viên được báo
        SecurityContextHolder.getContext()
                .setAuthentication(new TestingAuthenticationToken("admin@music.com", "x", "ROLE_SUPER_ADMIN"));
        var flagged = adminPayments.orders(null, null, true, 0, 100).getContent().stream()
                .filter(o -> buyer.getEmail().equals(o.getMemberEmail()))
                .toList();
        assertEquals(2, flagged.size());
        assertTrue(flagged.stream().allMatch(o -> Boolean.TRUE.equals(o.getNeedsReview())));
        assertTrue(
                jdbc.queryForObject(
                                "SELECT COUNT(*) FROM notifications WHERE type = 'PAYMENT_NEEDS_REVIEW'"
                                        + " AND (params LIKE ? OR params LIKE ?)",
                                Integer.class,
                                "%" + first.getOrderCode() + "%",
                                "%" + second.getOrderCode() + "%")
                        > 0,
                "quản trị viên phải được báo");
    }

    /**
     * Khách trả đơn A nhưng kết quả chưa về, rồi mua và trả gói khác (B). A không bị đóng; job hỏi cổng, thấy đã trả thì
     * PAID. Xác nhận cách nhau hơn 30 phút vẫn phải gắn cờ cần xem lại cho cả hai.
     */
    @Test
    void paidOrderIsStillReconciledAfterBuyingAnotherPlan() throws Exception {
        PaymentOrder a = pendingOrder(LocalDateTime.now().plusMinutes(10));
        String codeB = asBuyer(() -> payments.createOrder(
                        new CreatePaymentOrderRequest("STUDENT", BillingPeriod.MONTH, null), "1.1.1.1"))
                .getOrderCode();
        assertEquals(2, ordersWith(PaymentStatus.PENDING).size(), "mua gói khác không được đóng đơn A");
        PaymentOrder b = orderRepository.findByOrderCode(codeB).orElseThrow();
        assertEquals(IpnResult.OK, payments.handleIpn(PaymentProviderType.VNPAY, paid(b, "TXN-E-B"), "203.0.113.1"));

        // Lùi giờ: A hết hạn 3 giờ trước, B đã trả 2 giờ trước
        LocalDateTime now = LocalDateTime.now();
        a.setExpiresAt(now.minusHours(3));
        orderRepository.save(a);
        PaymentOrder paidB = orderRepository.findByOrderCode(codeB).orElseThrow();
        paidB.setPaidAt(now.minusHours(2));
        paidB.setExpiresAt(now.minusHours(2).plusMinutes(10));
        orderRepository.save(paidB);
        doAnswer(i -> {
                    PaymentOrder asked = i.getArgument(0);
                    return asked.getOrderCode().equals(a.getOrderCode())
                            ? Optional.of(new PaymentCallback(true, a.getOrderCode(), PRO_MONTH, "TXN-E-A", true))
                            : Optional.empty();
                })
                .when(vnpay)
                .queryTransaction(any());
        payments.expirePending();

        assertOnePaidPeriod(a, 1);
        SecurityContextHolder.getContext()
                .setAuthentication(new TestingAuthenticationToken("admin@music.com", "x", "ROLE_SUPER_ADMIN"));
        var flagged = adminPayments.orders(null, null, true, 0, 100).getContent().stream()
                .filter(o -> buyer.getEmail().equals(o.getMemberEmail()))
                .toList();
        assertEquals(2, flagged.size());
        assertTrue(flagged.stream().allMatch(o -> Boolean.TRUE.equals(o.getNeedsReview())));
        assertEquals(
                1,
                jdbc.queryForObject(
                        "SELECT COUNT(DISTINCT params) FROM notifications WHERE type = 'PAYMENT_NEEDS_REVIEW'"
                                + " AND params LIKE ?",
                        Integer.class,
                        "%" + a.getOrderCode() + "%"));
    }

    /**
     * Ca 6: 100 IPN sai chữ ký hoặc sai số tiền đến cùng lúc → đơn vẫn PENDING, không bật gói, và đủ 100 dòng nhật ký
     * (P-05) kèm IP gửi.
     */
    @Test
    void floodOfForgedIpnChangesNothing() throws Exception {
        PaymentOrder order = pendingOrder(LocalDateTime.now().plusMinutes(15));
        Map<String, String> badSignature = new HashMap<>(paid(order, "TXN-E1"));
        badSignature.put("sig", "forged");
        Map<String, String> wrongAmount = new HashMap<>(paid(order, "TXN-E2"));
        wrongAmount.put("amount", "1000");

        List<Callable<Object>> tasks = new ArrayList<>();
        for (int i = 0; i < 100; i++) {
            Map<String, String> params = i % 2 == 0 ? badSignature : wrongAmount;
            tasks.add(() -> payments.handleIpn(PaymentProviderType.VNPAY, params, "203.0.113.1"));
        }
        List<Object> results = race(tasks, 20);

        assertEquals(
                50, results.stream().filter(IpnResult.INVALID_SIGNATURE::equals).count());
        assertEquals(
                50, results.stream().filter(IpnResult.INVALID_AMOUNT::equals).count());
        PaymentOrder after =
                orderRepository.findByOrderCode(order.getOrderCode()).orElseThrow();
        assertEquals(PaymentStatus.PENDING, after.getStatus());
        assertEquals(null, after.getProviderTxnId());
        assertTrue(subscriptionRepository
                .findCurrent(buyer.getId(), LocalDateTime.now())
                .isEmpty());
        assertEquals(50, eventCount(order, "IPN", "INVALID_SIGNATURE"));
        assertEquals(50, eventCount(order, "IPN", "INVALID_AMOUNT"));
        assertEquals(
                100,
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM payment_events e JOIN payment_orders o ON o.id = e.order_id"
                                + " WHERE o.order_code = ? AND e.client_ip = '203.0.113.1'",
                        Integer.class,
                        order.getOrderCode()));
    }

    // ------------------------------------------------------------------------------------------------ tiện ích

    @SuppressWarnings("unchecked")
    private Map<PaymentProviderType, PaymentProvider> providersOfService() {
        return (Map<PaymentProviderType, PaymentProvider>)
                ReflectionTestUtils.getField((Object) AopTestUtils.getTargetObject(payments), "providers");
    }

    private PaymentOrder pendingOrder(LocalDateTime expiresAt) {
        return orderRepository.save(PaymentOrder.builder()
                .orderCode(
                        "RACE" + UUID.randomUUID().toString().replace("-", "").substring(0, 16))
                .member(buyer)
                .plan(pro)
                .period(BillingPeriod.MONTH)
                .kind(PaymentKind.NEW)
                .amount(PRO_MONTH)
                .provider(PaymentProviderType.VNPAY)
                .status(PaymentStatus.PENDING)
                .expiresAt(expiresAt)
                .build());
    }

    /** Tham số IPN "đã trả tiền" hợp lệ cho đơn. */
    private static Map<String, String> paid(PaymentOrder order, String txn) {
        return Map.of(
                "vnp_TxnRef",
                order.getOrderCode(),
                "amount",
                String.valueOf(order.getAmount()),
                "txn",
                txn,
                "code",
                "00",
                "sig",
                "ok");
    }

    private int eventCount(PaymentOrder order, String source, String result) {
        return jdbc.queryForObject(
                "SELECT COUNT(*) FROM payment_events e JOIN payment_orders o ON o.id = e.order_id"
                        + " WHERE o.order_code = ? AND e.source = ? AND e.result = ?",
                Integer.class,
                order.getOrderCode(),
                source,
                result);
    }

    private List<PaymentOrder> ordersWith(PaymentStatus status) {
        return orderRepository.findByMemberEmailOrderByCreatedAtDesc(buyer.getEmail()).stream()
                .filter(o -> o.getStatus() == status)
                .toList();
    }

    /** Đơn đã PAID và người mua có đúng một gói Pro còn hạn, hạn ≈ bây giờ + {@code months} tháng. */
    private void assertOnePaidPeriod(PaymentOrder order, int months) {
        assertEquals(
                PaymentStatus.PAID,
                orderRepository
                        .findByOrderCode(order.getOrderCode())
                        .orElseThrow()
                        .getStatus());
        List<Subscription> active = subscriptionRepository.findCurrent(buyer.getId(), LocalDateTime.now());
        assertEquals(1, active.size(), "đúng một gói còn hạn");
        assertAbout(LocalDateTime.now().plusMonths(months), active.get(0).getExpiresAt());
    }

    private static void assertAbout(LocalDateTime expected, LocalDateTime actual) {
        long diff = Math.abs(ChronoUnit.SECONDS.between(expected, actual));
        assertTrue(diff < 120, "hạn gói " + actual + " phải xấp xỉ " + expected + " (gói bị cộng thiếu hoặc thừa kỳ)");
    }

    private <T> T asBuyer(Callable<T> body) throws Exception {
        SecurityContextHolder.getContext()
                .setAuthentication(new TestingAuthenticationToken(buyer.getEmail(), "x", "ROLE_USER"));
        try {
            return body.call();
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private List<Object> race(int n, Callable<Object> task) throws Exception {
        List<Callable<Object>> tasks = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            tasks.add(task);
        }
        return race(tasks);
    }

    private List<Object> race(List<Callable<Object>> tasks) throws Exception {
        return race(tasks, tasks.size());
    }

    /**
     * Chạy các tác vụ trên {@code threads} luồng, thả cùng lúc bằng một cổng xuất phát; trả kết quả theo thứ tự tác vụ.
     * Lỗi của bất kỳ luồng nào (deadlock, vi phạm khóa duy nhất...) làm test đỏ.
     */
    private List<Object> race(List<Callable<Object>> tasks, int threads) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch ready = new CountDownLatch(Math.min(threads, tasks.size()));
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<Object>> futures = new ArrayList<>();
            for (Callable<Object> task : tasks) {
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    go.await();
                    return task.call();
                }));
            }
            assertTrue(ready.await(10, TimeUnit.SECONDS), "các luồng không sẵn sàng kịp");
            go.countDown();
            List<Object> results = new ArrayList<>();
            for (Future<Object> f : futures) {
                results.add(f.get(60, TimeUnit.SECONDS));
            }
            return results;
        } finally {
            pool.shutdownNow();
        }
    }
}
