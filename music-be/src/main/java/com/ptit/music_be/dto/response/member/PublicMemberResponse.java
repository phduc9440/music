package com.ptit.music_be.dto.response.member;

import java.time.LocalDateTime;

import lombok.*;
import lombok.experimental.FieldDefaults;

/** Thông tin công khai của một người dùng (kết quả tìm "Mọi người", đầu trang hồ sơ). Không bao giờ có email. */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class PublicMemberResponse {
    String id;
    String fullName;
    String avatarUrl;
    long publicScoreCount;
    long publicAlbumCount;
    LocalDateTime joinedAt;
}
