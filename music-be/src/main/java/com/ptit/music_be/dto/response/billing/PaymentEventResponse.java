package com.ptit.music_be.dto.response.billing;

import java.time.LocalDateTime;

import lombok.*;
import lombok.experimental.FieldDefaults;

/** Một dòng nhật ký thanh toán của đơn (trang quản trị thanh toán). */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class PaymentEventResponse {
    String id;
    /** IPN / RETURN / QUERYDR. */
    String source;

    String result;
    /** Tham số thô (JSON). */
    String payload;

    String clientIp;
    LocalDateTime createdAt;
}
