package com.ptit.music_be.service.payment.impl;

import java.util.Map;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ptit.music_be.dto.enums.billing.PaymentEventSource;
import com.ptit.music_be.entity.PaymentEvent;
import com.ptit.music_be.repository.billing.PaymentEventRepository;
import com.ptit.music_be.repository.billing.PaymentOrderRepository;
import com.ptit.music_be.service.payment.PaymentEventService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

@Slf4j
@Service
@RequiredArgsConstructor
public class PaymentEventServiceImpl implements PaymentEventService {

    static final int MAX_RESULT = 32;
    static final int MAX_IP = 45;
    static final int MAX_PAYLOAD = 16_000;

    private final PaymentEventRepository eventRepository;
    private final PaymentOrderRepository orderRepository;
    private final ObjectMapper objectMapper;

    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void record(
            PaymentEventSource source, String orderCode, Map<String, ?> payload, String result, String clientIp) {
        try {
            eventRepository.save(PaymentEvent.builder()
                    .order(
                            orderCode == null || orderCode.isBlank()
                                    ? null
                                    : orderRepository.findByOrderCode(orderCode).orElse(null))
                    .source(source)
                    .payload(cut(toJson(payload), MAX_PAYLOAD))
                    .result(cut(result == null ? "ERROR" : result, MAX_RESULT))
                    .clientIp(cut(clientIp, MAX_IP))
                    .build());
        } catch (RuntimeException e) {
            log.error("Không ghi được nhật ký thanh toán {} {} {}", source, orderCode, result, e);
        }
    }

    private String toJson(Map<String, ?> payload) {
        if (payload == null) {
            return null;
        }
        try {
            return objectMapper.writeValueAsString(payload);
        } catch (JsonProcessingException e) {
            return String.valueOf(payload);
        }
    }

    private static String cut(String s, int max) {
        return s == null || s.length() <= max ? s : s.substring(0, max);
    }
}
