package com.ptit.music_be.service.payment;

import java.util.Map;

import com.ptit.music_be.dto.enums.billing.PaymentEventSource;

/** Ghi nhật ký sự kiện thanh toán (P-05). Không bao giờ ném lỗi ra ngoài: ghi nhật ký hỏng không được làm hỏng thanh toán. */
public interface PaymentEventService {

    /**
     * Ghi một sự kiện trong giao dịch riêng. Gọi sau khi giao dịch xử lý đơn đã kết thúc: lúc đó đã nhả khóa dòng đơn
     * (dòng nhật ký có khóa ngoại tới đơn) và đã trả connection, nên không phải chờ chính mình hay giữ hai connection.
     * {@code result} null nghĩa là xử lý lỗi giữa chừng, ghi {@code ERROR}.
     */
    void record(PaymentEventSource source, String orderCode, Map<String, ?> payload, String result, String clientIp);
}
