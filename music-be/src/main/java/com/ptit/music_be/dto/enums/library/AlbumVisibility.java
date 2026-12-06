package com.ptit.music_be.dto.enums.library;

/** Giá trị lưu trong {@code Album.visibility}. Khác bản nhạc, album công khai không cần ADMIN duyệt. */
public enum AlbumVisibility {
    /** Chỉ chủ album thấy. */
    PRIVATE,
    /** Hiện ở Khám phá > Album; người khác chỉ thấy các bản nhạc đã công khai trong album. */
    PUBLIC
}
