package com.ptit.music_be.service.library;

import java.util.List;

import com.ptit.music_be.dto.request.library.AlbumOrderRequest;
import com.ptit.music_be.dto.request.library.AlbumRequest;
import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.dto.response.library.AlbumItemResponse;
import com.ptit.music_be.dto.response.library.AlbumLikeResponse;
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

    // ---- Khám phá > Album (không cần đăng nhập)

    /**
     * Album công khai có ít nhất một bài công khai; sort: NEWEST (mặc định, mới cập nhật trước), MOST_LIKED hoặc NAME.
     */
    PageResponse<AlbumResponse> getPublicAlbums(int page, int size, String keyword, String sort);

    /** Album công khai; album riêng tư hoặc không còn bài công khai nào trả ALBUM_NOT_EXISTED. */
    AlbumResponse getPublicAlbum(String id);

    /** Các bài ĐÃ CÔNG KHAI trong album công khai, theo thứ tự của chủ album (bài riêng tư bị ẩn). */
    List<AlbumItemResponse> getPublicItems(String id);

    /** Top album công khai theo lượt thích từ {@code since} (giới hạn 1..20), chỉ album có lượt thích trong khoảng. */
    List<AlbumResponse> getTopAlbums(java.time.LocalDateTime since, int limit);

    /** Album công khai của một người (trang hồ sơ công khai), chỉ album có bài công khai. */
    List<AlbumResponse> getPublicAlbumsOfMember(String memberId);

    // ---- Thích album

    /** Thích album công khai (bấm lại không tính thêm). Album riêng tư trả ALBUM_NOT_EXISTED. */
    AlbumLikeResponse like(String id);

    /** Bỏ thích; vẫn bỏ được khi album đã chuyển về riêng tư. */
    AlbumLikeResponse unlike(String id);

    /** Album tôi đã thích mà vẫn còn công khai, mới thích trước. */
    List<AlbumResponse> getLikedAlbums();
}
