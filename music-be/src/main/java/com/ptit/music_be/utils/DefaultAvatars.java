package com.ptit.music_be.utils;

import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.zip.CRC32;

/**
 * Ảnh đại diện mặc định cho tài khoản chưa có ảnh: file tĩnh của web ({@code public/avatars}), chọn cố định theo email.
 * Công thức phải giống migration {@code V202612102200__auth_default_avatars.sql}.
 */
public final class DefaultAvatars {

    private static final String PREFIX = "/avatars/avatar-";
    private static final int COUNT = 8;

    private DefaultAvatars() {}

    public static String forEmail(String email) {
        CRC32 crc = new CRC32();
        crc.update((email == null ? "" : email.toLowerCase(Locale.ROOT)).getBytes(StandardCharsets.UTF_8));
        return PREFIX + (crc.getValue() % COUNT + 1) + ".svg";
    }

    public static boolean isDefault(String url) {
        return url != null && url.startsWith(PREFIX);
    }
}
