package com.ptit.music_be.service.home.impl;

import java.util.List;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.ptit.music_be.dto.response.library.AlbumResponse;
import com.ptit.music_be.dto.response.member.PublicMemberResponse;
import com.ptit.music_be.dto.response.score.ScoreSummaryResponse;
import com.ptit.music_be.service.home.LeaderboardPeriod;
import com.ptit.music_be.service.home.LeaderboardService;
import com.ptit.music_be.service.library.AlbumService;
import com.ptit.music_be.service.member.MemberDirectoryService;
import com.ptit.music_be.service.score.ScoreService;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

@Service
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
public class LeaderboardServiceImpl implements LeaderboardService {

    static int MAX_ITEMS = 20;

    ScoreService scoreService;
    MemberDirectoryService memberDirectoryService;
    AlbumService albumService;

    @Override
    @Transactional(readOnly = true)
    public List<ScoreSummaryResponse> topScores(LeaderboardPeriod period, int limit) {
        return scoreService.getTopScoresSince(period.sinceDate(), clamp(limit));
    }

    @Override
    @Transactional(readOnly = true)
    public List<PublicMemberResponse> topUsers(LeaderboardPeriod period, int limit) {
        return memberDirectoryService.topContributors(period.since(), clamp(limit));
    }

    @Override
    @Transactional(readOnly = true)
    public List<AlbumResponse> topAlbums(LeaderboardPeriod period, int limit) {
        return albumService.getTopAlbums(period.since(), clamp(limit));
    }

    private static int clamp(int n) {
        return Math.min(Math.max(n, 1), MAX_ITEMS);
    }
}
