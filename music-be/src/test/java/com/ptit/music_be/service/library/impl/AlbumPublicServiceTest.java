package com.ptit.music_be.service.library.impl;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Optional;
import java.util.Set;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import com.ptit.music_be.dto.enums.library.AlbumVisibility;
import com.ptit.music_be.dto.request.library.AlbumRequest;
import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.dto.response.library.AlbumItemResponse;
import com.ptit.music_be.dto.response.library.AlbumLikeResponse;
import com.ptit.music_be.dto.response.library.AlbumResponse;
import com.ptit.music_be.entity.Album;
import com.ptit.music_be.entity.AlbumItem;
import com.ptit.music_be.entity.AlbumLike;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.Score;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.ErrorCode;
import com.ptit.music_be.exception.code.LibraryErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.library.AlbumItemRepository;
import com.ptit.music_be.repository.library.AlbumLikeRepository;
import com.ptit.music_be.repository.library.AlbumRepository;
import com.ptit.music_be.repository.score.ScoreRepository;

/** Album công khai ở Khám phá: người ngoài chỉ thấy bài đã công khai, album riêng tư coi như không tồn tại. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class AlbumPublicServiceTest {

    @Mock
    AlbumRepository albumRepository;

    @Mock
    AlbumItemRepository albumItemRepository;

    @Mock
    AlbumLikeRepository albumLikeRepository;

    @Mock
    ScoreRepository scoreRepository;

    @Mock
    MemberRepository memberRepository;

    @InjectMocks
    AlbumServiceImpl service;

    Member owner;
    Album album;

    @BeforeEach
    void setUp() {
        owner = Member.builder()
                .id("m1")
                .email("owner@x.com")
                .fullName("Nguyễn Thị Lan")
                .build();
        album = Album.builder()
                .id("al-1")
                .member(owner)
                .name("Chopin và Beethoven")
                .visibility(AlbumVisibility.PUBLIC)
                .build();
        // Thứ tự của chủ album: bài riêng tư nằm giữa hai bài công khai
        addItem("s1", "Für Elise", "PUBLIC", 1);
        addItem("s2", "Bản nháp riêng", "PRIVATE", 2);
        addItem("s3", "Nocturne Op. 9 No. 2", "PUBLIC", 3);
        addItem("s4", "Đang chờ duyệt", "PENDING", 4);
        when(albumRepository.findById("al-1")).thenReturn(Optional.of(album));
        when(albumRepository.save(any(Album.class))).thenAnswer(inv -> inv.getArgument(0));
        SecurityContextHolder.getContext()
                .setAuthentication(new TestingAuthenticationToken("owner@x.com", "x", "ROLE_USER"));
        when(memberRepository.findByEmail("owner@x.com")).thenReturn(Optional.of(owner));
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private void addItem(String id, String title, String visibility, int position) {
        Score score = Score.builder().id(id).title(title).visibility(visibility).build();
        album.getAlbumItems()
                .add(AlbumItem.builder()
                        .id("it-" + id)
                        .album(album)
                        .score(score)
                        .position(position)
                        .build());
    }

    private ErrorCode errorOf(Runnable action) {
        return catchThrowableOfType(AppException.class, action::run).getErrorCode();
    }

    @Test
    void publicItemsHidePrivateAndPendingScoresAndKeepOwnerOrder() {
        List<AlbumItemResponse> items = service.getPublicItems("al-1");

        assertThat(items).extracting(AlbumItemResponse::getScoreId).containsExactly("s1", "s3");
        assertThat(items.get(0).getCoverUrl()).isEqualTo("/api/public/scores/s1/thumbnail");
    }

    @Test
    void publicAlbumCountsOnlyPublicScoresAndNeverExposesEmail() {
        AlbumResponse res = service.getPublicAlbum("al-1");

        assertThat(res.getScoreCount()).isEqualTo(2);
        assertThat(res.getOwnerName()).isEqualTo("Nguyễn Thị Lan");
        assertThat(res.getCoverUrls()).hasSize(2).allMatch(u -> u.startsWith("/api/public/scores/"));
        assertThat(res.toString()).doesNotContain("owner@x.com");
    }

    @Test
    void privateAlbumIsNotFoundForOthers() {
        album.setVisibility(AlbumVisibility.PRIVATE);

        assertThat(errorOf(() -> service.getPublicAlbum("al-1"))).isEqualTo(LibraryErrorCode.ALBUM_NOT_EXISTED);
        assertThat(errorOf(() -> service.getPublicItems("al-1"))).isEqualTo(LibraryErrorCode.ALBUM_NOT_EXISTED);
    }

    @Test
    void publicAlbumWithoutAnyPublicScoreIsNotFound() {
        album.getAlbumItems().removeIf(i -> "PUBLIC".equals(i.getScore().getVisibility()));

        assertThat(errorOf(() -> service.getPublicAlbum("al-1"))).isEqualTo(LibraryErrorCode.ALBUM_NOT_EXISTED);
    }

    @Test
    void ownerSeesAllScoresAndHowManyArePublic() {
        AlbumResponse res = service.getAlbum("al-1");

        assertThat(res.getScoreCount()).isEqualTo(4);
        assertThat(res.getPublicScoreCount()).isEqualTo(2);
        assertThat(res.getVisibility()).isEqualTo(AlbumVisibility.PUBLIC);
    }

    @Test
    void newAlbumIsPrivateByDefaultAndUpdateWithoutVisibilityKeepsIt() {
        AlbumResponse created =
                service.create(AlbumRequest.builder().name("Mới").build());
        assertThat(created.getVisibility()).isEqualTo(AlbumVisibility.PRIVATE);

        service.update("al-1", AlbumRequest.builder().name("Đổi tên").build());
        assertThat(album.getVisibility()).isEqualTo(AlbumVisibility.PUBLIC);

        service.update(
                "al-1",
                AlbumRequest.builder()
                        .name("Đổi tên")
                        .visibility(AlbumVisibility.PRIVATE)
                        .build());
        assertThat(album.getVisibility()).isEqualTo(AlbumVisibility.PRIVATE);
    }

    @Test
    void searchLowercasesKeywordAndCapsPageSize() {
        Page<Album> page = new PageImpl<>(List.of(album));
        when(albumRepository.searchPublic(eq(AlbumVisibility.PUBLIC), any(), any(Pageable.class)))
                .thenReturn(page);

        PageResponse<AlbumResponse> res = service.getPublicAlbums(0, 500, "  CHOPIN ", "NAME");

        ArgumentCaptor<String> keyword = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Pageable> pageable = ArgumentCaptor.forClass(Pageable.class);
        verify(albumRepository).searchPublic(eq(AlbumVisibility.PUBLIC), keyword.capture(), pageable.capture());
        assertThat(keyword.getValue()).isEqualTo("%chopin%");
        assertThat(pageable.getValue().getPageSize()).isEqualTo(48);
        assertThat(res.getContent())
                .singleElement()
                .extracting(AlbumResponse::getScoreCount)
                .isEqualTo(2L);
    }

    @Test
    void likingAPublicAlbumStoresOneLikeAndCountsIt() {
        album.setLikeCount(3);

        AlbumLikeResponse res = service.like("al-1");

        verify(albumLikeRepository).saveAndFlush(any(AlbumLike.class));
        verify(albumRepository).addLikes("al-1", 1);
        assertThat(res.isLiked()).isTrue();
        assertThat(res.getLikeCount()).isEqualTo(4);
    }

    @Test
    void likingTwiceDoesNotCountAgain() {
        album.setLikeCount(4);
        when(albumLikeRepository.existsByAlbumIdAndMemberId("al-1", "m1")).thenReturn(true);

        AlbumLikeResponse res = service.like("al-1");

        verify(albumLikeRepository, never()).saveAndFlush(any(AlbumLike.class));
        verify(albumRepository, never()).addLikes(any(), org.mockito.ArgumentMatchers.anyInt());
        assertThat(res.getLikeCount()).isEqualTo(4);
    }

    @Test
    void privateAlbumCannotBeLiked() {
        album.setVisibility(AlbumVisibility.PRIVATE);

        assertThat(errorOf(() -> service.like("al-1"))).isEqualTo(LibraryErrorCode.ALBUM_NOT_EXISTED);
        verify(albumLikeRepository, never()).saveAndFlush(any(AlbumLike.class));
    }

    @Test
    void unlikeRemovesTheLikeAndNeverGoesBelowZero() {
        album.setLikeCount(1);
        when(albumLikeRepository.deleteByAlbumAndMember("al-1", "m1")).thenReturn(1);

        AlbumLikeResponse res = service.unlike("al-1");

        verify(albumRepository).addLikes("al-1", -1);
        assertThat(res.isLiked()).isFalse();
        assertThat(res.getLikeCount()).isZero();
    }

    @Test
    void publicAlbumTellsWhetherTheViewerLikedIt() {
        when(albumLikeRepository.findLikedAlbumIds(eq("m1"), anyCollection())).thenReturn(Set.of("al-1"));

        assertThat(service.getPublicAlbum("al-1").isLikedByMe()).isTrue();
    }

    @Test
    void likedListSkipsAlbumsThatTurnedPrivate() {
        Album hidden = Album.builder()
                .id("al-2")
                .member(owner)
                .name("Đã chuyển riêng tư")
                .visibility(AlbumVisibility.PRIVATE)
                .build();
        when(albumLikeRepository.findByMemberNewestFirst("m1"))
                .thenReturn(List.of(
                        AlbumLike.builder().album(hidden).member(owner).build(),
                        AlbumLike.builder().album(album).member(owner).build()));

        List<AlbumResponse> liked = service.getLikedAlbums();

        assertThat(liked).singleElement().satisfies(a -> {
            assertThat(a.getId()).isEqualTo("al-1");
            assertThat(a.isLikedByMe()).isTrue();
        });
    }
}
