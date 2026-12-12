package com.ptit.music_be.controller.member;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.ptit.music_be.dto.response.common.ApiResponse;
import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.dto.response.member.PublicProfileResponse;
import com.ptit.music_be.dto.response.score.ScoreSummaryResponse;
import com.ptit.music_be.service.member.MemberDirectoryService;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

/** Hồ sơ công khai cho khách (mở từ "Top người dùng" ở trang chủ). Cùng dữ liệu với /api/members/{id}/public. */
@RestController
@RequestMapping("/api/public/members")
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@Tag(name = "Public members", description = "Hồ sơ công khai của người dùng, không cần đăng nhập")
public class PublicMemberController {

    MemberDirectoryService memberDirectoryService;

    @GetMapping("/{id}")
    @Operation(summary = "Public profile: name, avatar, counts and public albums (no email)")
    public ApiResponse<PublicProfileResponse> profile(@PathVariable String id) {
        return ApiResponse.<PublicProfileResponse>builder()
                .result(memberDirectoryService.getProfile(id))
                .build();
    }

    @GetMapping("/{id}/scores")
    @Operation(summary = "Public scores of a member, newest first")
    public ApiResponse<PageResponse<ScoreSummaryResponse>> scores(
            @PathVariable String id,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "12") int size) {
        return ApiResponse.<PageResponse<ScoreSummaryResponse>>builder()
                .result(memberDirectoryService.getPublicScores(id, page, size))
                .build();
    }
}
