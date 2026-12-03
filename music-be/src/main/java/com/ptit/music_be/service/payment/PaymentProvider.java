package com.ptit.music_be.service.payment;

import java.util.Map;
import java.util.Optional;

import com.ptit.music_be.dto.enums.billing.PaymentProviderType;
import com.ptit.music_be.entity.PaymentOrder;

/** Một cổng thanh toán: tạo giao dịch và xác thực thông báo kết quả (IPN) từ cổng. */
public interface PaymentProvider {

    PaymentProviderType type();

    /** Đã có đủ khóa cấu hình (biến môi trường) để dùng chưa. */
    boolean isConfigured();

    /** Tạo giao dịch cho đơn, trả địa chỉ chuyển hướng người dùng sang trang thanh toán của cổng. */
    PaymentInit createPayment(PaymentOrder order, PaymentContext context);

    /** Đọc thông báo từ cổng và kiểm chữ ký. Chữ ký sai thì {@code validSignature = false}, các trường khác vô nghĩa. */
    PaymentCallback parseCallback(Map<String, String> params);

    /**
     * Hỏi lại cổng trạng thái giao dịch của đơn (đối soát khi IPN không tới). Trả rỗng nếu cổng trả lời là không có
     * giao dịch.
     *
     * @throws NoAnswerException không hỏi được (lỗi mạng, cổng báo lỗi, chữ ký phản hồi sai): chưa biết khách đã trả hay
     *     chưa, phải hỏi lại sau
     */
    default Optional<PaymentCallback> queryTransaction(PaymentOrder order) {
        return Optional.empty();
    }

    /** Cổng không cho câu trả lời dùng được về một giao dịch. */
    class NoAnswerException extends RuntimeException {
        public NoAnswerException(String message) {
            super(message);
        }
    }

    /** Ngữ cảnh người mua: địa chỉ IP và ngôn ngữ ("vn" hoặc "en"). */
    record PaymentContext(String clientIp, String locale) {}

    record PaymentInit(String payUrl) {}

    /** Kết quả đã xác thực của một thông báo: mã đơn, số tiền VND, mã giao dịch phía cổng, thành công hay không. */
    record PaymentCallback(
            boolean validSignature, String orderCode, long amount, String providerTxnId, boolean success) {}
}
