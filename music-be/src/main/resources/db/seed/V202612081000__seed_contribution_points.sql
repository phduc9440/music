-- Điểm đóng góp mẫu cho xếp hạng tìm kiếm (người đóng góp nhiều thì bản nhạc và hồ sơ được đẩy lên).
-- Mỗi bản nhạc đã công khai tương ứng một lần thưởng SCORE_PUBLISHED (đúng như khi quản trị viên duyệt công khai).
INSERT INTO points_ledger (id, member_id, reason, ref_id, xp, notes, created_at)
SELECT UUID(), s.member_id, 'SCORE_PUBLISHED', s.id, 30, 20, NOW(6) - INTERVAL 7 DAY
FROM scores s
WHERE s.visibility = 'PUBLIC'
  AND s.original_score_id IS NULL
  AND s.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM points_ledger l WHERE l.reason = 'SCORE_PUBLISHED' AND l.ref_id = s.id);

-- Vài người tích cực hơn: đề xuất sửa được nhận và câu trả lời diễn đàn được chọn (ref_id giả dạng seed-<số>-<8 ký tự đầu id>, tối đa 36 ký tự như cột ref_id).
INSERT INTO points_ledger (id, member_id, reason, ref_id, xp, notes, created_at)
SELECT UUID(), m.id, t.reason, CONCAT('seed-', t.n, '-', LEFT(m.id, 8)), t.xp, 10, NOW(6) - INTERVAL t.n DAY
FROM (
    SELECT 'lan.nguyen@music.com' AS email, 'SUGGESTION_ACCEPTED' AS reason, 15 AS xp, 1 AS n
    UNION ALL SELECT 'lan.nguyen@music.com', 'SUGGESTION_ACCEPTED', 15, 2
    UNION ALL SELECT 'lan.nguyen@music.com', 'SUGGESTION_ACCEPTED', 15, 3
    UNION ALL SELECT 'lan.nguyen@music.com', 'FORUM_ANSWER_ACCEPTED', 15, 4
    UNION ALL SELECT 'lan.nguyen@music.com', 'SCORE_OFFICIAL', 100, 5
    UNION ALL SELECT 'huong.le@music.com', 'SUGGESTION_ACCEPTED', 15, 1
    UNION ALL SELECT 'huong.le@music.com', 'FORUM_ANSWER_ACCEPTED', 15, 2
    UNION ALL SELECT 'minh.tran@music.com', 'SUGGESTION_ACCEPTED', 15, 1
) t
JOIN members m ON m.email = t.email
WHERE NOT EXISTS (
    SELECT 1 FROM points_ledger l
    WHERE l.reason = t.reason AND l.ref_id = CONCAT('seed-', t.n, '-', LEFT(m.id, 8))
);
