package com.ptit.music_be.service.payment.impl;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.HexFormat;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import org.springframework.stereotype.Component;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ptit.music_be.dto.enums.billing.PaymentProviderType;
import com.ptit.music_be.entity.PaymentOrder;
import com.ptit.music_be.service.payment.PaymentProvider;
import com.ptit.music_be.service.payment.VnPayProperties;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * VNPay (phiên bản 2.1.0). Chữ ký là HMAC-SHA512 của các tham số {@code vnp_*} sắp theo tên, nối dạng
 * {@code khóa=giá trị} (giá trị mã hóa URL) bằng dấu {@code &}. Số tiền gửi cho VNPay nhân 100.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class VnPayProvider implements PaymentProvider {

    static final ZoneId VN_ZONE = ZoneId.of("Asia/Ho_Chi_Minh");
    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyyMMddHHmmss");
    private static final String SUCCESS_CODE = "00";
    private static final String NOT_FOUND_CODE = "91";

    private final VnPayProperties props;
    private final ObjectMapper objectMapper;
    private final HttpClient http =
            HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    @Override
    public PaymentProviderType type() {
        return PaymentProviderType.VNPAY;
    }

    @Override
    public boolean isConfigured() {
        return props.isConfigured();
    }

    @Override
    public PaymentInit createPayment(PaymentOrder order, PaymentContext context) {
        Map<String, String> p = new TreeMap<>();
        p.put("vnp_Version", "2.1.0");
        p.put("vnp_Command", "pay");
        p.put("vnp_TmnCode", props.getTmnCode());
        p.put("vnp_Amount", String.valueOf(order.getAmount() * 100));
        p.put("vnp_CurrCode", "VND");
        p.put("vnp_TxnRef", order.getOrderCode());
        p.put(
                "vnp_OrderInfo",
                "Thanh toan goi " + order.getPlan().getCode() + " "
                        + order.getPeriod().name());
        p.put("vnp_OrderType", "other");
        p.put("vnp_Locale", "en".equals(context.locale()) ? "en" : "vn");
        p.put("vnp_ReturnUrl", props.getReturnUrl());
        p.put("vnp_IpAddr", vnpIp(context.clientIp()));
        p.put("vnp_CreateDate", vnTime(order.linkCreatedAt()));
        p.put("vnp_ExpireDate", vnTime(order.getExpiresAt()));

        String query = canonical(p);
        return new PaymentInit(props.getPayUrl() + "?" + query + "&vnp_SecureHash=" + sign(query));
    }

    @Override
    public PaymentCallback parseCallback(Map<String, String> params) {
        String received = params.get("vnp_SecureHash");
        Map<String, String> signed = new TreeMap<>();
        params.forEach((k, v) -> {
            if (k.startsWith("vnp_") && !k.equals("vnp_SecureHash") && !k.equals("vnp_SecureHashType") && v != null) {
                signed.put(k, v);
            }
        });
        boolean valid = received != null
                && props.isConfigured()
                && MessageDigest.isEqual(
                        sign(canonical(signed)).getBytes(StandardCharsets.US_ASCII),
                        received.toLowerCase().getBytes(StandardCharsets.US_ASCII));
        if (!valid) {
            return new PaymentCallback(false, null, 0, null, false);
        }
        long amount;
        try {
            amount = Long.parseLong(signed.getOrDefault("vnp_Amount", "0")) / 100;
        } catch (NumberFormatException e) {
            amount = -1;
        }
        boolean success = SUCCESS_CODE.equals(signed.get("vnp_ResponseCode"))
                && SUCCESS_CODE.equals(signed.get("vnp_TransactionStatus"));
        return new PaymentCallback(true, signed.get("vnp_TxnRef"), amount, signed.get("vnp_TransactionNo"), success);
    }

    @Override
    public Optional<PaymentCallback> queryTransaction(PaymentOrder order) {
        if (!props.isConfigured()) {
            return Optional.empty();
        }
        String requestId = UUID.randomUUID().toString().replace("-", "");
        String createDate = STAMP.format(ZonedDateTime.now(VN_ZONE));
        // Phải bằng vnp_CreateDate của link thanh toán, nếu không VNPay báo không có giao dịch
        String txnDate = vnTime(order.linkCreatedAt());
        String orderInfo = "Kiem tra ket qua giao dich " + order.getOrderCode();
        String ip = "127.0.0.1";
        // Thứ tự trường ký theo tài liệu VNPay querydr
        String data = String.join(
                "|",
                requestId,
                "2.1.0",
                "querydr",
                props.getTmnCode(),
                order.getOrderCode(),
                txnDate,
                createDate,
                ip,
                orderInfo);
        Map<String, String> body = new TreeMap<>();
        body.put("vnp_RequestId", requestId);
        body.put("vnp_Version", "2.1.0");
        body.put("vnp_Command", "querydr");
        body.put("vnp_TmnCode", props.getTmnCode());
        body.put("vnp_TxnRef", order.getOrderCode());
        body.put("vnp_OrderInfo", orderInfo);
        body.put("vnp_TransactionDate", txnDate);
        body.put("vnp_CreateDate", createDate);
        body.put("vnp_IpAddr", ip);
        body.put("vnp_SecureHash", sign(data));
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(props.getQueryUrl()))
                    .timeout(Duration.ofSeconds(10))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(objectMapper.writeValueAsString(body)))
                    .build();
            HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) {
                throw new NoAnswerException("HTTP " + response.statusCode());
            }
            return parseQueryResponse(objectMapper.readTree(response.body()));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new NoAnswerException("bị ngắt khi đang chờ cổng");
        } catch (IOException e) {
            throw new NoAnswerException("lỗi kết nối: " + e);
        }
    }

    /**
     * Đọc phản hồi querydr và kiểm chữ ký. Cổng không có giao dịch (mã 91) thì trả rỗng; chữ ký sai hoặc mã lỗi khác thì
     * ném {@link NoAnswerException}.
     */
    Optional<PaymentCallback> parseQueryResponse(JsonNode json) {
        String[] fields = {
            "vnp_ResponseId",
            "vnp_Command",
            "vnp_ResponseCode",
            "vnp_Message",
            "vnp_TmnCode",
            "vnp_TxnRef",
            "vnp_Amount",
            "vnp_BankCode",
            "vnp_PayDate",
            "vnp_TransactionNo",
            "vnp_TransactionType",
            "vnp_TransactionStatus",
            "vnp_OrderInfo",
            "vnp_PromotionCode",
            "vnp_PromotionAmount"
        };
        StringBuilder data = new StringBuilder();
        for (int i = 0; i < fields.length; i++) {
            if (i > 0) {
                data.append('|');
            }
            data.append(json.path(fields[i]).asText(""));
        }
        String received = json.path("vnp_SecureHash").asText("");
        String code = json.path("vnp_ResponseCode").asText();
        if (received.isEmpty() && !SUCCESS_CODE.equals(code)) {
            // VNPay báo lỗi thì không kèm chữ ký; mã 91 chỉ đóng đơn, không bật gói, nên không cần chữ ký
            return noTransaction(json, code);
        }
        boolean valid = props.isConfigured()
                && MessageDigest.isEqual(
                        sign(data.toString()).getBytes(StandardCharsets.US_ASCII),
                        received.toLowerCase().getBytes(StandardCharsets.US_ASCII));
        if (!valid) {
            throw new NoAnswerException("sai chữ ký phản hồi");
        }
        if (!SUCCESS_CODE.equals(code)) {
            return noTransaction(json, code);
        }
        long amount;
        try {
            amount = Long.parseLong(json.path("vnp_Amount").asText("0")) / 100;
        } catch (NumberFormatException e) {
            amount = -1;
        }
        boolean success = SUCCESS_CODE.equals(json.path("vnp_TransactionStatus").asText());
        return Optional.of(new PaymentCallback(
                true,
                json.path("vnp_TxnRef").asText(null),
                amount,
                json.path("vnp_TransactionNo").asText(null),
                success));
    }

    /** Mã 91 là không tìm thấy giao dịch (khách chưa trả); mã khác là cổng không trả lời được. */
    private static Optional<PaymentCallback> noTransaction(JsonNode json, String code) {
        if (NOT_FOUND_CODE.equals(code)) {
            return Optional.empty();
        }
        throw new NoAnswerException(
                "mã " + code + ", " + json.path("vnp_Message").asText());
    }

    /** Giờ máy chủ → chuỗi giờ Việt Nam của VNPay. */
    private static String vnTime(LocalDateTime time) {
        return STAMP.format(time.atZone(ZoneId.systemDefault()).withZoneSameInstant(VN_ZONE));
    }

    private static String canonical(Map<String, String> sorted) {
        StringBuilder sb = new StringBuilder();
        sorted.forEach((k, v) -> {
            if (v == null || v.isEmpty()) {
                return;
            }
            if (sb.length() > 0) {
                sb.append('&');
            }
            sb.append(k).append('=').append(URLEncoder.encode(v, StandardCharsets.US_ASCII));
        });
        return sb.toString();
    }

    private String sign(String data) {
        try {
            Mac mac = Mac.getInstance("HmacSHA512");
            mac.init(new SecretKeySpec(props.getHashSecret().getBytes(StandardCharsets.UTF_8), "HmacSHA512"));
            return HexFormat.of().formatHex(mac.doFinal(data.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException | InvalidKeyException e) {
            throw new IllegalStateException("Không ký được yêu cầu VNPay", e);
        }
    }

    /**
     * vnp_IpAddr nhận IPv4: IP rỗng hoặc IPv6 thì gửi 127.0.0.1 (như trước P-10), còn IP thật vẫn được ghi ở nhật ký
     * thanh toán.
     */
    static String vnpIp(String ip) {
        return ip == null || ip.isBlank() || ip.contains(":") ? "127.0.0.1" : ip;
    }
}
