package com.ptit.music_be.controller.library;

import java.util.List;

import org.springframework.web.bind.annotation.*;

import com.ptit.music_be.dto.request.library.AlbumAddScoreRequest;
import com.ptit.music_be.dto.request.library.AlbumOrderRequest;
import com.ptit.music_be.dto.request.library.AlbumRequest;
import com.ptit.music_be.dto.response.common.ApiResponse;
import com.ptit.music_be.dto.response.library.AlbumItemResponse;
import com.ptit.music_be.dto.response.library.AlbumLikeResponse;
import com.ptit.music_be.dto.response.library.AlbumResponse;
import com.ptit.music_be.service.library.AlbumService;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

@RestController
@RequestMapping("/api/albums")
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@Tag(name = "Albums", description = "Album luyện tập của thành viên hiện tại")
public class AlbumController {

    AlbumService albumService;

    @GetMapping
    @Operation(summary = "List my albums", security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<List<AlbumResponse>> list() {
        return ApiResponse.<List<AlbumResponse>>builder()
                .result(albumService.getMyAlbums())
                .build();
    }

    @GetMapping("/liked")
    @Operation(
            summary = "Public albums I liked, newest like first",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<List<AlbumResponse>> liked() {
        return ApiResponse.<List<AlbumResponse>>builder()
                .result(albumService.getLikedAlbums())
                .build();
    }

    @PutMapping("/{id}/like")
    @Operation(
            summary = "Like a public album (idempotent); private albums answer 2601",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<AlbumLikeResponse> like(@PathVariable String id) {
        return ApiResponse.<AlbumLikeResponse>builder()
                .result(albumService.like(id))
                .build();
    }

    @DeleteMapping("/{id}/like")
    @Operation(summary = "Remove my like (idempotent)", security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<AlbumLikeResponse> unlike(@PathVariable String id) {
        return ApiResponse.<AlbumLikeResponse>builder()
                .result(albumService.unlike(id))
                .build();
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get one of my albums", security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<AlbumResponse> get(@PathVariable String id) {
        return ApiResponse.<AlbumResponse>builder()
                .result(albumService.getAlbum(id))
                .build();
    }

    @PostMapping
    @Operation(summary = "Create an album", security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<AlbumResponse> create(@RequestBody AlbumRequest request) {
        return ApiResponse.<AlbumResponse>builder()
                .result(albumService.create(request))
                .build();
    }

    @PutMapping("/{id}")
    @Operation(summary = "Update name/description of my album", security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<AlbumResponse> update(@PathVariable String id, @RequestBody AlbumRequest request) {
        return ApiResponse.<AlbumResponse>builder()
                .result(albumService.update(id, request))
                .build();
    }

    @DeleteMapping("/{id}")
    @Operation(summary = "Delete my album (scores are kept)", security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<Void> delete(@PathVariable String id) {
        albumService.delete(id);
        return ApiResponse.<Void>builder().build();
    }

    // ---- 3.10: bài trong album

    @GetMapping("/{id}/scores")
    @Operation(summary = "List scores in my album (in order)", security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<List<AlbumItemResponse>> items(@PathVariable String id) {
        return ApiResponse.<List<AlbumItemResponse>>builder()
                .result(albumService.getItems(id))
                .build();
    }

    @PostMapping("/{id}/scores")
    @Operation(summary = "Add a score to the end of my album", security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<List<AlbumItemResponse>> addScore(
            @PathVariable String id, @RequestBody AlbumAddScoreRequest request) {
        return ApiResponse.<List<AlbumItemResponse>>builder()
                .result(albumService.addScore(id, request == null ? null : request.getScoreId()))
                .build();
    }

    @PutMapping("/{id}/scores/order")
    @Operation(summary = "Reorder scores in my album", security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<List<AlbumItemResponse>> reorder(
            @PathVariable String id, @RequestBody AlbumOrderRequest request) {
        return ApiResponse.<List<AlbumItemResponse>>builder()
                .result(albumService.reorder(id, request))
                .build();
    }

    @PostMapping("/{id}/scores/remove")
    @Operation(
            summary = "Remove several scores from my album at once (all or nothing; scores are kept)",
            description = "Body {scoreIds}. Errors: 2601 album not found, 2605 empty list or a score not in it",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<List<AlbumItemResponse>> removeScores(
            @PathVariable String id, @RequestBody AlbumOrderRequest request) {
        return ApiResponse.<List<AlbumItemResponse>>builder()
                .result(albumService.removeScores(id, request))
                .build();
    }

    @DeleteMapping("/{id}/scores/{scoreId}")
    @Operation(
            summary = "Remove a score from my album (score is kept)",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<List<AlbumItemResponse>> removeScore(@PathVariable String id, @PathVariable String scoreId) {
        return ApiResponse.<List<AlbumItemResponse>>builder()
                .result(albumService.removeScore(id, scoreId))
                .build();
    }
}
