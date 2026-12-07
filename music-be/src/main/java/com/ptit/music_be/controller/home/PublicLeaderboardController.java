package com.ptit.music_be.controller.home;

import java.time.Duration;
import java.util.List;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.ptit.music_be.dto.response.common.ApiResponse;
import com.ptit.music_be.dto.response.library.AlbumResponse;
import com.ptit.music_be.dto.response.member.PublicMemberResponse;
import com.ptit.music_be.dto.response.score.ScoreSummaryResponse;
import com.ptit.music_be.service.home.LeaderboardPeriod;
import com.ptit.music_be.service.home.LeaderboardService;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

/**
 * "Top" ở trang chủ: bản nhạc, người đóng góp, album; mỗi danh sách chọn tuần / tháng / năm. Không cần đăng nhập
 * (GET /api/public/** được SecurityConfig cho phép), kết quả nhớ 5 phút.
 */
@RestController
@RequestMapping("/api/public/leaderboard")
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@Tag(name = "Public leaderboard", description = "Top bản nhạc, người đóng góp và album theo tuần / tháng / năm")
public class PublicLeaderboardController {

    private static final CacheControl CACHE =
            CacheControl.maxAge(Duration.ofMinutes(5)).cachePublic();

    LeaderboardService leaderboardService;

    @GetMapping("/scores")
    @Operation(
            summary = "Most viewed public scores in the period (views, rating and author contribution combined)",
            description =
                    "period = WEEK | MONTH (default) | YEAR; limit 1..20 (default 6). viewCount is the views in the period.")
    public ResponseEntity<ApiResponse<List<ScoreSummaryResponse>>> scores(
            @RequestParam(required = false) String period, @RequestParam(defaultValue = "6") int limit) {
        return ResponseEntity.ok()
                .cacheControl(CACHE)
                .body(ApiResponse.<List<ScoreSummaryResponse>>builder()
                        .result(leaderboardService.topScores(LeaderboardPeriod.parse(period), limit))
                        .build());
    }

    @GetMapping("/users")
    @Operation(
            summary = "Top contributors by XP earned in the period (admin accounts excluded, no email)",
            description = "period = WEEK | MONTH (default) | YEAR; limit 1..20 (default 6).")
    public ResponseEntity<ApiResponse<List<PublicMemberResponse>>> users(
            @RequestParam(required = false) String period, @RequestParam(defaultValue = "6") int limit) {
        return ResponseEntity.ok()
                .cacheControl(CACHE)
                .body(ApiResponse.<List<PublicMemberResponse>>builder()
                        .result(leaderboardService.topUsers(LeaderboardPeriod.parse(period), limit))
                        .build());
    }

    @GetMapping("/albums")
    @Operation(
            summary = "Most liked public albums in the period",
            description = "period = WEEK | MONTH (default) | YEAR; limit 1..20 (default 6).")
    public ResponseEntity<ApiResponse<List<AlbumResponse>>> albums(
            @RequestParam(required = false) String period, @RequestParam(defaultValue = "6") int limit) {
        return ResponseEntity.ok()
                .cacheControl(CACHE)
                .body(ApiResponse.<List<AlbumResponse>>builder()
                        .result(leaderboardService.topAlbums(LeaderboardPeriod.parse(period), limit))
                        .build());
    }
}
