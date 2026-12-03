package com.ptit.music_be.dto.response;

/** {@code wrongOctave}: trong số {@code wrongPitch}, các nốt đúng tên nhưng sai quãng tám (tính từ sự kiện, không lưu cột). */
public record StudioSessionCounts(
        int total, int perfect, int early, int late, int wrongPitch, int wrongOctave, int missed) {}
