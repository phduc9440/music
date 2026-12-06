package com.ptit.music_be.dto.response.member;

import java.util.List;

import com.ptit.music_be.dto.response.library.AlbumResponse;

import lombok.*;
import lombok.experimental.FieldDefaults;

/** Trang hồ sơ công khai: người dùng và các album công khai của họ (bản nhạc công khai tải riêng theo trang). */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class PublicProfileResponse {
    PublicMemberResponse member;
    List<AlbumResponse> albums;
}
