package com.ptit.music_be.controller.billing;

import java.util.List;
import java.util.Map;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.web.bind.annotation.*;

import com.ptit.music_be.dto.enums.billing.PaymentProviderType;
import com.ptit.music_be.dto.request.billing.CreatePaymentOrderRequest;
import com.ptit.music_be.dto.response.billing.PaymentOrderResponse;
import com.ptit.music_be.dto.response.common.ApiResponse;
import com.ptit.music_be.service.payment.PaymentService;
import com.ptit.music_be.service.payment.PaymentService.IpnResult;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;
import lombok.extern.slf4j.Slf4j;

@RestController
@RequestMapping("/api/payments")
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@Tag(name = "Payments", description = "Mua gói qua cổng thanh toán (VNPay sandbox)")
@Slf4j
public class PaymentController {

    PaymentService paymentService;

    @PostMapping("/orders")
    @Operation(
            summary = "Tạo đơn mua gói, trả payUrl của cổng để chuyển hướng người dùng",
            description =
                    "Errors: 3701 gói không tồn tại, 3711 cổng chưa cấu hình, 3712 gói không mua được, 3715 chu kỳ sai",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<PaymentOrderResponse> createOrder(
            @RequestBody CreatePaymentOrderRequest request, HttpServletRequest http) {
        return ApiResponse.<PaymentOrderResponse>builder()
                .result(paymentService.createOrder(request, clientIp(http)))
                .build();
    }

    @GetMapping("/orders")
    @Operation(
            summary = "Lịch sử đơn mua gói của tôi, mới nhất trước",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<List<PaymentOrderResponse>> myOrders() {
        return ApiResponse.<List<PaymentOrderResponse>>builder()
                .result(paymentService.listMyOrders())
                .build();
    }

    @PostMapping("/vnpay/return")
    @Operation(
            summary = "Trang kết quả gửi tham số VNPay đưa về; chỉ chấp nhận khi chữ ký đúng",
            description = "Errors: 3713 sai chữ ký hoặc đơn không tồn tại / không phải của bạn",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<PaymentOrderResponse> vnpayReturn(
            @RequestBody Map<String, String> params, HttpServletRequest http) {
        return ApiResponse.<PaymentOrderResponse>builder()
                .result(paymentService.confirmReturn(PaymentProviderType.VNPAY, params, clientIp(http)))
                .build();
    }

    @PostMapping("/orders/{orderCode}/pay")
    @Operation(
            summary = "Lấy lại link thanh toán cho đơn đang chờ của tôi",
            description = "Errors: 3713 đơn không tồn tại hoặc không phải của bạn, 3717 đơn không còn chờ thanh toán",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<PaymentOrderResponse> resumeOrder(@PathVariable String orderCode, HttpServletRequest http) {
        return ApiResponse.<PaymentOrderResponse>builder()
                .result(paymentService.resumeOrder(orderCode, clientIp(http)))
                .build();
    }

    @GetMapping("/orders/{orderCode}")
    @Operation(
            summary = "Trạng thái đơn của tôi (trang kết quả chỉ hỏi và hiển thị, không kích hoạt gói)",
            description = "Errors: 3713 đơn không tồn tại hoặc không phải của bạn",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<PaymentOrderResponse> getOrder(@PathVariable String orderCode) {
        return ApiResponse.<PaymentOrderResponse>builder()
                .result(paymentService.getMyOrder(orderCode))
                .build();
    }

    /**
     * IPN của VNPay (GET, không JWT, bắt buộc đúng chữ ký). Trả JSON {@code RspCode/Message} theo tài liệu VNPay:
     * 00 thành công, 97 sai chữ ký, 01 không thấy đơn, 04 sai số tiền, 02 đơn đã xử lý, 99 lỗi khác (cổng sẽ gửi lại).
     */
    @GetMapping("/vnpay/ipn")
    @Operation(summary = "IPN của VNPay (cổng gọi, không cần đăng nhập, kiểm chữ ký)")
    public Map<String, String> vnpayIpn(@RequestParam Map<String, String> params, HttpServletRequest http) {
        IpnResult result;
        try {
            result = paymentService.handleIpn(PaymentProviderType.VNPAY, params, clientIp(http));
        } catch (RuntimeException e) {
            // VNPay cần JSON đúng định dạng: lỗi bất kỳ thì trả 99 để cổng gửi lại IPN sau (P-06), không trả trang lỗi
            // 500
            log.error("IPN VNPay lỗi khi xử lý đơn {}", params.get("vnp_TxnRef"), e);
            return reply("99", "Unknown error");
        }
        return switch (result) {
            case OK -> reply("00", "Confirm Success");
            case INVALID_SIGNATURE -> reply("97", "Invalid Checksum");
            case ORDER_NOT_FOUND -> reply("01", "Order not Found");
            case INVALID_AMOUNT -> reply("04", "Invalid Amount");
            case ALREADY_CONFIRMED -> reply("02", "Order already confirmed");
        };
    }

    private static Map<String, String> reply(String code, String message) {
        return Map.of("RspCode", code, "Message", message);
    }

    /**
     * IP thật của người gửi. Sau nginx, {@code getRemoteAddr()} đã là IP lấy từ X-Forwarded-For nhờ
     * {@code server.forward-headers-strategy: native} (chỉ tin header khi request đến từ proxy nội bộ). Địa chỉ IPv4 viết
     * dạng IPv6 ({@code ::ffff:1.2.3.4}) được đưa về IPv4; IPv6 thật giữ nguyên (VnPayProvider tự đổi khi gửi cổng).
     */
    static String clientIp(HttpServletRequest request) {
        String ip = request.getRemoteAddr();
        if (ip == null || ip.isBlank()) {
            return null;
        }
        String lower = ip.toLowerCase(java.util.Locale.ROOT);
        return lower.startsWith("::ffff:") && lower.indexOf('.') > 0 ? ip.substring("::ffff:".length()) : ip;
    }
}
