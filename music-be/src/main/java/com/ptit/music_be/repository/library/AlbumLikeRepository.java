package com.ptit.music_be.repository.library;

import java.util.Collection;
import java.util.List;
import java.util.Set;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import com.ptit.music_be.entity.AlbumLike;

@Repository
public interface AlbumLikeRepository extends JpaRepository<AlbumLike, String> {

    boolean existsByAlbumIdAndMemberId(String albumId, String memberId);

    @Modifying
    @Query("delete from AlbumLike l where l.album.id = :albumId and l.member.id = :memberId")
    int deleteByAlbumAndMember(@Param("albumId") String albumId, @Param("memberId") String memberId);

    /** Trong các album đang hiện, album nào người này đã thích (một truy vấn cho cả trang). */
    @Query("select l.album.id from AlbumLike l where l.member.id = :memberId and l.album.id in :albumIds")
    Set<String> findLikedAlbumIds(@Param("memberId") String memberId, @Param("albumIds") Collection<String> albumIds);

    /** Album đã thích, mới thích trước. */
    @Query("select l from AlbumLike l join fetch l.album where l.member.id = :memberId order by l.createdAt desc")
    List<AlbumLike> findByMemberNewestFirst(@Param("memberId") String memberId);
}
