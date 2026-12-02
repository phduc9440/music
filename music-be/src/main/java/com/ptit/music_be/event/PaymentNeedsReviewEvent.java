package com.ptit.music_be.event;

/**
 * Phát (trong transaction thanh toán) khi đơn vừa PAID mà cùng người còn đơn khác đã trả trong vòng 30 phút (P-04): có
 * thể khách đã trả cả link cũ lẫn link mới. Nơi nghe báo quản trị viên sau commit.
 *
 * @param orderCode đơn vừa trả
 * @param email người mua
 */
public record PaymentNeedsReviewEvent(String orderCode, String email) {}
