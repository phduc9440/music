package com.ptit.music_be.configuration;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

class SecurityStartupChecksTest {

    @Test
    void shortOrMissingJwtKeyStopsStartup() {
        assertThatThrownBy(() -> SecurityStartupChecks.checkJwtKey("change_me_to_a_long_random_hex_string"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("64");
        assertThatThrownBy(() -> SecurityStartupChecks.checkJwtKey(null)).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> SecurityStartupChecks.checkJwtKey("")).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void keyOf64BytesOrMoreIsAccepted() {
        assertThatCode(() -> SecurityStartupChecks.checkJwtKey("a".repeat(64))).doesNotThrowAnyException();
        // Khóa mẫu của .env.example đủ dài: chỉ cảnh báo, demo vẫn chạy được
        assertThatCode(() -> new SecurityStartupChecks(
                                SecurityStartupChecks.PUBLIC_SAMPLE_KEYS.stream()
                                        .filter(k -> k.length() >= 64)
                                        .findFirst()
                                        .orElseThrow(),
                                "None")
                        .check())
                .doesNotThrowAnyException();
    }
}
