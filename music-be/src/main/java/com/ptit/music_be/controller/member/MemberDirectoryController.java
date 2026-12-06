package com.ptit.music_be.controller.member;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.ptit.music_be.dto.response.common.ApiResponse;
import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.dto.response.member.PublicMemberResponse;
import com.ptit.music_be.dto.response.member.PublicProfileResponse;
import com.ptit.music_be.dto.response.score.ScoreSummaryResponse;
import com.ptit.music_be.service.member.MemberDirectoryService;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

/** "Mọi người" ở ô tìm kiếm và trang hồ sơ công khai /u/{id}; chỉ trả thông tin công khai, không có email. */
@RestController
@RequestMapping("/api/members")
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@Tag(name = "Members", description = "Tìm người dùng và xem hồ sơ công khai")
public class MemberDirectoryController {

    MemberDirectoryService memberDirectoryService;

    @GetMapping("/search")
    @Operation(
            summary = "Search active members by display name (never by email)",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<PageResponse<PublicMemberResponse>> search(
            @RequestParam(required = false) String keyword,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "12") int size) {
        return ApiResponse.<PageResponse<PublicMemberResponse>>builder()
                .result(memberDirectoryService.search(keyword, page, size))
                .build();
    }

    @GetMapping("/{id}/public")
    @Operation(
            summary = "Public profile: name, avatar, counts and public albums",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<PublicProfileResponse> profile(@PathVariable String id) {
        return ApiResponse.<PublicProfileResponse>builder()
                .result(memberDirectoryService.getProfile(id))
                .build();
    }

    @GetMapping("/{id}/scores")
    @Operation(
            summary = "Public scores of a member, newest first",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<PageResponse<ScoreSummaryResponse>> scores(
            @PathVariable String id,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "12") int size) {
        return ApiResponse.<PageResponse<ScoreSummaryResponse>>builder()
                .result(memberDirectoryService.getPublicScores(id, page, size))
                .build();
    }
}
