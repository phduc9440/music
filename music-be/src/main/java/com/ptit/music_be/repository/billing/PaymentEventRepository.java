package com.ptit.music_be.repository.billing;

import java.util.List;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import com.ptit.music_be.entity.PaymentEvent;

@Repository
public interface PaymentEventRepository extends JpaRepository<PaymentEvent, String> {

    /** Nhật ký của một đơn theo thứ tự thời gian. */
    List<PaymentEvent> findByOrderIdOrderByCreatedAtAsc(String orderId);
}
