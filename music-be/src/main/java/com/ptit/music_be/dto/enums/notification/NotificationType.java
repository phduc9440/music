package com.ptit.music_be.dto.enums.notification;

/** Loại thông báo trong ứng dụng (lưu dạng chuỗi trong {@code notifications.type}). */
public enum NotificationType {
    /** Có người xin quyền xem/chỉnh sửa bản nhạc của bạn. */
    ACCESS_REQUESTED,
    ACCESS_APPROVED,
    ACCESS_REJECTED,
    /** Được chủ bản nhạc mời/chia sẻ trực tiếp. */
    SHARED_WITH_YOU,
    /** Gửi ADMIN: có bản nhạc xin công khai. */
    PUBLISH_REQUESTED,
    PUBLISH_APPROVED,
    PUBLISH_REJECTED,
    /** Có người nhận xét bản nhạc của bạn. */
    NEW_REVIEW,
    /** Có người tạo bản phối từ bản nhạc công khai của bạn (params: name, title). */
    SCORE_FORKED,
    /** Thông báo chung do ADMIN gửi cho một nhóm người dùng. */
    ANNOUNCEMENT,
    /** ADMIN đã chuyển bản nhạc của bạn vào thùng rác (kèm lý do nếu có). */
    SCORE_TRASHED_BY_ADMIN,
    /** Gửi chủ bản nhạc: quản trị viên xin đưa bản nhạc vào kho bản nhạc mẫu, chờ đồng ý. */
    OFFICIAL_REQUESTED,
    /** Gửi quản trị viên: chủ đã đồng ý, bản sao đã vào kho mẫu. */
    OFFICIAL_ACCEPTED,
    /** Gửi quản trị viên: chủ đã từ chối. */
    OFFICIAL_DECLINED,
    /** Thanh toán gói thành công, gói đã được kích hoạt. */
    PLAN_ACTIVATED,
    /** Nhắc gói sắp hết hạn (còn 7 ngày và còn 1 ngày). */
    PLAN_EXPIRING,
    /** Gói đang dùng bị thu hồi do vi phạm (kèm lý do). */
    PLAN_REVOKED,
    /** Bị cấm dùng gói trả phí đến một ngày (kèm lý do). */
    PLAN_BANNED,
    /** Được gỡ lệnh cấm dùng gói trả phí sớm. */
    PLAN_BAN_LIFTED,
    /**
     * Gửi quản trị viên: một người vừa trả thêm một đơn trong vòng 30 phút sau đơn khác đã trả (thường là trả cả link cũ
     * lẫn link mới), cần xem để hoàn tiền nếu trả nhầm (params: orderCode, email).
     */
    PAYMENT_NEEDS_REVIEW,
    // ---- Team và Show (mục 4.1); params có teamId (và showId với thông báo về bài trong show) để web mở đúng trang
    /** Được mời vào team (lời mời theo email của tài khoản đã có). */
    TEAM_INVITED,
    /** Gửi người mời: có người đã chấp nhận lời mời. */
    TEAM_MEMBER_JOINED,
    /** Vai trò của bạn trong team đã đổi. */
    TEAM_ROLE_CHANGED,
    /** Bạn bị xóa khỏi team. */
    TEAM_REMOVED,
    /** Được giao phối (variant arranger) hoặc duyệt (variant reviewer) một bài trong show. */
    SHOW_ITEM_ASSIGNED,
    /** Gửi người duyệt: người phối đã gửi duyệt. */
    SHOW_ITEM_SUBMITTED,
    /** Gửi người phối: bài đã được duyệt. */
    SHOW_ITEM_APPROVED,
    /** Gửi người phối: bài bị trả lại kèm góp ý. */
    SHOW_ITEM_RETURNED,
    /** Nhắc hạn: còn 2 ngày (variant soon) hoặc hôm nay là hạn (variant today). */
    SHOW_ITEM_DUE,
    /** Quản trị viên đã xóa team bạn đang ở (kèm lý do nếu có). */
    TEAM_DELETED_BY_ADMIN,
    /** Chủ team đã xóa team bạn đang ở (khôi phục được trong 30 ngày). */
    TEAM_DELETED,
    /** Team bạn đang ở đã được khôi phục (bởi chủ team hoặc quản trị viên). */
    TEAM_RESTORED,
    // ---- Góp ý gắn vào ô nhịp (mục 4.2); params: name, title, measures ("12–16"), commentId (góp ý gốc)
    /** Bạn được @nhắc trong một góp ý hoặc trả lời. */
    COMMENT_MENTION,
    /** Có người trả lời góp ý bạn viết hoặc đã tham gia trả lời. */
    COMMENT_REPLY,
    // ---- Đề xuất sửa (mục 4.3); params: name, title, suggestionId (và count / status / accepted / total)
    /** Gửi chủ bản nhạc và người có quyền sửa: có đề xuất sửa mới. */
    SUGGESTION_NEW,
    /** Gửi người đề xuất: đề xuất đã được nhận (một phần hoặc tất cả) hoặc bị từ chối. */
    SUGGESTION_DECIDED,
    // ---- Diễn đàn (mục 5.5); params: name, title (chủ đề), threadId, postId
    /** Có trả lời mới trong chủ đề bạn đặt hoặc đang theo dõi. */
    FORUM_REPLY,
    /** Có người trả lời trực tiếp vào bài của bạn trong một chủ đề. */
    FORUM_POST_REPLY,
    /** Câu trả lời của bạn được người đặt chủ đề chọn là hay nhất. */
    FORUM_ANSWER_ACCEPTED,
    // ---- Tác vụ AI (OMR-02); params: variant (omr / chords), title, taskId, code (mã lỗi khi thất bại)
    /** Gửi người tạo tác vụ: số hóa đã xong, mở trang kết quả để kiểm tra. */
    AI_TASK_COMPLETED,
    /** Gửi người tạo tác vụ: số hóa hoặc gợi ý hợp âm thất bại. */
    AI_TASK_FAILED
}
