package com.ptit.music_be.repository.library;

import java.util.List;
import java.util.Optional;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import com.ptit.music_be.entity.Album;
import com.ptit.music_be.entity.AlbumItem;
import com.ptit.music_be.entity.Score;

@Repository
public interface AlbumItemRepository extends JpaRepository<AlbumItem, String> {

    List<AlbumItem> findByAlbumOrderByPositionAsc(Album album);

    List<AlbumItem> findByScore(Score score);

    boolean existsByAlbumAndScore(Album album, Score score);

    Optional<AlbumItem> findByAlbumAndScore(Album album, Score score);
}
