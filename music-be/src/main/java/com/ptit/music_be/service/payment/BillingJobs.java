package com.ptit.music_be.service.payment;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import com.ptit.music_be.utils.AppTime;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Mỗi 5 phút đối soát các đơn PENDING quá hạn: hỏi lại cổng (querydr) từng đơn; cổng báo đã trả thì PAID và bật gói,
 * báo thất bại thì FAILED, không có giao dịch thì EXPIRED; không hỏi được thì để PENDING và hỏi lại lần sau. IPN đến muộn cho đơn đã EXPIRED vẫn bật gói (xem
 * PaymentServiceImpl.handleIpn).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class BillingJobs {

    private final PaymentService paymentService;

    @Scheduled(cron = "${billing.order-expiry-cron:0 */5 * * * *}", zone = AppTime.ZONE_ID)
    public void expireOrders() {
        int n = paymentService.expirePending();
        if (n > 0) {
            log.info("Đối soát xong {} đơn thanh toán quá hạn", n);
        }
    }
}
