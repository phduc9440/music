package com.ptit.music_be.entity;

import java.time.LocalDateTime;

import jakarta.persistence.*;

import org.hibernate.annotations.CreationTimestamp;

import com.ptit.music_be.dto.enums.billing.PaymentEventSource;

import lombok.*;
import lombok.experimental.FieldDefaults;

/**
 * Một lần cổng báo kết quả / trang return / đối soát chạm tới một đơn (P-05). Chỉ ghi thêm: không có setter, không có
 * đường sửa hay xóa.
 */
@Entity
@Table(name = "payment_events")
@Getter
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class PaymentEvent {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    String id;

    /** Đơn có mã trùng mã cổng gửi; null nếu không có (mã lạ, mã giả). */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "order_id", updatable = false)
    PaymentOrder order;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16, updatable = false)
    PaymentEventSource source;

    /** Tham số thô (JSON). */
    @Column(columnDefinition = "TEXT", updatable = false)
    String payload;

    @Column(nullable = false, length = 32, updatable = false)
    String result;

    @Column(name = "client_ip", length = 45, updatable = false)
    String clientIp;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    LocalDateTime createdAt;
}
