package com.ptit.music_be.dto.response.library;

import lombok.*;
import lombok.experimental.FieldDefaults;

/** Kết quả bấm thích / bỏ thích: trạng thái mới và tổng lượt thích. */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class AlbumLikeResponse {
    boolean liked;
    long likeCount;
}
