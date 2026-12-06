package com.ptit.music_be.controller.library;

import java.util.List;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.ptit.music_be.dto.response.common.ApiResponse;
import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.dto.response.library.AlbumItemResponse;
import com.ptit.music_be.dto.response.library.AlbumResponse;
import com.ptit.music_be.service.library.AlbumService;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

/** Khám phá > Album: album công khai, không cần đăng nhập (nằm dưới /api/public/** trong SecurityConfig). */
@RestController
@RequestMapping("/api/public/albums")
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@Tag(name = "Public albums", description = "Khám phá album công khai, không cần đăng nhập")
public class PublicAlbumController {

    AlbumService albumService;

    @GetMapping
    @Operation(
            summary = "Public albums that contain at least one public score",
            description = "keyword matches the album name or the owner's name; sort = NEWEST (default) or NAME. "
                    + "scoreCount and coverUrls only count public scores; the owner's email is never returned.")
    public ApiResponse<PageResponse<AlbumResponse>> list(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "12") int size,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String sort) {
        return ApiResponse.<PageResponse<AlbumResponse>>builder()
                .result(albumService.getPublicAlbums(page, size, keyword, sort))
                .build();
    }

    @GetMapping("/{id}")
    @Operation(summary = "One public album (private albums answer 2601 so their ids are not leaked)")
    public ApiResponse<AlbumResponse> get(@PathVariable String id) {
        return ApiResponse.<AlbumResponse>builder()
                .result(albumService.getPublicAlbum(id))
                .build();
    }

    @GetMapping("/{id}/scores")
    @Operation(summary = "Public scores of a public album, in the owner's order (private scores are hidden)")
    public ApiResponse<List<AlbumItemResponse>> items(@PathVariable String id) {
        return ApiResponse.<List<AlbumItemResponse>>builder()
                .result(albumService.getPublicItems(id))
                .build();
    }
}
