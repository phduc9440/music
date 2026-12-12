package com.ptit.music_be.service.home;

import java.time.LocalDate;
import java.time.LocalDateTime;

/** Khoảng thời gian của "Top" ở trang chủ: tính từ bây giờ lùi lại 7 / 30 / 365 ngày. */
public enum LeaderboardPeriod {
    WEEK(7),
    MONTH(30),
    YEAR(365);

    private final int days;

    LeaderboardPeriod(int days) {
        this.days = days;
    }

    public LocalDateTime since() {
        return LocalDateTime.now().minusDays(days);
    }

    /** Ngày đầu của khoảng (tính cả hôm nay), dùng cho bảng đếm theo ngày. */
    public LocalDate sinceDate() {
        return LocalDate.now().minusDays(days - 1L);
    }

    /** Không hiểu giá trị thì dùng MONTH (không báo lỗi để link cũ không hỏng). */
    public static LeaderboardPeriod parse(String value) {
        if (value != null) {
            for (LeaderboardPeriod p : values()) {
                if (p.name().equalsIgnoreCase(value.trim())) {
                    return p;
                }
            }
        }
        return MONTH;
    }
}
