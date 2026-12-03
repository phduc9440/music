package com.ptit.music_be.dto.request.score;

import lombok.*;
import lombok.experimental.FieldDefaults;

/**
 * Tạo bản nhạc từ phần đã ghi bằng đàn MIDI trên trang /scores/record: web dựng sẵn MusicXML từ các nốt đã đánh, server
 * chỉ kiểm tra rồi lưu thành version 1 (như bản trống).
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class RecordedScoreRequest {
    /** Tiêu đề, 1 đến 80 ký tự sau khi bỏ khoảng trắng hai đầu (ScoreTitles.MAX_LENGTH). */
    String title;
    /** Tác giả, tối đa 255 ký tự; tùy chọn. */
    String composer;
    /** Nội dung MusicXML {@code score-partwise}, tối đa 2 MB và 200 ô nhịp. */
    String musicXml;
    /**
     * File .mid (base64) của phần đã đánh, chưa làm tròn trường độ; tùy chọn, tối đa 1 MB. Lưu thành ORIGINAL_MIDI để mở lại
     * trang ghi và làm tròn theo lưới khác.
     */
    String rawMidi;
}
