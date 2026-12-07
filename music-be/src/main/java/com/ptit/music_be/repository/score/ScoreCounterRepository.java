package com.ptit.music_be.repository.score;

import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.Repository;
import org.springframework.data.repository.query.Param;

import com.ptit.music_be.entity.Score;

/**
 * Các bộ đếm của bản nhạc. Tách khỏi {@link ScoreRepository} để chỉ chứa câu lệnh cập nhật nguyên tử, không đọc rồi ghi
 * lại cả entity (hai người xem cùng lúc không làm mất lượt).
 */
public interface ScoreCounterRepository extends Repository<Score, String> {

    /** Tăng lượt xem thêm 1 trong một câu UPDATE; trả về số dòng bị ảnh hưởng (0 nếu không có bản nhạc). */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("UPDATE Score s SET s.viewCount = COALESCE(s.viewCount, 0) + 1 WHERE s.id = :scoreId")
    int incrementViewCount(@Param("scoreId") String scoreId);

    /** Cộng một lượt xem vào bảng đếm theo ngày (tạo dòng của ngày nếu chưa có). */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
            value = "INSERT INTO score_view_daily (score_id, view_date, views) VALUES (:scoreId, :day, 1)"
                    + " ON DUPLICATE KEY UPDATE views = views + 1",
            nativeQuery = true)
    int addDailyView(@Param("scoreId") String scoreId, @Param("day") java.time.LocalDate day);

    /**
     * Bản nhạc công khai được xem nhiều nhất từ ngày {@code since}: mỗi dòng [scoreId, tổng lượt xem trong khoảng],
     * nhiều nhất trước, tối đa {@code limit} dòng.
     */
    @Query(
            value = "SELECT v.score_id, SUM(v.views) AS total FROM score_view_daily v"
                    + " JOIN scores s ON s.id = v.score_id"
                    + " WHERE v.view_date >= :since AND s.visibility = 'PUBLIC' AND s.original_score_id IS NULL"
                    + " AND s.deleted_at IS NULL"
                    + " GROUP BY v.score_id ORDER BY total DESC, v.score_id LIMIT :limit",
            nativeQuery = true)
    java.util.List<Object[]> topViewedSince(@Param("since") java.time.LocalDate since, @Param("limit") int limit);

    /** Lượt xem hiện tại (0 nếu cột còn null). */
    @Query("SELECT COALESCE(s.viewCount, 0) FROM Score s WHERE s.id = :scoreId")
    Long findViewCount(@Param("scoreId") String scoreId);
}
