package com.ptit.music_be.service.library;

import java.util.List;

import com.ptit.music_be.dto.request.library.AlbumOrderRequest;
import com.ptit.music_be.dto.request.library.AlbumRequest;
import com.ptit.music_be.dto.response.library.AlbumItemResponse;
import com.ptit.music_be.dto.response.library.AlbumResponse;

public interface AlbumService {

    /** Album của tôi, sắp xếp theo tên. */
    List<AlbumResponse> getMyAlbums();

    AlbumResponse getAlbum(String id);

    AlbumResponse create(AlbumRequest request);

    AlbumResponse update(String id, AlbumRequest request);

    /** Xóa album (các bài nhạc trong đó không bị xóa). */
    void delete(String id);

    // ---- 3.10: bài trong album

    /** Các bài trong album theo thứ tự luyện tập. */
    List<AlbumItemResponse> getItems(String id);

    /** Thêm bài vào cuối album (phải xem được bài đó, không trùng). */
    List<AlbumItemResponse> addScore(String id, String scoreId);

    /** Bỏ bài khỏi album (bài nhạc không bị xóa). */
    List<AlbumItemResponse> removeScore(String id, String scoreId);

    /**
     * Bỏ nhiều bài một lần (bỏ hết hoặc không bỏ gì), đánh lại thứ tự. Lỗi: ALBUM_NOT_EXISTED (2601),
     * ALBUM_SCORE_NOT_IN_ALBUM (2605) khi danh sách rỗng hoặc có bài không nằm trong album.
     */
    List<AlbumItemResponse> removeScores(String id, AlbumOrderRequest request);

    /** Đổi thứ tự: danh sách scoreId phải đúng bằng tập bài hiện có. */
    List<AlbumItemResponse> reorder(String id, AlbumOrderRequest request);
}
