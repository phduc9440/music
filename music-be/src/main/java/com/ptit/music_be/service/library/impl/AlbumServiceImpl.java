package com.ptit.music_be.service.library.impl;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import com.ptit.music_be.dto.request.library.AlbumOrderRequest;
import com.ptit.music_be.dto.request.library.AlbumRequest;
import com.ptit.music_be.dto.response.library.AlbumItemResponse;
import com.ptit.music_be.dto.response.library.AlbumResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.Album;
import com.ptit.music_be.entity.AlbumItem;
import com.ptit.music_be.entity.Score;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.exception.code.LibraryErrorCode;
import com.ptit.music_be.exception.code.ScoreErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.library.AlbumItemRepository;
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

    AlbumRepository albumRepository;
    AlbumItemRepository albumItemRepository;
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
        int next = albumItemRepository
                        .findByAlbumOrderByPositionAsc(album)
                        .size()
                + 1;
        albumItemRepository.save(AlbumItem.builder()
                .album(album)
                .score(score)
                .position(next)
                .build());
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
        return toItemResponses(album);
    }

    private static void renumber(List<AlbumItem> items) {
        for (int i = 0; i < items.size(); i++) {
            items.get(i).setPosition(i + 1);
        }
    }

    private List<AlbumItemResponse> toItemResponses(Album album) {
        return albumItemRepository.findByAlbumOrderByPositionAsc(album).stream()
                .map(i -> AlbumItemResponse.builder()
                        .scoreId(i.getScore().getId())
                        .title(i.getScore().getTitle())
                        .composer(i.getScore().getComposer())
                        .difficulty(i.getScore().getDifficulty())
                        .measureCount(i.getScore().getMeasureCount())
                        .position(i.getPosition() == null ? 0 : i.getPosition())
                        .build())
                .toList();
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

    private AlbumResponse toResponse(Album p) {
        return AlbumResponse.builder()
                .id(p.getId())
                .name(p.getName())
                .description(p.getDescription())
                .scoreCount(p.getAlbumItems().size())
                .build();
    }
}
