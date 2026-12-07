package com.ptit.music_be.service.member.impl;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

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
import com.ptit.music_be.repository.reward.PointsLedgerRepository;
import com.ptit.music_be.repository.score.ScoreRepository;
import com.ptit.music_be.service.library.AlbumService;
import com.ptit.music_be.service.member.MemberDirectoryService;
import com.ptit.music_be.service.score.ScoreRanking;
import com.ptit.music_be.service.score.ScoreService;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

@Service
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
public class MemberDirectoryServiceImpl implements MemberDirectoryService {

    static int MAX_PAGE_SIZE = 48;
    static int MAX_TOP = 20;

    MemberRepository memberRepository;
    ScoreRepository scoreRepository;
    AlbumRepository albumRepository;
    PointsLedgerRepository pointsLedgerRepository;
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
        String word = keyword.trim().toLowerCase();
        Page<Member> result = memberRepository.searchByName(
                "%" + word + "%", word + "%", PageRequest.of(Math.max(page, 0), pageSize));
        Map<String, Long> xp = sums(pointsLedgerRepository.sumXpByMembers(ids(result.getContent())));
        return PageResponse.<PublicMemberResponse>builder()
                .content(result.getContent().stream()
                        .map(m -> toResponse(m, xp.getOrDefault(m.getId(), 0L)))
                        .toList())
                .pageNumber(result.getNumber())
                .pageSize(result.getSize())
                .totalElements(result.getTotalElements())
                .totalPages(result.getTotalPages())
                .build();
    }

    @Override
    @Transactional(readOnly = true)
    public List<PublicMemberResponse> topContributors(java.time.LocalDateTime since, int limit) {
        List<Member> top =
                memberRepository.topContributorsSince(since, PageRequest.of(0, Math.min(Math.max(limit, 1), MAX_TOP)));
        Map<String, Long> xp = sums(pointsLedgerRepository.sumXpByMembersSince(ids(top), since));
        return top.stream()
                .map(m -> {
                    PublicMemberResponse r = toResponse(m, xp.getOrDefault(m.getId(), 0L));
                    // Điểm hiển thị là XP kiếm được trong khoảng (toResponse mặc định tính tổng XP + 10 điểm mỗi bản
                    // công khai)
                    r.setContributionPoints(xp.getOrDefault(m.getId(), 0L));
                    return r;
                })
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public PublicProfileResponse getProfile(String memberId) {
        Member member = findActive(memberId);
        return PublicProfileResponse.builder()
                .member(toResponse(
                        member,
                        sums(pointsLedgerRepository.sumXpByMembers(List.of(member.getId())))
                                .getOrDefault(member.getId(), 0L)))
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

    private static List<String> ids(List<Member> members) {
        return members.isEmpty()
                ? List.of("")
                : members.stream().map(Member::getId).toList();
    }

    private static Map<String, Long> sums(List<Object[]> rows) {
        Map<String, Long> map = new HashMap<>();
        for (Object[] row : rows) {
            map.put((String) row[0], row[1] == null ? 0L : ((Number) row[1]).longValue());
        }
        return map;
    }

    private PublicMemberResponse toResponse(Member m, long xp) {
        long albums = albumRepository
                .findByMemberIdAndVisibilityOrderByUpdatedAtDesc(m.getId(), AlbumVisibility.PUBLIC)
                .size();
        long publicScores = scoreRepository.countPublicByMember(m.getId());
        return PublicMemberResponse.builder()
                .id(m.getId())
                .fullName(m.getFullName())
                .avatarUrl(m.getAvatarUrl())
                .publicScoreCount(publicScores)
                .contributionPoints(ScoreRanking.contribution(xp, publicScores))
                .publicAlbumCount(albums)
                .joinedAt(m.getCreatedAt())
                .build();
    }
}
