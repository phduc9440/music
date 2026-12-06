package com.ptit.music_be.configuration;

import java.nio.charset.StandardCharsets;
import java.util.Set;

import jakarta.annotation.PostConstruct;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import lombok.extern.slf4j.Slf4j;

/**
 * Kiểm tra cấu hình bảo mật lúc khởi động, để lỗi hiện ngay khi bật server thay vì lúc người dùng đăng nhập:
 *
 * <ul>
 *   <li>Khóa ký JWT (HS512) phải dài ít nhất 64 byte. Khóa ngắn hơn làm mọi lần đăng nhập lỗi khi ký token, nên dừng
 *       khởi động với thông báo rõ ràng.
 *   <li>Khóa trùng giá trị mẫu công khai (.env.example, application.yaml.example): chỉ cảnh báo, vì bản demo chạy
 *       {@code cp .env.example .env} vẫn phải lên được.
 *   <li>Cookie đăng nhập {@code SameSite=None}: CSRF đang tắt và chỉ được che bởi SameSite=Lax, nên cảnh báo.
 * </ul>
 */
@Component
@Slf4j
public class SecurityStartupChecks {

    /** HS512 cần khóa tối thiểu 512 bit. */
    static final int MIN_JWT_KEY_BYTES = 64;

    /** Giá trị mẫu có trong repo, ai cũng biết. */
    static final Set<String> PUBLIC_SAMPLE_KEYS = Set.of(
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
                    + "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "change_me_to_a_long_random_hex_string");

    private final String jwtSignerKey;
    private final String cookieSameSite;

    public SecurityStartupChecks(
            @Value("${jwt.signerKey}") String jwtSignerKey,
            @Value("${app.auth.cookie-same-site:Lax}") String cookieSameSite) {
        this.jwtSignerKey = jwtSignerKey;
        this.cookieSameSite = cookieSameSite;
    }

    @PostConstruct
    void check() {
        checkJwtKey(jwtSignerKey);
        if (PUBLIC_SAMPLE_KEYS.contains(jwtSignerKey)) {
            log.warn("JWT_SIGNER_KEY đang là giá trị mẫu công khai trong repo. Chỉ dùng để demo, hãy đổi khi triển khai"
                    + " thật (ví dụ: openssl rand -hex 64).");
        }
        if ("none".equalsIgnoreCase(cookieSameSite)) {
            log.warn("Cookie đăng nhập đang SameSite=None trong khi CSRF tắt: trang web khác có thể gửi request kèm"
                    + " cookie. Chỉ dùng None khi có thêm chống CSRF.");
        }
    }

    static void checkJwtKey(String key) {
        int length = key == null ? 0 : key.getBytes(StandardCharsets.UTF_8).length;
        if (length < MIN_JWT_KEY_BYTES) {
            throw new IllegalStateException("jwt.signerKey (JWT_SIGNER_KEY) dài " + length + " byte, HS512 cần ít nhất "
                    + MIN_JWT_KEY_BYTES + " byte. Tạo khóa bằng: openssl rand -hex 64");
        }
    }
}
