package com.ptit.music_be.service.member.impl;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;

import com.ptit.music_be.dto.enums.auth.MemberStatus;
import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.dto.response.member.PublicMemberResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.library.AlbumRepository;
import com.ptit.music_be.repository.reward.PointsLedgerRepository;
import com.ptit.music_be.repository.score.ScoreRepository;
import com.ptit.music_be.service.library.AlbumService;
import com.ptit.music_be.service.score.ScoreService;

/** "Mọi người" ở ô tìm kiếm: tìm theo tên, không lộ email, tài khoản bị khóa không có hồ sơ công khai. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class MemberDirectoryServiceImplTest {

    @Mock
    MemberRepository memberRepository;

    @Mock
    ScoreRepository scoreRepository;

    @Mock
    AlbumRepository albumRepository;

    @Mock
    PointsLedgerRepository pointsLedgerRepository;

    @Mock
    ScoreService scoreService;

    @Mock
    AlbumService albumService;

    @InjectMocks
    MemberDirectoryServiceImpl service;

    private static Member member(String id, MemberStatus status) {
        return Member.builder()
                .id(id)
                .email(id + "@secret.com")
                .fullName("Nguyễn Thị Lan")
                .status(status)
                .build();
    }

    @Test
    void searchMatchesNameCaseInsensitivelyAndNeverReturnsEmail() {
        when(memberRepository.searchByName(eq("%lan%"), eq("lan%"), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(member("m1", MemberStatus.ACTIVE))));
        when(scoreRepository.countPublicByMember("m1")).thenReturn(3L);

        PageResponse<PublicMemberResponse> res = service.search("  LAN ", 0, 12);

        assertThat(res.getContent()).singleElement().satisfies(m -> {
            assertThat(m.getFullName()).isEqualTo("Nguyễn Thị Lan");
            assertThat(m.getPublicScoreCount()).isEqualTo(3);
            assertThat(m.toString()).doesNotContain("@secret.com");
        });
    }

    @Test
    void blankKeywordReturnsNothingWithoutQuerying() {
        assertThat(service.search("   ", 0, 12).getContent()).isEmpty();
        verify(memberRepository, never()).searchByName(anyString(), anyString(), any(Pageable.class));
    }

    @Test
    void lockedAccountHasNoPublicProfile() {
        when(memberRepository.findById("m2")).thenReturn(Optional.of(member("m2", MemberStatus.INACTIVE)));

        AppException ex = catchThrowableOfType(AppException.class, () -> service.getProfile("m2"));

        assertThat(ex.getErrorCode()).isEqualTo(AccountErrorCode.USER_NOT_EXISTED);
    }

    @Test
    void searchReportsContributionAsXpPlusPointsPerPublicScore() {
        when(memberRepository.searchByName(eq("%lan%"), eq("lan%"), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(member("m1", MemberStatus.ACTIVE))));
        when(scoreRepository.countPublicByMember("m1")).thenReturn(3L);
        when(pointsLedgerRepository.sumXpByMembers(any()))
                .thenReturn(java.util.Collections.singletonList(new Object[] {"m1", 120L}));

        PageResponse<PublicMemberResponse> res = service.search("lan", 0, 12);

        // 120 XP + 3 bản công khai x 10 điểm
        assertThat(res.getContent())
                .singleElement()
                .extracting(PublicMemberResponse::getContributionPoints)
                .isEqualTo(150L);
    }

    @Test
    void topContributorsShowTheXpEarnedInThePeriod() {
        java.time.LocalDateTime since = java.time.LocalDateTime.now().minusDays(7);
        Member first = member("m1", MemberStatus.ACTIVE);
        Member second = member("m2", MemberStatus.ACTIVE);
        when(memberRepository.topContributorsSince(eq(since), any(Pageable.class)))
                .thenReturn(List.of(first, second));
        when(scoreRepository.countPublicByMember("m1")).thenReturn(3L);
        when(scoreRepository.countPublicByMember("m2")).thenReturn(1L);
        when(pointsLedgerRepository.sumXpByMembersSince(any(), eq(since)))
                .thenReturn(List.of(new Object[] {"m1", 45L}, new Object[] {"m2", 15L}));

        List<PublicMemberResponse> top = service.topContributors(since, 6);

        assertThat(top).extracting(PublicMemberResponse::getId).containsExactly("m1", "m2");
        // điểm là XP trong khoảng, không cộng thêm điểm theo số bản công khai
        assertThat(top).extracting(PublicMemberResponse::getContributionPoints).containsExactly(45L, 15L);
        assertThat(top.toString()).doesNotContain("@secret.com");
    }

    @Test
    void topContributorsRequestIsCappedAtTwenty() {
        when(memberRepository.topContributorsSince(any(), any(Pageable.class))).thenReturn(List.of());

        service.topContributors(java.time.LocalDateTime.now(), 999);

        org.mockito.ArgumentCaptor<Pageable> page = org.mockito.ArgumentCaptor.forClass(Pageable.class);
        verify(memberRepository).topContributorsSince(any(), page.capture());
        assertThat(page.getValue().getPageSize()).isEqualTo(20);
    }
}
