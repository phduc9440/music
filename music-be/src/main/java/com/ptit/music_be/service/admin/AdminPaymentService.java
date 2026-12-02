package com.ptit.music_be.service.admin;

import java.time.LocalDate;
import java.util.List;

import com.ptit.music_be.dto.enums.billing.PaymentKind;
import com.ptit.music_be.dto.enums.billing.PaymentStatus;
import com.ptit.music_be.dto.response.admin.RevenueResponse;
import com.ptit.music_be.dto.response.billing.PaymentEventResponse;
import com.ptit.music_be.dto.response.billing.PaymentOrderResponse;
import com.ptit.music_be.dto.response.common.PageResponse;

public interface AdminPaymentService {

    /** Doanh thu từ ngày {@code from} đến hết ngày {@code to} (null = 30 ngày gần nhất), tối đa 366 ngày. */
    RevenueResponse revenue(LocalDate from, LocalDate to);

    /** Danh sách đơn; {@code needsReview} true thì chỉ đơn cần xem lại (trả hai lần sát nhau, P-04). */
    PageResponse<PaymentOrderResponse> orders(
            PaymentStatus status, PaymentKind kind, boolean needsReview, int page, int size);

    /** Hoàn tiền thủ công: đánh dấu REFUNDED và trừ thời gian của gói đã cộng. Tiền trả lại làm ở cổng. */
    PaymentOrderResponse refund(String orderId);

    /** Nhật ký sự kiện thanh toán của đơn (IPN, trang return, đối soát), cũ trước. */
    List<PaymentEventResponse> events(String orderId);
}
