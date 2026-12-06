package com.ptit.music_be.service.member;

import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.dto.response.member.PublicMemberResponse;
import com.ptit.music_be.dto.response.member.PublicProfileResponse;
import com.ptit.music_be.dto.response.score.ScoreSummaryResponse;

/** Tìm người dùng ("Mọi người" ở ô tìm kiếm) và trang hồ sơ công khai của họ. */
public interface MemberDirectoryService {

    /** Tìm theo tên hiển thị, chỉ tài khoản đang hoạt động; keyword dưới 1 ký tự trả trang rỗng. */
    PageResponse<PublicMemberResponse> search(String keyword, int page, int size);

    /** Hồ sơ công khai; tài khoản không tồn tại hoặc đã khóa trả USER_NOT_EXISTED. */
    PublicProfileResponse getProfile(String memberId);

    /** Bản nhạc công khai của người đó, mới nhất trước. */
    PageResponse<ScoreSummaryResponse> getPublicScores(String memberId, int page, int size);
}
