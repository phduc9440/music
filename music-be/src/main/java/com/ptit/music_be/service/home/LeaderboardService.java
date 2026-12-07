package com.ptit.music_be.service.home;

import java.util.List;

import com.ptit.music_be.dto.response.library.AlbumResponse;
import com.ptit.music_be.dto.response.member.PublicMemberResponse;
import com.ptit.music_be.dto.response.score.ScoreSummaryResponse;

/** "Top" ở trang chủ (khách và người đã đăng nhập dùng chung), mỗi danh sách tính theo tuần / tháng / năm. */
public interface LeaderboardService {

    /** Bản nhạc công khai được xem nhiều nhất trong khoảng (viewCount của thẻ là lượt xem trong khoảng); giới hạn 1..20. */
    List<ScoreSummaryResponse> topScores(LeaderboardPeriod period, int limit);

    /** Người đóng góp nhiều XP nhất trong khoảng, không gồm tài khoản quản trị (contributionPoints là XP trong khoảng). */
    List<PublicMemberResponse> topUsers(LeaderboardPeriod period, int limit);

    /** Album công khai được thích nhiều nhất trong khoảng. */
    List<AlbumResponse> topAlbums(LeaderboardPeriod period, int limit);
}
