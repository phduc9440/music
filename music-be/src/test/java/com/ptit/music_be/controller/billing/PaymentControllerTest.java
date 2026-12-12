package com.ptit.music_be.controller.billing;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.Map;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

import com.ptit.music_be.service.payment.PaymentService;
import com.ptit.music_be.service.payment.PaymentService.IpnResult;

class PaymentControllerTest {

    private final PaymentService service = mock(PaymentService.class);
    private final PaymentController controller = new PaymentController(service);

    @Test
    void ipnMapsResultsToVnpayCodes() {
        when(service.handleIpn(any(), any(), any())).thenReturn(IpnResult.OK, IpnResult.ALREADY_CONFIRMED);

        assertEquals(
                "00",
                controller.vnpayIpn(Map.of(), new MockHttpServletRequest()).get("RspCode"));
        assertEquals(
                "02",
                controller.vnpayIpn(Map.of(), new MockHttpServletRequest()).get("RspCode"));
    }

    @Test
    void ipnThatFailsReturnsJson99SoGatewayRetries() {
        when(service.handleIpn(any(), any(), any())).thenThrow(new IllegalStateException("db down"));

        Map<String, String> reply = controller.vnpayIpn(Map.of("vnp_TxnRef", "MU1"), new MockHttpServletRequest());

        assertEquals("99", reply.get("RspCode"));
    }

    @Test
    void clientIpIsTheRealAddressWithMappedIpv4Unwrapped() {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr("203.0.113.9");
        assertEquals("203.0.113.9", PaymentController.clientIp(request));
        request.setRemoteAddr("::ffff:198.51.100.4");
        assertEquals("198.51.100.4", PaymentController.clientIp(request));
        request.setRemoteAddr("2001:db8::1");
        assertEquals("2001:db8::1", PaymentController.clientIp(request), "IPv6 giữ nguyên cho nhật ký");
    }

    @Test
    void ipnPassesRealClientIpToService() {
        when(service.handleIpn(any(), any(), any())).thenReturn(IpnResult.OK);
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr("::ffff:113.160.92.202");

        controller.vnpayIpn(Map.of(), request);

        org.mockito.Mockito.verify(service).handleIpn(any(), any(), org.mockito.ArgumentMatchers.eq("113.160.92.202"));
    }
}
