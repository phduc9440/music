package com.ptit.music_be.service.library.impl;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import com.ptit.music_be.dto.enums.library.AlbumVisibility;
import com.ptit.music_be.dto.enums.score.Visibility;
import com.ptit.music_be.dto.request.library.AlbumOrderRequest;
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
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.exception.code.LibraryErrorCode;
import com.ptit.music_be.exception.code.ScoreErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.library.AlbumItemRepository;
import com.ptit.music_be.repository.library.AlbumLikeRepository;
import com.ptit.music_be.repository.library.AlbumRepository;
import com.ptit.music_be.repository.score.ScoreRepository;
import com.ptit.music_be.service.library.AlbumService;
import com.ptit.music_be.service.score.ScoreFileService;
import com.ptit.music_be.utils.SecurityUtils;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

@Service
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
public class AlbumServiceImpl implements AlbumService {

    static int MAX_NAME = 255;
    static int MAX_DESCRIPTION = 2000;
    static int MAX_PAGE_SIZE = 48;
    static int COVER_COUNT = 4;

    AlbumRepository albumRepository;
    AlbumItemRepository albumItemRepository;
    AlbumLikeRepository albumLikeRepository;
    ScoreRepository scoreRepository;
    ScoreFileService scoreFileService;
    MemberRepository memberRepository;

    @Override
    @Transactional(readOnly = true)
    public List<AlbumResponse> getMyAlbums() {
        Member me = currentMember();
        return albumRepository.findByMember(me).stream()
                .sorted((a, b) -> a.getName().compareToIgnoreCase(b.getName()))
                .map(this::toResponse)
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public AlbumResponse getAlbum(String id) {
        return toResponse(findOwned(id));
    }

    @Override
    @Transactional
    public AlbumResponse create(AlbumRequest request) {
        Album album = Album.builder().member(currentMember()).build();
        apply(album, request);
        return toResponse(albumRepository.save(album));
    }

    @Override
    @Transactional
    public AlbumResponse update(String id, AlbumRequest request) {
        Album album = findOwned(id);
        apply(album, request);
        return toResponse(albumRepository.save(album));
    }

    @Override
    @Transactional
    public void delete(String id) {
        albumRepository.delete(findOwned(id));
    }

    // ------------------------------------------------------------------ 3.10: bài trong album

    @Override
    @Transactional(readOnly = true)
    public List<AlbumItemResponse> getItems(String id) {
        return toItemResponses(findOwned(id));
    }

    @Override
    @Transactional
    public List<AlbumItemResponse> addScore(String id, String scoreId) {
        Album album = findOwned(id);
        Score score = scoreRepository
                .findById(scoreId == null ? "" : scoreId)
                .orElseThrow(() -> new AppException(ScoreErrorCode.SCORE_NOT_EXISTED));
        // Bản nhạc không xem được thì trả "không tồn tại" để không lộ id
        if (!scoreFileService.canView(score)) {
            throw new AppException(ScoreErrorCode.SCORE_NOT_EXISTED);
        }
        if (albumItemRepository.existsByAlbumAndScore(album, score)) {
            throw new AppException(LibraryErrorCode.ALBUM_SCORE_DUPLICATED);
        }
        int next = albumItemRepository.findByAlbumOrderByPositionAsc(album).size() + 1;
        albumItemRepository.save(
                AlbumItem.builder().album(album).score(score).position(next).build());
        touch(album);
        return toItemResponses(album);
    }

    @Override
    @Transactional
    public List<AlbumItemResponse> removeScore(String id, String scoreId) {
        Album album = findOwned(id);
        List<AlbumItem> items = albumItemRepository.findByAlbumOrderByPositionAsc(album);
        AlbumItem target = items.stream()
                .filter(i -> i.getScore().getId().equals(scoreId))
                .findFirst()
                .orElseThrow(() -> new AppException(LibraryErrorCode.ALBUM_SCORE_NOT_IN_ALBUM));
        album.getAlbumItems().removeIf(i -> i.getId().equals(target.getId()));
        albumItemRepository.delete(target);
        items.remove(target);
        renumber(items);
        albumItemRepository.saveAll(items);
        touch(album);
        return toItemResponses(album);
    }

    @Override
    @Transactional
    public List<AlbumItemResponse> removeScores(String id, AlbumOrderRequest request) {
        Album album = findOwned(id);
        Set<String> chosen =
                request == null || request.getScoreIds() == null ? Set.of() : new HashSet<>(request.getScoreIds());
        List<AlbumItem> items = albumItemRepository.findByAlbumOrderByPositionAsc(album);
        Set<String> present = items.stream().map(i -> i.getScore().getId()).collect(Collectors.toSet());
        // Kiểm cả lô trước khi xóa: có id lạ thì không bỏ bài nào
        if (chosen.isEmpty() || !present.containsAll(chosen)) {
            throw new AppException(LibraryErrorCode.ALBUM_SCORE_NOT_IN_ALBUM);
        }
        List<AlbumItem> removed = items.stream()
                .filter(i -> chosen.contains(i.getScore().getId()))
                .toList();
        removed.forEach(albumItemRepository::delete);
        album.getAlbumItems().removeAll(removed);
        items.removeAll(removed);
        renumber(items);
        albumItemRepository.saveAll(items);
        touch(album);
        return toItemResponses(album);
    }

    @Override
    @Transactional
    public List<AlbumItemResponse> reorder(String id, AlbumOrderRequest request) {
        Album album = findOwned(id);
        List<AlbumItem> items = albumItemRepository.findByAlbumOrderByPositionAsc(album);
        List<String> order = request == null || request.getScoreIds() == null ? List.of() : request.getScoreIds();
        // Phải đúng bằng tập bài hiện có: cùng số lượng, không trùng, không thừa/thiếu
        if (order.size() != items.size() || new HashSet<>(order).size() != order.size()) {
            throw new AppException(LibraryErrorCode.ALBUM_ORDER_INVALID);
        }
        Map<String, AlbumItem> byScore =
                items.stream().collect(Collectors.toMap(i -> i.getScore().getId(), Function.identity()));
        List<AlbumItem> sorted = new ArrayList<>();
        for (String scoreId : order) {
            AlbumItem item = byScore.get(scoreId);
            if (item == null) {
                throw new AppException(LibraryErrorCode.ALBUM_ORDER_INVALID);
            }
            sorted.add(item);
        }
        renumber(sorted);
        albumItemRepository.saveAll(sorted);
        touch(album);
        return toItemResponses(album);
    }

    private static void renumber(List<AlbumItem> items) {
        for (int i = 0; i < items.size(); i++) {
            items.get(i).setPosition(i + 1);
        }
    }

    private List<AlbumItemResponse> toItemResponses(Album album) {
        return albumItemRepository.findByAlbumOrderByPositionAsc(album).stream()
                .map(this::toItemResponse)
                .toList();
    }

    private AlbumItemResponse toItemResponse(AlbumItem i) {
        return AlbumItemResponse.builder()
                .scoreId(i.getScore().getId())
                .title(i.getScore().getTitle())
                .composer(i.getScore().getComposer())
                .difficulty(i.getScore().getDifficulty())
                .measureCount(i.getScore().getMeasureCount())
                .position(i.getPosition() == null ? 0 : i.getPosition())
                .visibility(i.getScore().getVisibility())
                .coverUrl(coverOf(i.getScore()))
                .build();
    }

    /** Ảnh bìa tải lên; không có thì ảnh trang 1 qua đường dẫn công khai (chỉ bài PUBLIC mới lấy được ảnh này). */
    private static String coverOf(Score score) {
        if (StringUtils.hasText(score.getCoverUrl())) {
            return score.getCoverUrl();
        }
        return isPublic(score) ? "/api/public/scores/" + score.getId() + "/thumbnail" : null;
    }

    private static boolean isPublic(Score score) {
        return Visibility.PUBLIC.name().equals(score.getVisibility()) && score.getDeletedAt() == null;
    }

    /** Thêm/bớt/sắp xếp bài cũng tính là cập nhật album (đưa album lên đầu "Mới cập nhật" ở Khám phá). */
    private void touch(Album album) {
        album.setUpdatedAt(LocalDateTime.now());
        albumRepository.save(album);
    }

    private void apply(Album album, AlbumRequest request) {
        String name = request == null || request.getName() == null
                ? null
                : request.getName().trim();
        if (!StringUtils.hasText(name) || name.length() > MAX_NAME) {
            throw new AppException(LibraryErrorCode.ALBUM_NAME_INVALID);
        }
        String description = request.getDescription() == null
                ? null
                : request.getDescription().trim();
        if (description != null && description.length() > MAX_DESCRIPTION) {
            throw new AppException(LibraryErrorCode.ALBUM_DESCRIPTION_INVALID);
        }
        album.setName(name);
        album.setDescription(StringUtils.hasText(description) ? description : null);
        if (request.getVisibility() != null) {
            album.setVisibility(request.getVisibility());
        } else if (album.getVisibility() == null) {
            album.setVisibility(AlbumVisibility.PRIVATE);
        }
    }

    /** Album của người khác cũng trả "không tồn tại" để không lộ id. */
    private Album findOwned(String id) {
        Member me = currentMember();
        return albumRepository
                .findById(id)
                .filter(p -> p.getMember().getId().equals(me.getId()))
                .orElseThrow(() -> new AppException(LibraryErrorCode.ALBUM_NOT_EXISTED));
    }

    private Member currentMember() {
        return memberRepository
                .findByEmail(SecurityUtils.getCurrentEmail())
                .orElseThrow(() -> new AppException(AccountErrorCode.USER_NOT_EXISTED));
    }

    /** Chủ album xem: đếm mọi bài, bìa ghép từ các bài đầu có ảnh. */
    private AlbumResponse toResponse(Album p) {
        return buildResponse(p, true, false);
    }

    /** Người khác xem album công khai: chỉ đếm và lấy bìa từ bài đã công khai. */
    private AlbumResponse toPublicResponse(Album p, boolean likedByMe) {
        return buildResponse(p, false, likedByMe);
    }

    private AlbumResponse buildResponse(Album p, boolean ownerView, boolean likedByMe) {
        List<AlbumItem> all = sortedItems(p);
        List<AlbumItem> visible =
                all.stream().filter(i -> isPublic(i.getScore())).toList();
        List<AlbumItem> shown = ownerView ? all : visible;
        return AlbumResponse.builder()
                .id(p.getId())
                .name(p.getName())
                .description(p.getDescription())
                .scoreCount(shown.size())
                .publicScoreCount(visible.size())
                .visibility(p.getVisibility() == null ? AlbumVisibility.PRIVATE : p.getVisibility())
                .ownerName(p.getMember() == null ? null : p.getMember().getFullName())
                .ownerId(p.getMember() == null ? null : p.getMember().getId())
                .coverUrls(shown.stream()
                        .map(i -> coverOf(i.getScore()))
                        .filter(StringUtils::hasText)
                        .limit(COVER_COUNT)
                        .toList())
                .likeCount(p.getLikeCount())
                .likedByMe(likedByMe)
                .createdAt(p.getCreatedAt())
                .updatedAt(p.getUpdatedAt())
                .build();
    }

    private static List<AlbumItem> sortedItems(Album album) {
        return album.getAlbumItems().stream()
                .sorted((a, b) -> Integer.compare(
                        a.getPosition() == null ? 0 : a.getPosition(), b.getPosition() == null ? 0 : b.getPosition()))
                .toList();
    }

    private static List<AlbumItem> publicItems(Album album) {
        return sortedItems(album).stream().filter(i -> isPublic(i.getScore())).toList();
    }

    // ------------------------------------------------------------------ Khám phá > Album

    @Override
    @Transactional(readOnly = true)
    public PageResponse<AlbumResponse> getPublicAlbums(int page, int size, String keyword, String sort) {
        Sort order;
        if ("NAME".equalsIgnoreCase(sort)) {
            order = Sort.by(Sort.Order.asc("name").ignoreCase());
        } else if ("MOST_LIKED".equalsIgnoreCase(sort)) {
            order = Sort.by(Sort.Order.desc("likeCount"), Sort.Order.desc("updatedAt"));
        } else {
            order = Sort.by(Sort.Order.desc("updatedAt"), Sort.Order.asc("name"));
        }
        int pageSize = Math.min(Math.max(size, 1), MAX_PAGE_SIZE);
        String kw = StringUtils.hasText(keyword) ? "%" + keyword.trim().toLowerCase() + "%" : null;
        Page<Album> result = albumRepository.searchPublic(
                AlbumVisibility.PUBLIC, kw, PageRequest.of(Math.max(page, 0), pageSize, order));
        Set<String> liked = likedIds(result.getContent());
        return PageResponse.<AlbumResponse>builder()
                .content(result.getContent().stream()
                        .map(a -> toPublicResponse(a, liked.contains(a.getId())))
                        .toList())
                .pageNumber(result.getNumber())
                .pageSize(result.getSize())
                .totalElements(result.getTotalElements())
                .totalPages(result.getTotalPages())
                .build();
    }

    @Override
    @Transactional(readOnly = true)
    public AlbumResponse getPublicAlbum(String id) {
        Album album = findPublic(id);
        return toPublicResponse(album, !likedIds(List.of(album)).isEmpty());
    }

    @Override
    @Transactional(readOnly = true)
    public List<AlbumItemResponse> getPublicItems(String id) {
        return publicItems(findPublic(id)).stream().map(this::toItemResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<AlbumResponse> getTopAlbums(java.time.LocalDateTime since, int limit) {
        List<Album> albums = albumRepository.topLikedSince(
                AlbumVisibility.PUBLIC, since, PageRequest.of(0, Math.min(Math.max(limit, 1), 20)));
        Set<String> liked = likedIds(albums);
        return albums.stream()
                .map(a -> toPublicResponse(a, liked.contains(a.getId())))
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<AlbumResponse> getPublicAlbumsOfMember(String memberId) {
        List<Album> albums = albumRepository
                .findByMemberIdAndVisibilityOrderByUpdatedAtDesc(
                        memberId == null ? "" : memberId, AlbumVisibility.PUBLIC)
                .stream()
                .filter(a -> !publicItems(a).isEmpty())
                .toList();
        Set<String> liked = likedIds(albums);
        return albums.stream()
                .map(a -> toPublicResponse(a, liked.contains(a.getId())))
                .toList();
    }

    // ------------------------------------------------------------------ Thích album

    @Override
    @Transactional
    public AlbumLikeResponse like(String id) {
        Member me = currentMember();
        Album album = findPublic(id);
        if (albumLikeRepository.existsByAlbumIdAndMemberId(album.getId(), me.getId())) {
            return AlbumLikeResponse.builder()
                    .liked(true)
                    .likeCount(album.getLikeCount())
                    .build();
        }
        try {
            albumLikeRepository.saveAndFlush(
                    AlbumLike.builder().album(album).member(me).build());
        } catch (DataIntegrityViolationException alreadyLiked) {
            // Bấm hai lần gần như cùng lúc: dòng kia đã ghi, coi như đã thích
            return AlbumLikeResponse.builder()
                    .liked(true)
                    .likeCount(album.getLikeCount())
                    .build();
        }
        albumRepository.addLikes(album.getId(), 1);
        return AlbumLikeResponse.builder()
                .liked(true)
                .likeCount(album.getLikeCount() + 1L)
                .build();
    }

    @Override
    @Transactional
    public AlbumLikeResponse unlike(String id) {
        Member me = currentMember();
        Album album = albumRepository
                .findById(id == null ? "" : id)
                .orElseThrow(() -> new AppException(LibraryErrorCode.ALBUM_NOT_EXISTED));
        int removed = albumLikeRepository.deleteByAlbumAndMember(album.getId(), me.getId());
        if (removed > 0) {
            albumRepository.addLikes(album.getId(), -1);
        }
        return AlbumLikeResponse.builder()
                .liked(false)
                .likeCount(Math.max(0L, album.getLikeCount() - (long) removed))
                .build();
    }

    @Override
    @Transactional(readOnly = true)
    public List<AlbumResponse> getLikedAlbums() {
        Member me = currentMember();
        return albumLikeRepository.findByMemberNewestFirst(me.getId()).stream()
                .map(AlbumLike::getAlbum)
                .filter(a -> a.getVisibility() == AlbumVisibility.PUBLIC
                        && !publicItems(a).isEmpty())
                .map(a -> toPublicResponse(a, true))
                .toList();
    }

    /** Các album trong danh sách mà người đang xem đã thích; chưa đăng nhập thì rỗng. */
    private Set<String> likedIds(List<Album> albums) {
        if (albums.isEmpty()) {
            return Set.of();
        }
        List<String> ids = albums.stream().map(Album::getId).toList();
        return viewer().map(m -> albumLikeRepository.findLikedAlbumIds(m.getId(), ids))
                .orElse(Set.of());
    }

    /** Người đang xem nếu đã đăng nhập (API /api/public/** vẫn đọc được phiên đăng nhập từ cookie). */
    private Optional<Member> viewer() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null || !auth.isAuthenticated() || auth instanceof AnonymousAuthenticationToken) {
            return Optional.empty();
        }
        return memberRepository.findByEmail(auth.getName());
    }

    /** Album riêng tư, hoặc công khai nhưng không còn bài công khai nào, đều coi như không tồn tại. */
    private Album findPublic(String id) {
        return albumRepository
                .findById(id == null ? "" : id)
                .filter(a -> a.getVisibility() == AlbumVisibility.PUBLIC)
                .filter(a -> !publicItems(a).isEmpty())
                .orElseThrow(() -> new AppException(LibraryErrorCode.ALBUM_NOT_EXISTED));
    }
}
