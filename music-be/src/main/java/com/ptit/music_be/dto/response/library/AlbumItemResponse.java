package com.ptit.music_be.dto.response.library;

import com.ptit.music_be.dto.enums.score.DifficultyLevel;

import lombok.*;
import lombok.experimental.FieldDefaults;

/** Một bài trong album. */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class AlbumItemResponse {
    String scoreId;
    String title;
    String composer;
    DifficultyLevel difficulty;
    Integer measureCount;
    /** Thứ tự bắt đầu từ 1. */
    int position;
    /** PRIVATE / PENDING / PUBLIC của bản nhạc: bài không PUBLIC bị ẩn khi người khác xem album công khai. */
    String visibility;
    /** Ảnh bìa người dùng tải lên, không có thì ảnh trang 1 (đường dẫn công khai). */
    String coverUrl;
}
