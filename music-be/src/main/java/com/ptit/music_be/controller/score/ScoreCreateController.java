package com.ptit.music_be.controller.score;

import org.springframework.web.bind.annotation.*;

import com.ptit.music_be.dto.request.score.BlankScoreRequest;
import com.ptit.music_be.dto.request.score.RecordedScoreRequest;
import com.ptit.music_be.dto.response.common.ApiResponse;
import com.ptit.music_be.dto.response.score.BlankScoreResponse;
import com.ptit.music_be.service.score.ScoreCreateService;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

@RestController
@RequestMapping("/api/scores")
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@Tag(name = "Score create", description = "Create scores without uploading a file")
public class ScoreCreateController {

    ScoreCreateService scoreCreateService;

    @PostMapping("/blank")
    @Operation(
            summary = "Create a blank score from an instrument preset",
            description = "Errors: 2017/2018 title or composer invalid, 3302 invalid options",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<BlankScoreResponse> createBlank(@RequestBody BlankScoreRequest request) {
        return ApiResponse.<BlankScoreResponse>builder()
                .result(scoreCreateService.createBlank(request))
                .build();
    }

    @PostMapping("/recorded")
    @Operation(
            summary = "Create a score from notes played on a MIDI keyboard (MusicXML built by the web)",
            description = "Errors: 2017/2018 title or composer invalid, 2013 invalid MusicXML, 2005 over 2 MB"
                    + " (raw MIDI over 1 MB), 2016 invalid raw MIDI, 3303 over 200 measures",
            security = @SecurityRequirement(name = "bearerAuth"))
    public ApiResponse<BlankScoreResponse> createRecorded(@RequestBody RecordedScoreRequest request) {
        return ApiResponse.<BlankScoreResponse>builder()
                .result(scoreCreateService.createRecorded(request))
                .build();
    }
}
