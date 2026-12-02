package com.ptit.music_be.event;

/**
 * Phát (trong transaction thanh toán) khi một đơn chuyển PAID và gói đã được bật. Nơi nghe chạy sau commit
 * ({@code @TransactionalEventListener(AFTER_COMMIT)}), nên lỗi gửi thông báo không làm rollback việc thanh toán (P-06) và
 * thanh toán rollback thì không có thông báo "thành công".
 *
 * @param memberId người mua
 * @param planName tên gói vừa bật
 * @param orderCode mã đơn
 */
public record PlanActivatedByPaymentEvent(String memberId, String planName, String orderCode) {}
