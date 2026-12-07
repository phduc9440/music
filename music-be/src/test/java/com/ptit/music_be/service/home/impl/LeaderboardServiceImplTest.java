package com.ptit.music_be.service.home.impl;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import com.ptit.music_be.dto.response.library.AlbumResponse;
import com.ptit.music_be.dto.response.member.PublicMemberResponse;
import com.ptit.music_be.dto.response.score.ScoreSummaryResponse;
import com.ptit.music_be.service.home.LeaderboardPeriod;
import com.ptit.music_be.service.library.AlbumService;
import com.ptit.music_be.service.member.MemberDirectoryService;
import com.ptit.music_be.service.score.ScoreService;

/** "Top" ở trang chủ theo tuần / tháng / năm: mỗi danh sách lấy đúng mốc đầu khoảng và giới hạn số lượng. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class LeaderboardServiceImplTest {

    @Mock
    ScoreService scoreService;

    @Mock
    MemberDirectoryService memberDirectoryService;

    @Mock
    AlbumService albumService;

    @InjectMocks
    LeaderboardServiceImpl service;

    @Test
    void topScoresUseTheFirstDayOfThePeriod() {
        ScoreSummaryResponse score = ScoreSummaryResponse.builder().id("s1").build();
        when(scoreService.getTopScoresSince(any(LocalDate.class), eq(6))).thenReturn(List.of(score));

        List<ScoreSummaryResponse> top = service.topScores(LeaderboardPeriod.WEEK, 6);

        assertThat(top).extracting(ScoreSummaryResponse::getId).containsExactly("s1");
        ArgumentCaptor<LocalDate> since = ArgumentCaptor.forClass(LocalDate.class);
        verify(scoreService).getTopScoresSince(since.capture(), eq(6));
        assertThat(since.getValue()).isEqualTo(LocalDate.now().minusDays(6));
    }

    @Test
    void topUsersAndAlbumsUseTheSamePeriodStart() {
        when(memberDirectoryService.topContributors(any(LocalDateTime.class), eq(6)))
                .thenReturn(List.of(PublicMemberResponse.builder().id("m1").build()));
        when(albumService.getTopAlbums(any(LocalDateTime.class), eq(6)))
                .thenReturn(List.of(AlbumResponse.builder().id("a1").build()));

        assertThat(service.topUsers(LeaderboardPeriod.YEAR, 6))
                .extracting(PublicMemberResponse::getId)
                .containsExactly("m1");
        assertThat(service.topAlbums(LeaderboardPeriod.MONTH, 6))
                .extracting(AlbumResponse::getId)
                .containsExactly("a1");

        ArgumentCaptor<LocalDateTime> year = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(memberDirectoryService).topContributors(year.capture(), eq(6));
        assertThat(year.getValue()).isBefore(LocalDateTime.now().minusDays(364));
    }

    @Test
    void sizesAreClampedToOneThroughTwenty() {
        service.topScores(LeaderboardPeriod.MONTH, 500);
        service.topUsers(LeaderboardPeriod.MONTH, -3);

        verify(scoreService).getTopScoresSince(any(LocalDate.class), eq(20));
        verify(memberDirectoryService).topContributors(any(LocalDateTime.class), eq(1));
    }

    @Test
    void unknownPeriodFallsBackToMonth() {
        assertThat(LeaderboardPeriod.parse("week")).isEqualTo(LeaderboardPeriod.WEEK);
        assertThat(LeaderboardPeriod.parse("YEAR")).isEqualTo(LeaderboardPeriod.YEAR);
        assertThat(LeaderboardPeriod.parse("decade")).isEqualTo(LeaderboardPeriod.MONTH);
        assertThat(LeaderboardPeriod.parse(null)).isEqualTo(LeaderboardPeriod.MONTH);
    }
}
