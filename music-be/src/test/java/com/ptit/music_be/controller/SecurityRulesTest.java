package com.ptit.music_be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import jakarta.servlet.http.Cookie;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import com.ptit.music_be.configuration.AuthCookies;
import com.ptit.music_be.configuration.MemberStatusGuard;

/**
 * Bảng quy tắc URL của SecurityConfig: khách, USER và ADMIN gọi các nhóm đường dẫn (public, cần đăng nhập, admin, IPN,
 * internal) thì nhận đúng mã. Đăng nhập thật bằng tài khoản mẫu (mật khẩu 12345678), mỗi lần từ một IP riêng để không
 * chạm giới hạn số lần đăng nhập. Cần MySQL đã chạy seed.
 */
@SpringBootTest
@AutoConfigureMockMvc
class SecurityRulesTest {

    @Autowired
    MockMvc mvc;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    MemberStatusGuard memberStatusGuard;

    private Cookie[] login(String email, String ip) throws Exception {
        MvcResult result = mvc.perform(post("/api/auth/login")
                        .with(request -> {
                            request.setRemoteAddr(ip);
                            return request;
                        })
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + email + "\",\"password\":\"12345678\"}"))
                .andExpect(status().isOk())
                .andReturn();
        Cookie access = result.getResponse().getCookie(AuthCookies.ACCESS);
        Cookie refresh = result.getResponse().getCookie(AuthCookies.REFRESH);
        assertThat(access).isNotNull();
        assertThat(refresh).isNotNull();
        return new Cookie[] {access, refresh};
    }

    @Test
    void guestReachesOnlyPublicEndpoints() throws Exception {
        mvc.perform(get("/api/public/scores")).andExpect(status().isOk());
        mvc.perform(get("/api/scores/me")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/admin/members")).andExpect(status().isUnauthorized());
        // IPN của cổng thanh toán không cần đăng nhập (chữ ký kiểm trong service), nên không phải 401
        int ipn = mvc.perform(get("/api/payments/vnpay/ipn"))
                .andReturn()
                .getResponse()
                .getStatus();
        assertThat(ipn).isNotEqualTo(401).isNotEqualTo(403);
    }

    @Test
    void userIsKeptOutOfAdminArea() throws Exception {
        Cookie[] user = login("user@music.com", "10.9.0.1");
        mvc.perform(get("/api/scores/me").cookie(user)).andExpect(status().isOk());
        mvc.perform(get("/api/admin/members").cookie(user)).andExpect(status().isForbidden());
    }

    @Test
    void adminReachesAdminArea() throws Exception {
        Cookie[] admin = login("admin@music.com", "10.9.0.2");
        mvc.perform(get("/api/admin/members").cookie(admin)).andExpect(status().isOk());
    }

    @Test
    void refreshTokenIsNotAcceptedAsAccessToken() throws Exception {
        Cookie[] user = login("user@music.com", "10.9.0.3");
        Cookie refresh = user[1];
        mvc.perform(get("/api/scores/me").header("Authorization", "Bearer " + refresh.getValue()))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void tokenIssuedBeforePasswordChangeIs401SoTheWebAppCanRefreshOrLogOut() throws Exception {
        String email = "an.vo@music.com";
        Cookie[] session = login(email, "10.9.0.5");
        Object before =
                jdbc.queryForObject("SELECT password_changed_at FROM members WHERE email = ?", Object.class, email);
        try {
            // Đổi mật khẩu ở thiết bị khác (mốc đổi sau thời điểm cấp token)
            jdbc.update("UPDATE members SET password_changed_at = NOW(6) + INTERVAL 1 DAY WHERE email = ?", email);
            memberStatusGuard.evict(email);
            mvc.perform(get("/api/scores/me").cookie(session)).andExpect(status().isUnauthorized());
        } finally {
            jdbc.update("UPDATE members SET password_changed_at = ? WHERE email = ?", before, email);
            memberStatusGuard.evict(email);
        }
    }

    @Test
    void userSessionDoesNotOpenInternalEndpoints() throws Exception {
        Cookie[] user = login("user@music.com", "10.9.0.4");
        mvc.perform(post("/internal/ai-tasks/x/progress")
                        .cookie(user)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"progress\":1,\"step\":\"PREPROCESS\"}"))
                .andExpect(status().isUnauthorized());
    }
}
