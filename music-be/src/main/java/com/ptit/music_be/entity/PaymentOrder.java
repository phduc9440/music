package com.ptit.music_be.entity;

import java.time.LocalDateTime;

import jakarta.persistence.*;

import org.hibernate.annotations.CreationTimestamp;

import com.ptit.music_be.dto.enums.billing.BillingPeriod;
import com.ptit.music_be.dto.enums.billing.PaymentKind;
import com.ptit.music_be.dto.enums.billing.PaymentProviderType;
import com.ptit.music_be.dto.enums.billing.PaymentStatus;

import lombok.*;
import lombok.experimental.FieldDefaults;

/** Đơn mua gói qua cổng thanh toán. Gói chỉ được bật khi đơn chuyển sang PAID từ thông báo (IPN) đã kiểm chữ ký. */
@Entity
@Table(name = "payment_orders")
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class PaymentOrder {

    /** Mỗi lần lấy link thanh toán (tạo đơn, mua lại, thanh toán tiếp) đơn có hạn mới chừng này phút. */
    public static final int LINK_TTL_MINUTES = 15;

    /** Hai đơn đã trả của cùng người cách nhau không quá chừng này phút thì cần xem lại (P-04). */
    public static final int REVIEW_MINUTES = 30;

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    String id;

    @Column(name = "order_code", nullable = false, unique = true, length = 40)
    String orderCode;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "member_id", nullable = false)
    Member member;

    @ManyToOne(fetch = FetchType.EAGER, optional = false)
    @JoinColumn(name = "plan_id", nullable = false)
    Plan plan;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 8)
    BillingPeriod period;

    /** Số tiền VND (số nguyên). */
    @Column(nullable = false)
    long amount;

    /** Mua mới hay gia hạn (tính lúc tạo đơn: đang dùng đúng gói này còn hạn thì là gia hạn). */
    @Builder.Default
    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 8)
    PaymentKind kind = PaymentKind.NEW;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    PaymentProviderType provider;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    PaymentStatus status;

    /** Mã giao dịch phía cổng (duy nhất). */
    @Column(name = "provider_txn_id", unique = true, length = 64)
    String providerTxnId;

    /** Dữ liệu thô cổng gửi về (JSON), để đối soát. */
    @Column(name = "raw_payload", columnDefinition = "TEXT")
    String rawPayload;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    LocalDateTime createdAt;

    @Column(name = "expires_at", nullable = false)
    LocalDateTime expiresAt;

    @Column(name = "paid_at")
    LocalDateTime paidAt;

    /**
     * Lúc lấy link thanh toán gần nhất, suy từ hạn đơn. VNPay tra cứu giao dịch theo đúng giờ tạo của link, không phải giờ
     * tạo đơn: hai giờ này khác nhau khi khách lấy lại link.
     */
    public LocalDateTime linkCreatedAt() {
        return expiresAt.minusMinutes(LINK_TTL_MINUTES);
    }

    /** Đơn khác phải được trả từ lúc này trở đi mới bị coi là sát đơn này. */
    public LocalDateTime reviewPaidFrom() {
        return linkCreatedAt().minusMinutes(REVIEW_MINUTES);
    }

    /** Đơn khác phải có hạn tới lúc này mới bị coi là sát đơn này (link của nó lấy không muộn hơn 30 phút sau khi đơn này trả). */
    public LocalDateTime reviewExpiresTo() {
        return paidAt.plusMinutes(REVIEW_MINUTES + LINK_TTL_MINUTES);
    }

    /**
     * Hai đơn đã trả có thể là trả nhầm hai lần (P-04): link của đơn này được lấy khi đơn kia chưa xác nhận, hoặc trong 30
     * phút sau đó, và ngược lại. Không chỉ so giờ trả, vì một đơn có thể được xác nhận muộn nhiều giờ.
     */
    public boolean paidCloseTo(PaymentOrder other) {
        return !other.paidAt.isBefore(reviewPaidFrom()) && !other.expiresAt.isAfter(reviewExpiresTo());
    }
}
