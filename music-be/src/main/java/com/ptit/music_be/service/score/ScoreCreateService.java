package com.ptit.music_be.service.score;

import com.ptit.music_be.dto.request.score.BlankScoreRequest;
import com.ptit.music_be.dto.request.score.RecordedScoreRequest;
import com.ptit.music_be.dto.response.score.BlankScoreResponse;

/** Tạo bản nhạc mới không đi qua tải file. */
public interface ScoreCreateService {

    /**
     * Tạo bản nhạc trống của người đang đăng nhập: sourceType = MANUAL, processingStatus = COMPLETED, riêng tư, đã có
     * MusicXML version 1 để mở thẳng trình chỉnh sửa.
     *
     * @throws com.ptit.music_be.exception.AppException SCORE_TITLE_INVALID (2017), SCORE_COMPOSER_INVALID (2018),
     *     BLANK_SCORE_OPTION_INVALID (3302)
     */
    BlankScoreResponse createBlank(BlankScoreRequest request);

    /**
     * Tạo bản nhạc từ phần ghi bằng đàn MIDI (web dựng sẵn MusicXML): lưu giống bản trống (MANUAL, riêng tư, version 1).
     *
     * @throws com.ptit.music_be.exception.AppException SCORE_TITLE_INVALID (2017), SCORE_COMPOSER_INVALID (2018),
     *     MUSICXML_INVALID (2013), FILE_TOO_LARGE (2005) khi quá 2 MB, RECORDED_SCORE_TOO_LONG (3303) khi quá 200 ô
     */
    BlankScoreResponse createRecorded(RecordedScoreRequest request);
}
