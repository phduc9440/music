package com.ptit.music_be.dto.request.library;

import com.ptit.music_be.dto.enums.library.AlbumVisibility;

import lombok.*;
import lombok.experimental.FieldDefaults;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class AlbumRequest {
    String name;
    String description;
    /** null: tạo mới thì PRIVATE, sửa thì giữ nguyên. */
    AlbumVisibility visibility;
}
