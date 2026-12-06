package com.ptit.music_be.service.library.impl;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import com.ptit.music_be.dto.request.library.AlbumOrderRequest;
import com.ptit.music_be.dto.response.library.AlbumItemResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.Album;
import com.ptit.music_be.entity.AlbumItem;
import com.ptit.music_be.entity.Score;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.ErrorCode;
import com.ptit.music_be.exception.code.LibraryErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.library.AlbumItemRepository;
import com.ptit.music_be.repository.library.AlbumRepository;
import com.ptit.music_be.repository.score.ScoreRepository;

/** Bỏ nhiều bài khỏi album cùng lúc: bỏ hết hoặc không bỏ gì, đánh lại thứ tự. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class AlbumServiceImplTest {

    @Mock
    AlbumRepository albumRepository;

    @Mock
    AlbumItemRepository albumItemRepository;

    @Mock
    ScoreRepository scoreRepository;

    @Mock
    MemberRepository memberRepository;

    @InjectMocks
    AlbumServiceImpl service;

    Member me;
    Album album;
    List<AlbumItem> stored;

    @BeforeEach
    void setUp() {
        me = Member.builder().id("m1").email("me@x.com").build();
        album = Album.builder().id("pl-1").member(me).name("Luyện ngón").build();
        stored = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            Score score = Score.builder().id("s" + i).title("Bài " + i).build();
            AlbumItem item = AlbumItem.builder()
                    .id("it" + i)
                    .album(album)
                    .score(score)
                    .position(i)
                    .build();
            stored.add(item);
            album.getAlbumItems().add(item);
        }
        SecurityContextHolder.getContext()
                .setAuthentication(new TestingAuthenticationToken("me@x.com", "x", "ROLE_USER"));
        when(memberRepository.findByEmail("me@x.com")).thenReturn(Optional.of(me));
        when(albumRepository.findById("pl-1")).thenReturn(Optional.of(album));
        when(albumItemRepository.findByAlbumOrderByPositionAsc(album))
                .thenAnswer(inv -> new ArrayList<>(stored));
        org.mockito.Mockito.doAnswer(inv -> stored.remove((AlbumItem) inv.getArgument(0)))
                .when(albumItemRepository)
                .delete(any(AlbumItem.class));
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static AlbumOrderRequest ids(String... scoreIds) {
        return AlbumOrderRequest.builder().scoreIds(List.of(scoreIds)).build();
    }

    private ErrorCode errorOf(Runnable action) {
        return catchThrowableOfType(AppException.class, action::run).getErrorCode();
    }

    @Test
    void removeManyRemovesChosenAndRenumbers() {
        List<AlbumItemResponse> left = service.removeScores("pl-1", ids("s0", "s2"));

        assertThat(left).extracting(AlbumItemResponse::getScoreId).containsExactly("s1");
        assertThat(left).extracting(AlbumItemResponse::getPosition).containsExactly(1); // thứ tự đánh từ 1
        assertThat(album.getAlbumItems()).extracting(AlbumItem::getId).containsExactly("it1");
    }

    @Test
    void removeManyRejectsUnknownIdWithoutRemovingAnything() {
        assertThat(errorOf(() -> service.removeScores("pl-1", ids("s0", "nope"))))
                .isEqualTo(LibraryErrorCode.ALBUM_SCORE_NOT_IN_ALBUM);
        verify(albumItemRepository, never()).delete(any());
        assertThat(stored).hasSize(3);
    }

    @Test
    void removeManyRejectsEmptyList() {
        assertThat(errorOf(() -> service.removeScores("pl-1", ids())))
                .isEqualTo(LibraryErrorCode.ALBUM_SCORE_NOT_IN_ALBUM);
        assertThat(errorOf(() -> service.removeScores("pl-1", null)))
                .isEqualTo(LibraryErrorCode.ALBUM_SCORE_NOT_IN_ALBUM);
    }

    @Test
    void removeManyOnSomeoneElsesAlbumIsNotFound() {
        album.setMember(Member.builder().id("other").build());

        assertThat(errorOf(() -> service.removeScores("pl-1", ids("s0"))))
                .isEqualTo(LibraryErrorCode.ALBUM_NOT_EXISTED);
        verify(albumItemRepository, never()).delete(any());
    }
}
