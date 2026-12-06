package com.ptit.music_be.service.member.impl;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import com.ptit.music_be.dto.enums.auth.MemberStatus;
import com.ptit.music_be.dto.enums.library.AlbumVisibility;
import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.dto.response.member.PublicMemberResponse;
import com.ptit.music_be.dto.response.member.PublicProfileResponse;
import com.ptit.music_be.dto.response.score.ScoreSummaryResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.library.AlbumRepository;
import com.ptit.music_be.repository.score.ScoreRepository;
import com.ptit.music_be.service.library.AlbumService;
import com.ptit.music_be.service.member.MemberDirectoryService;
import com.ptit.music_be.service.score.ScoreService;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

@Service
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
public class MemberDirectoryServiceImpl implements MemberDirectoryService {

    static int MAX_PAGE_SIZE = 48;

    MemberRepository memberRepository;
    ScoreRepository scoreRepository;
    AlbumRepository albumRepository;
    ScoreService scoreService;
    AlbumService albumService;

    @Override
    @Transactional(readOnly = true)
    public PageResponse<PublicMemberResponse> search(String keyword, int page, int size) {
        int pageSize = Math.min(Math.max(size, 1), MAX_PAGE_SIZE);
        if (!StringUtils.hasText(keyword)) {
            return PageResponse.<PublicMemberResponse>builder()
                    .content(java.util.List.of())
                    .pageNumber(0)
                    .pageSize(pageSize)
                    .build();
        }
        String kw = "%" + keyword.trim().toLowerCase() + "%";
        Page<Member> result = memberRepository.searchByName(kw, PageRequest.of(Math.max(page, 0), pageSize));
        return PageResponse.<PublicMemberResponse>builder()
                .content(result.getContent().stream().map(this::toResponse).toList())
                .pageNumber(result.getNumber())
                .pageSize(result.getSize())
                .totalElements(result.getTotalElements())
                .totalPages(result.getTotalPages())
                .build();
    }

    @Override
    @Transactional(readOnly = true)
    public PublicProfileResponse getProfile(String memberId) {
        Member member = findActive(memberId);
        return PublicProfileResponse.builder()
                .member(toResponse(member))
                .albums(albumService.getPublicAlbumsOfMember(member.getId()))
                .build();
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ScoreSummaryResponse> getPublicScores(String memberId, int page, int size) {
        Member member = findActive(memberId);
        return scoreService.getPublicScoresOfMember(member.getId(), page, size);
    }

    private Member findActive(String memberId) {
        return memberRepository
                .findById(memberId == null ? "" : memberId)
                .filter(m -> m.getStatus() == MemberStatus.ACTIVE)
                .orElseThrow(() -> new AppException(AccountErrorCode.USER_NOT_EXISTED));
    }

    private PublicMemberResponse toResponse(Member m) {
        long albums = albumRepository
                .findByMemberIdAndVisibilityOrderByUpdatedAtDesc(m.getId(), AlbumVisibility.PUBLIC)
                .size();
        return PublicMemberResponse.builder()
                .id(m.getId())
                .fullName(m.getFullName())
                .avatarUrl(m.getAvatarUrl())
                .publicScoreCount(scoreRepository.countPublicByMember(m.getId()))
                .publicAlbumCount(albums)
                .joinedAt(m.getCreatedAt())
                .build();
    }
}
