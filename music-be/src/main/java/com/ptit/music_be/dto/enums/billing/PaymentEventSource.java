package com.ptit.music_be.dto.enums.billing;

/** Nguồn của một sự kiện thanh toán: IPN cổng gọi, trang return trình duyệt gửi về, hay job đối soát hỏi lại cổng. */
public enum PaymentEventSource {
    IPN,
    RETURN,
    QUERYDR
}
