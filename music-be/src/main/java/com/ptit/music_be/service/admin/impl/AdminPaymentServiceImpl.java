package com.ptit.music_be.service.admin.impl;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.ptit.music_be.dto.enums.billing.PaymentKind;
import com.ptit.music_be.dto.enums.billing.PaymentStatus;
import com.ptit.music_be.dto.response.admin.RevenueResponse;
import com.ptit.music_be.dto.response.billing.PaymentEventResponse;
import com.ptit.music_be.dto.response.billing.PaymentOrderResponse;
import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.entity.PaymentOrder;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.BillingErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.billing.PaymentEventRepository;
import com.ptit.music_be.repository.billing.PaymentOrderRepository;
import com.ptit.music_be.service.admin.AdminPaymentService;
import com.ptit.music_be.service.billing.SubscriptionService;
import com.ptit.music_be.service.payment.impl.PaymentServiceImpl;
import com.ptit.music_be.utils.AppTime;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

@Service
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@PreAuthorize("@perm.has('REVENUE_VIEW')")
public class AdminPaymentServiceImpl implements AdminPaymentService {

    static final int MAX_DAYS = 366;
    static final int DEFAULT_DAYS = 30;
    static final int MAX_PAGE_SIZE = 100;

    PaymentOrderRepository orderRepository;
    SubscriptionService subscriptionService;
    MemberRepository memberRepository;
    PaymentEventRepository eventRepository;

    @Override
    @Transactional(readOnly = true)
    public RevenueResponse revenue(LocalDate from, LocalDate to) {
        LocalDate end = to == null ? AppTime.today() : to;
        LocalDate start = from == null ? end.minusDays(DEFAULT_DAYS - 1L) : from;
        if (start.isAfter(end) || ChronoUnit.DAYS.between(start, end) + 1 > MAX_DAYS) {
            throw new AppException(BillingErrorCode.PAYMENT_RANGE_INVALID);
        }
        List<PaymentOrder> orders = orderRepository.findPaidBetween(
                EnumSet.of(PaymentStatus.PAID, PaymentStatus.REFUNDED),
                AppTime.startOfDayUtc(start),
                AppTime.startOfDayUtc(end.plusDays(1)));

        Map<LocalDate, long[]> days = new LinkedHashMap<>();
        for (LocalDate d = start; !d.isAfter(end); d = d.plusDays(1)) {
            days.put(d, new long[] {0, 0});
        }
        Map<String, Object[]> plans = new LinkedHashMap<>();
        long total = 0;
        long count = 0;
        long refunded = 0;
        long refundedCount = 0;
        for (PaymentOrder o : orders) {
            if (o.getStatus() == PaymentStatus.REFUNDED) {
                refunded += o.getAmount();
                refundedCount++;
                continue;
            }
            total += o.getAmount();
            count++;
            long[] day = days.get(AppTime.localDateOf(o.getPaidAt()));
            if (day != null) {
                day[0] += o.getAmount();
                day[1]++;
            }
            Object[] plan = plans.computeIfAbsent(
                    o.getPlan().getCode(), k -> new Object[] {o.getPlan().getName(), 0L, 0L});
            plan[1] = (Long) plan[1] + o.getAmount();
            plan[2] = (Long) plan[2] + 1;
        }
        List<RevenueResponse.Day> byDay = new ArrayList<>();
        days.forEach((d, v) -> byDay.add(new RevenueResponse.Day(d, v[0], v[1])));
        List<RevenueResponse.ByPlan> byPlan = new ArrayList<>();
        plans.forEach(
                (code, v) -> byPlan.add(new RevenueResponse.ByPlan(code, (String) v[0], (Long) v[1], (Long) v[2])));
        return RevenueResponse.builder()
                .from(start)
                .to(end)
                .totalAmount(total)
                .orderCount(count)
                .refundedAmount(refunded)
                .refundedCount(refundedCount)
                .byDay(byDay)
                .byPlan(byPlan)
                .build();
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<PaymentOrderResponse> orders(
            PaymentStatus status, PaymentKind kind, boolean needsReview, int page, int size) {
        int safeSize = size <= 0 ? 20 : Math.min(size, MAX_PAGE_SIZE);
        PageRequest pageable = PageRequest.of(Math.max(page, 0), safeSize, Sort.by(Sort.Direction.DESC, "createdAt"));
        Page<PaymentOrder> result = orderRepository.search(status, kind, needsReview, pageable);
        java.util.Set<String> flagged = needsReviewIds(result.getContent());
        return PageResponse.<PaymentOrderResponse>builder()
                .content(result.getContent().stream()
                        .map(o -> {
                            PaymentOrderResponse r = PaymentServiceImpl.toResponse(o, true);
                            r.setNeedsReview(flagged.contains(o.getId()));
                            return r;
                        })
                        .toList())
                .pageNumber(result.getNumber())
                .pageSize(result.getSize())
                .totalElements(result.getTotalElements())
                .totalPages(result.getTotalPages())
                .build();
    }

    @PreAuthorize("@perm.has('PAYMENTS_REFUND')")
    @Override
    @Transactional
    public PaymentOrderResponse refund(String orderId) {
        // Thứ tự khóa member → order như IPN (revoke khóa lại member trong cùng giao dịch)
        orderRepository.findMemberIdById(orderId).ifPresent(memberRepository::findByIdForUpdate);
        PaymentOrder order = orderRepository
                .findByIdForUpdate(orderId)
                .orElseThrow(() -> new AppException(BillingErrorCode.PAYMENT_ORDER_NOT_EXISTED));
        if (order.getStatus() != PaymentStatus.PAID) {
            throw new AppException(BillingErrorCode.PAYMENT_ORDER_NOT_REFUNDABLE);
        }
        order.setStatus(PaymentStatus.REFUNDED);
        orderRepository.save(order);
        subscriptionService.revoke(
                order.getMember().getId(), order.getPlan(), order.getPeriod().duration());
        return PaymentServiceImpl.toResponse(order, true);
    }

    @Override
    @Transactional(readOnly = true)
    public java.util.List<PaymentEventResponse> events(String orderId) {
        if (!orderRepository.existsById(orderId == null ? "" : orderId)) {
            throw new AppException(BillingErrorCode.PAYMENT_ORDER_NOT_EXISTED);
        }
        return eventRepository.findByOrderIdOrderByCreatedAtAsc(orderId).stream()
                .map(e -> PaymentEventResponse.builder()
                        .id(e.getId())
                        .source(e.getSource().name())
                        .result(e.getResult())
                        .payload(e.getPayload())
                        .clientIp(e.getClientIp())
                        .createdAt(e.getCreatedAt())
                        .build())
                .toList();
    }

    /**
     * Các đơn trong trang cần xem lại (P-04): đã trả, và cùng người có đơn khác đã trả cách không quá 30 phút. Một câu
     * truy vấn cho cả trang: lấy đơn đã trả của các người mua trong khoảng bao quanh các đơn của trang rồi so trong bộ nhớ.
     */
    private java.util.Set<String> needsReviewIds(List<PaymentOrder> page) {
        List<PaymentOrder> paid = page.stream()
                .filter(o -> o.getPaidAt() != null
                        && (o.getStatus() == PaymentStatus.PAID || o.getStatus() == PaymentStatus.REFUNDED))
                .toList();
        if (paid.isEmpty()) {
            return java.util.Set.of();
        }
        java.time.Duration window = PaymentServiceImpl.REVIEW_WINDOW;
        LocalDateTime from = paid.stream()
                .map(PaymentOrder::getPaidAt)
                .min(LocalDateTime::compareTo)
                .orElseThrow()
                .minus(window);
        LocalDateTime to = paid.stream()
                .map(PaymentOrder::getPaidAt)
                .max(LocalDateTime::compareTo)
                .orElseThrow()
                .plus(window);
        java.util.Set<String> memberIds =
                paid.stream().map(o -> o.getMember().getId()).collect(java.util.stream.Collectors.toSet());
        java.util.Map<String, List<PaymentOrder>> byMember =
                orderRepository.findPaidOfMembersBetween(memberIds, from, to).stream()
                        .collect(java.util.stream.Collectors.groupingBy(
                                o -> o.getMember().getId()));
        java.util.Set<String> flagged = new java.util.HashSet<>();
        for (PaymentOrder o : paid) {
            for (PaymentOrder other : byMember.getOrDefault(o.getMember().getId(), List.of())) {
                if (!other.getId().equals(o.getId())
                        && java.time.Duration.between(other.getPaidAt(), o.getPaidAt())
                                        .abs()
                                        .compareTo(window)
                                <= 0) {
                    flagged.add(o.getId());
                    break;
                }
            }
        }
        return flagged;
    }
}
