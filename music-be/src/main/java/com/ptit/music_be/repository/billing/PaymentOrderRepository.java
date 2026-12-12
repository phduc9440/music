package com.ptit.music_be.repository.billing;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;

import jakarta.persistence.LockModeType;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import com.ptit.music_be.dto.enums.billing.PaymentKind;
import com.ptit.music_be.dto.enums.billing.PaymentStatus;
import com.ptit.music_be.entity.PaymentOrder;

@Repository
public interface PaymentOrderRepository extends JpaRepository<PaymentOrder, String> {

    Optional<PaymentOrder> findByOrderCode(String orderCode);

    boolean existsByPlanId(String planId);

    /** Khóa dòng khi xử lý IPN để hai thông báo đến cùng lúc không cùng kích hoạt gói. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select o from PaymentOrder o where o.orderCode = :code")
    Optional<PaymentOrder> findByOrderCodeForUpdate(@Param("code") String code);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select o from PaymentOrder o where o.id = :id")
    Optional<PaymentOrder> findByIdForUpdate(@Param("id") String id);

    /**
     * Chủ đơn, đọc không khóa và không nạp entity đơn: dùng để khóa dòng member trước rồi mới khóa đơn (thứ tự khóa
     * member → order, tránh deadlock với createOrder / activate).
     */
    @Query("select o.member.id from PaymentOrder o where o.orderCode = :code")
    Optional<String> findMemberIdByOrderCode(@Param("code") String code);

    @Query("select o.member.id from PaymentOrder o where o.id = :id")
    Optional<String> findMemberIdById(@Param("id") String id);

    List<PaymentOrder> findByMemberEmailOrderByCreatedAtDesc(String email);

    /**
     * Lọc theo trạng thái và/hoặc loại đơn; tham số null thì không lọc theo tiêu chí đó. {@code needsReview} true thì chỉ
     * lấy đơn cần xem lại (P-04), cùng điều kiện với {@link PaymentOrder#paidCloseTo}: 45 phút = 30 phút cửa sổ + 15 phút
     * hạn của link.
     */
    @Query("select o from PaymentOrder o where (:status is null or o.status = :status)"
            + " and (:kind is null or o.kind = :kind)"
            + " and (:needsReview = false or (o.status in ('PAID', 'REFUNDED') and exists ("
            + "select 1 from PaymentOrder x where x.member = o.member and x.id <> o.id"
            + " and x.status in ('PAID', 'REFUNDED')"
            + " and x.expiresAt <= o.paidAt + 45 minute and o.expiresAt <= x.paidAt + 45 minute)))")
    Page<PaymentOrder> search(
            @Param("status") PaymentStatus status,
            @Param("kind") PaymentKind kind,
            @Param("needsReview") boolean needsReview,
            Pageable pageable);

    /**
     * Đơn đã trả (PAID / REFUNDED) của các thành viên, trả từ {@code paidFrom} và có hạn tới {@code expiresTo}: để tính cờ
     * cần xem lại cho một trang.
     */
    @Query("select o from PaymentOrder o where o.member.id in :memberIds and o.status in ('PAID', 'REFUNDED')"
            + " and o.paidAt >= :paidFrom and o.expiresAt <= :expiresTo")
    List<PaymentOrder> findPaidOfMembers(
            @Param("memberIds") Collection<String> memberIds,
            @Param("paidFrom") LocalDateTime paidFrom,
            @Param("expiresTo") LocalDateTime expiresTo);

    /**
     * Đơn đã trả khác của cùng người, trả từ {@code paidFrom} và có hạn tới {@code expiresTo}. Locking read (FOR SHARE) để thấy cả đơn vừa được IPN
     * khác commit trong lúc chờ khóa member, dù snapshot REPEATABLE READ của giao dịch này lập từ trước.
     */
    @Lock(LockModeType.PESSIMISTIC_READ)
    @Query("select o from PaymentOrder o where o.member.id = :memberId and o.id <> :orderId"
            + " and o.status in ('PAID', 'REFUNDED') and o.paidAt >= :paidFrom and o.expiresAt <= :expiresTo")
    List<PaymentOrder> findOtherPaidOfMember(
            @Param("memberId") String memberId,
            @Param("orderId") String orderId,
            @Param("paidFrom") LocalDateTime paidFrom,
            @Param("expiresTo") LocalDateTime expiresTo);

    /** Mã các đơn ở trạng thái {@code status} đã quá hạn; chỉ lấy mã để job đối soát xử lý từng đơn một. */
    @Query("select o.orderCode from PaymentOrder o where o.status = :status and o.expiresAt < :time")
    List<String> findCodesByStatusAndExpiresAtBefore(
            @Param("status") PaymentStatus status, @Param("time") LocalDateTime time);

    @Query("select o from PaymentOrder o where o.status in :statuses and o.paidAt >= :from and o.paidAt < :to")
    List<PaymentOrder> findPaidBetween(
            @Param("statuses") Collection<PaymentStatus> statuses,
            @Param("from") LocalDateTime from,
            @Param("to") LocalDateTime to);
}
