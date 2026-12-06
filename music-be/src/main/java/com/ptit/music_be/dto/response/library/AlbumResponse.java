package com.ptit.music_be.dto.response.library;

import java.time.LocalDateTime;
import java.util.List;

import com.ptit.music_be.dto.enums.library.AlbumVisibility;

import lombok.*;
import lombok.experimental.FieldDefaults;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class AlbumResponse {
    String id;
    String name;
    String description;
    /** Chủ album thấy mọi bài; ở Khám phá chỉ đếm bài đã công khai. */
    long scoreCount;
    /** Số bài người khác xem được khi album công khai (bài PUBLIC); chủ album dùng để biết bài nào bị ẩn. */
    long publicScoreCount;

    AlbumVisibility visibility;
    /** Tên hiển thị của chủ album (không bao giờ trả email). */
    String ownerName;

    String ownerId;
    /** Ảnh bìa của tối đa 4 bài đầu (bài công khai ở Khám phá), để ghép thành bìa album. */
    List<String> coverUrls;

    long likeCount;
    /** Người đang xem đã thích album này chưa (false khi chưa đăng nhập). */
    boolean likedByMe;

    LocalDateTime createdAt;
    LocalDateTime updatedAt;
}
