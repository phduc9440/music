package com.ptit.music_be.repository.library;

import java.util.List;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import com.ptit.music_be.dto.enums.library.AlbumVisibility;
import com.ptit.music_be.entity.Album;
import com.ptit.music_be.entity.Member;

@Repository
public interface AlbumRepository extends JpaRepository<Album, String> {
    List<Album> findByMember(Member member);

    List<Album> findByMemberIdAndVisibilityOrderByUpdatedAtDesc(String memberId, AlbumVisibility visibility);

    /** Cộng/trừ lượt thích ngay trong DB để hai người bấm cùng lúc không ghi đè nhau; không cho xuống dưới 0. */
    @Modifying
    @Query("update Album a set a.likeCount = case when a.likeCount + :delta < 0 then 0 else a.likeCount + :delta end"
            + " where a.id = :id")
    int addLikes(@Param("id") String id, @Param("delta") int delta);

    /**
     * Album công khai (có ít nhất một bài đã công khai) được thích nhiều nhất từ {@code since}; chỉ tính album có ít nhất
     * một lượt thích trong khoảng, cùng số lượt thì theo tổng lượt thích rồi cập nhật gần nhất.
     */
    @Query("""
			select a from Album a
			where a.visibility = :visibility
			and exists (select 1 from AlbumItem i join i.score s
						where i.album = a and s.visibility = 'PUBLIC' and s.deletedAt is null)
			and (select count(l) from AlbumLike l where l.album = a and l.createdAt >= :since) > 0
			order by (select count(l) from AlbumLike l where l.album = a and l.createdAt >= :since) desc,
					a.likeCount desc, a.updatedAt desc
			""")
    List<Album> topLikedSince(
            @Param("visibility") AlbumVisibility visibility,
            @Param("since") java.time.LocalDateTime since,
            Pageable pageable);

    /**
     * Album công khai có ít nhất một bài đã công khai (album rỗng với người ngoài thì không hiện), tìm theo tên album
     * hoặc tên chủ album. {@code keyword} đã viết thường và bọc %...%, null là không lọc.
     */
    @Query("""
			select a from Album a join a.member m
			where a.visibility = :visibility
			and exists (select 1 from AlbumItem i join i.score s
						where i.album = a and s.visibility = 'PUBLIC' and s.deletedAt is null)
			and (:keyword is null or lower(a.name) like :keyword or lower(m.fullName) like :keyword)
			""")
    Page<Album> searchPublic(
            @Param("visibility") AlbumVisibility visibility, @Param("keyword") String keyword, Pageable pageable);
}
