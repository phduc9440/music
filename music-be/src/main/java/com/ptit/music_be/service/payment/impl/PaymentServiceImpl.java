package com.ptit.music_be.service.payment.impl;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ptit.music_be.dto.enums.auth.AppLocale;
import com.ptit.music_be.dto.enums.billing.BillingPeriod;
import com.ptit.music_be.dto.enums.billing.PaymentEventSource;
import com.ptit.music_be.dto.enums.billing.PaymentKind;
import com.ptit.music_be.dto.enums.billing.PaymentProviderType;
import com.ptit.music_be.dto.enums.billing.PaymentStatus;
import com.ptit.music_be.dto.enums.billing.SubscriptionSource;
import com.ptit.music_be.dto.request.billing.CreatePaymentOrderRequest;
import com.ptit.music_be.dto.response.billing.PaymentOrderResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.PaymentOrder;
import com.ptit.music_be.entity.Plan;
import com.ptit.music_be.event.PaymentNeedsReviewEvent;
import com.ptit.music_be.event.PlanActivatedByPaymentEvent;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.exception.code.BillingErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.billing.PaymentOrderRepository;
import com.ptit.music_be.repository.billing.PlanRepository;
import com.ptit.music_be.service.billing.SubscriptionService;
import com.ptit.music_be.service.billing.impl.SubscriptionServiceImpl;
import com.ptit.music_be.service.payment.PaymentEventService;
import com.ptit.music_be.service.payment.PaymentProvider;
import com.ptit.music_be.service.payment.PaymentProvider.PaymentCallback;
import com.ptit.music_be.service.payment.PaymentProvider.PaymentContext;
import com.ptit.music_be.service.payment.PaymentService;
import com.ptit.music_be.utils.SecurityUtils;

import lombok.extern.slf4j.Slf4j;

@Slf4j
@Service
public class PaymentServiceImpl implements PaymentService {

    /** Hai đơn đã trả của cùng người cách nhau không quá khoảng này thì cần xem lại (P-04). */
    public static final java.time.Duration REVIEW_WINDOW = java.time.Duration.ofMinutes(30);

    /** Cổng không trả lời thì hỏi lại ở các lần chạy sau, tới khi đơn quá hạn chừng này mới đóng EXPIRED. */
    static final java.time.Duration QUERY_RETRY_WINDOW = java.time.Duration.ofHours(24);

    private final PaymentOrderRepository orderRepository;
    private final PlanRepository planRepository;
    private final MemberRepository memberRepository;
    private final SubscriptionService subscriptionService;
    private final ApplicationEventPublisher eventPublisher;
    private final PaymentEventService eventService;
    private final ObjectMapper objectMapper;
    private final Map<PaymentProviderType, PaymentProvider> providers;
    /** Mỗi đơn của job đối soát một giao dịch riêng (REQUIRES_NEW): một đơn lỗi không rollback cả lô. */
    private final TransactionTemplate perOrderTx;

    private final TransactionTemplate readTx;
    /** Bean này qua proxy để lời gọi nội bộ vẫn mở giao dịch; unit test dựng tay thì là chính nó. */
    private PaymentServiceImpl self;

    @org.springframework.beans.factory.annotation.Autowired
    void setSelf(@org.springframework.context.annotation.Lazy PaymentServiceImpl self) {
        this.self = self;
    }

    private PaymentServiceImpl self() {
        return self;
    }

    public PaymentServiceImpl(
            PaymentOrderRepository orderRepository,
            PlanRepository planRepository,
            MemberRepository memberRepository,
            SubscriptionService subscriptionService,
            ApplicationEventPublisher eventPublisher,
            PaymentEventService eventService,
            ObjectMapper objectMapper,
            List<PaymentProvider> providerList,
            PlatformTransactionManager transactionManager) {
        this.orderRepository = orderRepository;
        this.planRepository = planRepository;
        this.memberRepository = memberRepository;
        this.subscriptionService = subscriptionService;
        this.eventPublisher = eventPublisher;
        this.eventService = eventService;
        this.self = this;
        this.objectMapper = objectMapper;
        this.providers = providerList.stream().collect(Collectors.toMap(PaymentProvider::type, Function.identity()));
        this.perOrderTx = new TransactionTemplate(transactionManager);
        this.perOrderTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.readTx = new TransactionTemplate(transactionManager);
        this.readTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.readTx.setReadOnly(true);
    }

    @Override
    @Transactional
    public PaymentOrderResponse createOrder(CreatePaymentOrderRequest request, String clientIp) {
        // Khóa dòng member trước mọi câu đọc khác: hai lần bấm mua (2 tab, gọi thẳng API) của cùng người chạy lần lượt,
        // lần sau thấy đơn PENDING lần trước vừa tạo và dùng lại nó. Phải là câu đầu tiên của giao dịch để snapshot
        // REPEATABLE READ được lập sau khi có khóa, nếu không lần đọc danh sách đơn bên dưới vẫn thấy dữ liệu cũ.
        Member member = memberRepository
                .findByEmailForUpdate(SecurityUtils.getCurrentEmail())
                .orElseThrow(() -> new AppException(AccountErrorCode.USER_NOT_EXISTED));
        PaymentProviderType type = request.getProvider() == null ? PaymentProviderType.VNPAY : request.getProvider();
        PaymentProvider provider = providers.get(type);
        if (provider == null || !provider.isConfigured()) {
            throw new AppException(BillingErrorCode.PAYMENT_PROVIDER_UNAVAILABLE);
        }
        if (request.getPeriod() == null) {
            throw new AppException(BillingErrorCode.PAYMENT_PERIOD_INVALID);
        }
        Plan plan = planRepository
                .findByCode(request.getPlanCode() == null ? "" : request.getPlanCode())
                .orElseThrow(() -> new AppException(BillingErrorCode.PLAN_NOT_EXISTED));
        long amount = request.getPeriod() == BillingPeriod.MONTH ? plan.getPriceMonth() : plan.getPriceYear();
        if (amount <= 0) {
            throw new AppException(BillingErrorCode.PAYMENT_PLAN_NOT_PURCHASABLE);
        }
        requirePurchaseNeeded(plan, member.getId());

        PaymentOrder order = reuseOrSupersedePending(member, plan, request.getPeriod(), type);
        if (order == null) {
            order = orderRepository.save(PaymentOrder.builder()
                    .orderCode("MU"
                            + UUID.randomUUID()
                                    .toString()
                                    .replace("-", "")
                                    .substring(0, 16)
                                    .toUpperCase())
                    .member(member)
                    .plan(plan)
                    .period(request.getPeriod())
                    .kind(isRenewal(member, plan) ? PaymentKind.RENEW : PaymentKind.NEW)
                    .amount(amount)
                    .provider(type)
                    .status(PaymentStatus.PENDING)
                    .expiresAt(LocalDateTime.now().plusMinutes(PaymentOrder.LINK_TTL_MINUTES))
                    .build());
        }

        String locale = member.getLocale() == AppLocale.EN ? "en" : "vn";
        String payUrl = provider.createPayment(order, new PaymentContext(clientIp, locale))
                .payUrl();
        PaymentOrderResponse response = toResponse(order, false);
        response.setPayUrl(payUrl);
        return response;
    }

    /**
     * SUPER_ADMIN không giới hạn nên không mua gói nào; ADMIN đã có Pro không thời hạn nên không mua Pro; người đang bị cấm
     * dùng gói này thì không mua lại được tới khi hết cấm (gói khác vẫn mua được).
     */
    private void requirePurchaseNeeded(Plan plan, String memberId) {
        if (SecurityUtils.isSuperAdmin()
                || (SecurityUtils.isAdmin() && SubscriptionServiceImpl.PRO.equals(plan.getCode()))) {
            throw new AppException(BillingErrorCode.PAYMENT_NOT_NEEDED);
        }
        if (subscriptionService.planBannedUntil(memberId, plan.getCode()) != null) {
            throw new AppException(BillingErrorCode.PLAN_BANNED);
        }
    }

    /**
     * Gia hạn khi người mua đang có đúng gói này (còn hạn), kể cả khi đó không phải gói chính (ví dụ gia hạn gói cá nhân
     * trong lúc có thêm gói team); gói khác hoặc đang ở Free thì là mua mới.
     */
    private boolean isRenewal(Member member, Plan plan) {
        return subscriptionService.holdsPlan(member.getId(), plan.getId());
    }

    /**
     * Người dùng bấm mua lại khi còn đơn PENDING còn hạn: dùng lại đơn cùng gói/chu kỳ/cổng (không tạo dòng thứ hai,
     * gia hạn thêm 15 phút); các đơn PENDING khác của họ coi như bỏ dở và chuyển EXPIRED (nếu cổng báo đã trả thì IPN
     * muộn vẫn bật gói). Trả null nếu không có đơn để dùng lại.
     */
    private PaymentOrder reuseOrSupersedePending(
            Member member, Plan plan, BillingPeriod period, PaymentProviderType type) {
        LocalDateTime now = LocalDateTime.now();
        PaymentOrder reuse = null;
        for (PaymentOrder o : orderRepository.findByMemberEmailOrderByCreatedAtDesc(member.getEmail())) {
            // Đơn quá hạn để job đối soát đóng: có thể khách đã trả mà chưa hỏi được cổng
            if (o.getStatus() != PaymentStatus.PENDING || !o.getExpiresAt().isAfter(now)) {
                continue;
            }
            boolean same = o.getPlan().getId().equals(plan.getId())
                    && o.getAmount() == (period == BillingPeriod.MONTH ? plan.getPriceMonth() : plan.getPriceYear())
                    && o.getPeriod() == period
                    && o.getProvider() == type;
            if (same && reuse == null) {
                reuse = o;
            } else {
                o.setStatus(PaymentStatus.EXPIRED);
                orderRepository.save(o);
            }
        }
        if (reuse != null) {
            reuse.setExpiresAt(now.plusMinutes(PaymentOrder.LINK_TTL_MINUTES));
            orderRepository.save(reuse);
        }
        return reuse;
    }

    @Override
    @Transactional
    public PaymentOrderResponse resumeOrder(String orderCode, String clientIp) {
        // Thứ tự khóa member → order như createOrder và IPN
        Member member = memberRepository
                .findByEmailForUpdate(SecurityUtils.getCurrentEmail())
                .orElseThrow(this::notFound);
        PaymentOrder order = orderRepository.findByOrderCodeForUpdate(orderCode).orElseThrow(this::notFound);
        if (!order.getMember().getId().equals(member.getId())) {
            throw notFound();
        }
        PaymentProvider provider = providers.get(order.getProvider());
        if (provider == null || !provider.isConfigured()) {
            throw new AppException(BillingErrorCode.PAYMENT_PROVIDER_UNAVAILABLE);
        }
        if (order.getStatus() != PaymentStatus.PENDING || !order.getExpiresAt().isAfter(LocalDateTime.now())) {
            throw new AppException(BillingErrorCode.PAYMENT_ORDER_NOT_PAYABLE);
        }
        requirePurchaseNeeded(order.getPlan(), order.getMember().getId());
        order.setExpiresAt(LocalDateTime.now().plusMinutes(PaymentOrder.LINK_TTL_MINUTES));
        orderRepository.save(order);
        String locale = order.getMember().getLocale() == AppLocale.EN ? "en" : "vn";
        PaymentOrderResponse response = toResponse(order, false);
        response.setPayUrl(provider.createPayment(order, new PaymentContext(clientIp, locale))
                .payUrl());
        return response;
    }

    @Override
    @Transactional(readOnly = true)
    public PaymentOrderResponse getMyOrder(String orderCode) {
        PaymentOrder order = orderRepository.findByOrderCode(orderCode).orElseThrow(this::notFound);
        // Đơn của người khác coi như không tồn tại
        if (!order.getMember().getEmail().equals(SecurityUtils.getCurrentEmail())) {
            throw notFound();
        }
        return toResponse(order, false);
    }

    @Override
    @Transactional(readOnly = true)
    public List<PaymentOrderResponse> listMyOrders() {
        LocalDateTime now = LocalDateTime.now();
        // Đơn bỏ dở (hết hạn chưa trả) không đưa vào lịch sử để khỏi thành nhiều dòng trùng
        List<PaymentOrderResponse> history = new java.util.ArrayList<>(
                orderRepository.findByMemberEmailOrderByCreatedAtDesc(SecurityUtils.getCurrentEmail()).stream()
                        .filter(o -> o.getStatus() != PaymentStatus.EXPIRED
                                && !(o.getStatus() == PaymentStatus.PENDING
                                        && !o.getExpiresAt().isAfter(now)))
                        .map(o -> toResponse(o, false))
                        .toList());
        // Gói do SUPER_ADMIN cấp không đi qua cổng thanh toán: đưa vào cùng lịch sử, không có số tiền
        subscriptionService.myGrants().stream()
                .map(PaymentServiceImpl::grantAsOrder)
                .forEach(history::add);
        history.sort(java.util.Comparator.comparing(
                PaymentOrderResponse::getCreatedAt,
                java.util.Comparator.nullsLast(java.util.Comparator.reverseOrder())));
        return history;
    }

    /**
     * Không mở giao dịch ở đây: phần xử lý chạy trong giao dịch riêng ({@link #verifyAndApply}), xong mới ghi nhật ký
     * rồi mới đọc đơn để trả về.
     */
    @Override
    public PaymentOrderResponse confirmReturn(PaymentProviderType type, Map<String, String> params, String clientIp) {
        IpnResult result = process(type, params, PaymentEventSource.RETURN, clientIp);
        if (result == IpnResult.INVALID_SIGNATURE || result == IpnResult.ORDER_NOT_FOUND) {
            throw notFound();
        }
        return self().getMyOrder(params.getOrDefault("vnp_TxnRef", ""));
    }

    @Override
    public IpnResult handleIpn(PaymentProviderType type, Map<String, String> params, String clientIp) {
        return process(type, params, PaymentEventSource.IPN, clientIp);
    }

    /**
     * Xử lý tham số cổng gửi về (IPN hoặc trang return) trong giao dịch riêng, rồi ghi một dòng nhật ký (P-05), kể cả
     * khi sai chữ ký hay lỗi giữa chừng (ghi ERROR). Ghi sau khi giao dịch xử lý kết thúc: lúc đó đã nhả khóa dòng đơn
     * và trả connection, nên nhiều IPN cùng lúc không phải giữ hai connection mỗi luồng.
     */
    private IpnResult process(
            PaymentProviderType type, Map<String, String> params, PaymentEventSource source, String clientIp) {
        IpnResult result = null;
        try {
            result = self().verifyAndApply(type, params);
            return result;
        } finally {
            eventService.record(
                    source, params.get("vnp_TxnRef"), params, result == null ? null : result.name(), clientIp);
        }
    }

    /** Kiểm chữ ký, khóa member → đơn, kiểm số tiền / trạng thái rồi áp kết quả. Public để gọi qua proxy (giao dịch). */
    @Transactional
    public IpnResult verifyAndApply(PaymentProviderType type, Map<String, String> params) {
        PaymentProvider provider = providers.get(type);
        if (provider == null) {
            return IpnResult.INVALID_SIGNATURE;
        }
        PaymentCallback callback = provider.parseCallback(params);
        if (!callback.validSignature()) {
            log.warn("IPN {} sai chữ ký, bỏ qua", type);
            return IpnResult.INVALID_SIGNATURE;
        }
        String orderCode = callback.orderCode() == null ? "" : callback.orderCode();
        PaymentOrder order = lockOwnerThenOrder(orderCode);
        if (order == null) {
            return IpnResult.ORDER_NOT_FOUND;
        }
        if (order.getAmount() != callback.amount()) {
            log.warn(
                    "IPN đơn {} sai số tiền: đơn {} nhưng cổng báo {}",
                    order.getOrderCode(),
                    order.getAmount(),
                    callback.amount());
            return IpnResult.INVALID_AMOUNT;
        }
        if (order.getStatus() == PaymentStatus.PAID || order.getStatus() == PaymentStatus.REFUNDED) {
            return IpnResult.ALREADY_CONFIRMED;
        }

        applyResult(order, callback, toJson(params));
        return IpnResult.OK;
    }

    /**
     * Khóa dòng member chủ đơn rồi mới khóa đơn (thứ tự member → order dùng chung cho createOrder, resumeOrder, IPN,
     * trang return, đối soát và hoàn tiền; activate khóa lại member trong cùng giao dịch nên không đảo thứ tự). Nhờ khóa
     * member, IPN của hai đơn khác nhau của cùng người chạy lần lượt. Chủ đơn được đọc bằng projection để entity đơn
     * chưa nằm trong persistence context: câu FOR UPDATE sau đó nạp đúng trạng thái mới nhất. Trả null nếu không có đơn.
     */
    private PaymentOrder lockOwnerThenOrder(String orderCode) {
        String memberId = orderRepository.findMemberIdByOrderCode(orderCode).orElse(null);
        if (memberId == null) {
            return null;
        }
        memberRepository.findByIdForUpdate(memberId);
        return orderRepository.findByOrderCodeForUpdate(orderCode).orElse(null);
    }

    /** Ghi kết quả đã xác thực của cổng vào đơn: thành công thì PAID và bật gói, thất bại thì PENDING → FAILED. */
    private void applyResult(PaymentOrder order, PaymentCallback callback, String rawPayload) {
        order.setRawPayload(rawPayload);
        if (callback.success()) {
            // Đơn đã hết hạn/lỗi mà cổng vẫn báo tiền đã về thì vẫn bật gói: tiền đã nhận
            order.setStatus(PaymentStatus.PAID);
            order.setProviderTxnId(callback.providerTxnId());
            order.setPaidAt(LocalDateTime.now());
            orderRepository.save(order);
            subscriptionService.activate(
                    order.getMember(), order.getPlan(), order.getPeriod().duration(), SubscriptionSource.PAYMENT);
            // Thông báo gửi sau commit (P-06): lỗi thông báo không rollback việc PAID
            eventPublisher.publishEvent(new PlanActivatedByPaymentEvent(
                    order.getMember().getId(), order.getPlan().getName(), order.getOrderCode()));
            // P-04: vẫn PAID và bật gói (tiền đã về), nhưng nếu người này vừa trả một đơn khác sát giờ thì báo admin
            // xem
            LocalDateTime paidAt = order.getPaidAt();
            if (!orderRepository
                    .findOtherPaidOfMemberBetween(
                            order.getMember().getId(),
                            order.getId(),
                            paidAt.minus(REVIEW_WINDOW),
                            paidAt.plus(REVIEW_WINDOW))
                    .isEmpty()) {
                log.warn("Đơn {} được trả sát một đơn khác của cùng người, cần xem lại", order.getOrderCode());
                eventPublisher.publishEvent(new PaymentNeedsReviewEvent(
                        order.getOrderCode(), order.getMember().getEmail()));
            }
        } else {
            if (order.getStatus() == PaymentStatus.PENDING) {
                order.setStatus(PaymentStatus.FAILED);
            }
            orderRepository.save(order);
        }
    }

    /**
     * Đối soát các đơn PENDING quá hạn, từng đơn một:
     *
     * <ol>
     *   <li>đọc đơn (giao dịch chỉ đọc, ngắn) rồi hỏi lại cổng (querydr, có thể tới 10 s) khi <b>không</b> giữ khóa
     *       nào, để IPN / trang return của đơn đó không phải chờ;
     *   <li>mở giao dịch riêng, khóa member → đơn như IPN ({@link #lockOwnerThenOrder}) và xét lại trạng thái mới nhất:
     *       đơn đã được IPN xử lý hoặc vừa được resume (hạn mới) thì bỏ qua, không bật gói lần hai, không ghi đè PAID;
     *   <li>cổng báo đã trả → PAID và bật gói; báo thất bại → FAILED; cổng không có giao dịch → EXPIRED;
     *       không hỏi được cổng → để PENDING cho lần chạy sau, quá {@link #QUERY_RETRY_WINDOW} mới EXPIRED.
     * </ol>
     *
     * Không cần {@code entityManager.refresh}: mỗi đơn chạy trong giao dịch mới nên persistence context mới, và đơn
     * được nạp lần đầu bằng chính câu SELECT … FOR UPDATE. Một đơn lỗi chỉ rollback đơn đó; trả số đơn đã đóng.
     */
    @Override
    public int expirePending() {
        List<String> due =
                orderRepository.findCodesByStatusAndExpiresAtBefore(PaymentStatus.PENDING, LocalDateTime.now());
        int closed = 0;
        for (String orderCode : due) {
            try {
                if (CLOSED.contains(reconcile(orderCode))) {
                    closed++;
                }
            } catch (RuntimeException e) {
                log.error("Đối soát đơn {} lỗi, để lần chạy sau", orderCode, e);
            }
        }
        return closed;
    }

    /** Kết quả đối soát nghĩa là đơn đã được đóng ở lần này. */
    private static final java.util.Set<String> CLOSED = java.util.Set.of("PAID", "FAILED", "EXPIRED");

    /**
     * Đối soát một đơn; trả kết quả PAID / FAILED / EXPIRED (đã đóng), ALREADY_HANDLED (IPN đã xử lý trong lúc hỏi cổng),
     * RESUMED (người dùng vừa lấy lại link), NO_ANSWER (không hỏi được cổng, để lần chạy sau), hoặc null nếu đơn không
     * còn chờ nên không hỏi cổng. Mỗi lần đã hỏi cổng đều ghi nhật ký QUERYDR, sau khi giao dịch của đơn kết thúc (lúc
     * không còn giữ khóa).
     */
    private String reconcile(String orderCode) {
        PaymentOrder snapshot = readTx.execute(status -> orderRepository
                .findByOrderCode(orderCode)
                .filter(o -> o.getStatus() == PaymentStatus.PENDING)
                .orElse(null));
        if (snapshot == null) {
            return null;
        }
        PaymentProvider provider = providers.get(snapshot.getProvider());
        Optional<PaymentCallback> answer = Optional.empty();
        String error = null;
        try {
            if (provider != null) {
                answer = provider.queryTransaction(snapshot);
            }
        } catch (PaymentProvider.NoAnswerException e) {
            error = e.getMessage();
            log.warn("Không hỏi được cổng về đơn {}: {}", orderCode, error);
        }
        boolean noAnswer = error != null;
        Optional<PaymentCallback> trusted = answer.filter(
                a -> a.validSignature() && orderCode.equals(a.orderCode()) && snapshot.getAmount() == a.amount());

        String outcome = null;
        try {
            outcome = perOrderTx.execute(status -> {
                PaymentOrder order = lockOwnerThenOrder(orderCode);
                if (order == null || order.getStatus() != PaymentStatus.PENDING) {
                    // IPN / trang return đã xử lý đơn trong lúc hỏi cổng
                    return "ALREADY_HANDLED";
                }
                boolean paid = trusted.isPresent() && trusted.get().success();
                if (!paid && order.getExpiresAt().isAfter(LocalDateTime.now())) {
                    // Người dùng vừa resume đơn (gia hạn thêm) và có thể đang ở trang thanh toán: chưa đóng
                    return "RESUMED";
                }
                if (trusted.isPresent()) {
                    applyResult(order, trusted.get(), null);
                    log.info("Đối soát đơn {}: cổng báo {}", orderCode, paid ? "đã trả tiền" : "thất bại");
                    return paid ? "PAID" : "FAILED";
                }
                if (noAnswer && order.getExpiresAt().plus(QUERY_RETRY_WINDOW).isAfter(LocalDateTime.now())) {
                    return "NO_ANSWER";
                }
                order.setStatus(PaymentStatus.EXPIRED);
                orderRepository.save(order);
                return "EXPIRED";
            });
            return outcome;
        } finally {
            eventService.record(
                    PaymentEventSource.QUERYDR, orderCode, answerPayload(answer, trusted, error), outcome, null);
        }
    }

    /** Câu trả lời querydr đã đọc, để ghi nhật ký (cổng không trả lời thì answered = false). */
    private static Map<String, Object> answerPayload(
            Optional<PaymentCallback> answer, Optional<PaymentCallback> trusted, String error) {
        Map<String, Object> m = new java.util.LinkedHashMap<>();
        m.put("answered", answer.isPresent());
        answer.ifPresent(a -> {
            m.put("validSignature", a.validSignature());
            m.put("orderCode", a.orderCode());
            m.put("amount", a.amount());
            m.put("providerTxnId", a.providerTxnId());
            m.put("success", a.success());
        });
        m.put("trusted", trusted.isPresent());
        if (error != null) {
            m.put("error", error);
        }
        return m;
    }

    /** Dòng lịch sử cho một lần được cấp gói: provider ADMIN_GRANT, trạng thái GRANTED, số tiền 0. */
    static PaymentOrderResponse grantAsOrder(com.ptit.music_be.dto.response.billing.PlanGrantResponse g) {
        return PaymentOrderResponse.builder()
                .id(g.getId())
                .orderCode("GRANT-" + g.getId().substring(0, 8).toUpperCase())
                .planCode(g.getPlanCode())
                .planName(g.getPlanName())
                .period("MONTH")
                .months(g.getMonths())
                .kind(g.getKind())
                .amount(0)
                .provider("ADMIN_GRANT")
                .status("GRANTED")
                .createdAt(g.getCreatedAt())
                .expiresAt(g.getExpiresAt())
                .paidAt(g.getCreatedAt())
                .build();
    }

    public static PaymentOrderResponse toResponse(PaymentOrder o, boolean withEmail) {
        return PaymentOrderResponse.builder()
                .id(o.getId())
                .orderCode(o.getOrderCode())
                .planCode(o.getPlan().getCode())
                .planName(o.getPlan().getName())
                .period(o.getPeriod().name())
                .kind(o.getKind().name())
                .amount(o.getAmount())
                .provider(o.getProvider().name())
                .status(o.getStatus().name())
                .createdAt(o.getCreatedAt())
                .expiresAt(o.getExpiresAt())
                .paidAt(o.getPaidAt())
                .memberEmail(withEmail ? o.getMember().getEmail() : null)
                .build();
    }

    private AppException notFound() {
        return new AppException(BillingErrorCode.PAYMENT_ORDER_NOT_EXISTED);
    }

    private String toJson(Map<String, String> params) {
        try {
            return objectMapper.writeValueAsString(params);
        } catch (JsonProcessingException e) {
            return null;
        }
    }
}
