package com.ptit.music_be.service.member;

import java.util.List;

import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.dto.response.member.PublicMemberResponse;
import com.ptit.music_be.dto.response.member.PublicProfileResponse;
import com.ptit.music_be.dto.response.score.ScoreSummaryResponse;

/** Tìm người dùng ("Mọi người" ở ô tìm kiếm) và trang hồ sơ công khai của họ. */
public interface MemberDirectoryService {

    /** Tìm theo tên hiển thị, chỉ tài khoản đang hoạt động; keyword dưới 1 ký tự trả trang rỗng. */
    PageResponse<PublicMemberResponse> search(String keyword, int page, int size);

    /**
     * Người đóng góp nhiều nhất từ {@code since} (giới hạn 1..20), không gồm tài khoản quản trị; xếp theo điểm giảm dần.
     * {@code contributionPoints} của mỗi người là XP kiếm được trong khoảng, không phải tổng.
     */
    List<PublicMemberResponse> topContributors(java.time.LocalDateTime since, int limit);

    /** Hồ sơ công khai; tài khoản không tồn tại hoặc đã khóa trả USER_NOT_EXISTED. */
    PublicProfileResponse getProfile(String memberId);

    /** Bản nhạc công khai của người đó, mới nhất trước. */
    PageResponse<ScoreSummaryResponse> getPublicScores(String memberId, int page, int size);
}
