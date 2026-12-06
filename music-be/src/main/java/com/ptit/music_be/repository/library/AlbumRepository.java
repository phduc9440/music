package com.ptit.music_be.repository.library;

import java.util.List;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.Album;

@Repository
public interface AlbumRepository extends JpaRepository<Album, String> {

    List<Album> findByMember(Member member);
}
