-- Dữ liệu mẫu để "Top" ở trang chủ có số liệu khác nhau theo tuần / tháng / năm.

-- 1) Lượt xem theo ngày trong 365 ngày gần nhất cho các bản công khai: gần đây nhiều hơn, mỗi ngày lệch nhau (CRC32 để cố định).
INSERT INTO score_view_daily (score_id, view_date, views)
WITH RECURSIVE days (n) AS (
    SELECT 0 UNION ALL SELECT n + 1 FROM days WHERE n < 364
)
SELECT x.score_id, x.view_date, x.views
FROM (
    SELECT s.id AS score_id,
           CURDATE() - INTERVAL d.n DAY AS view_date,
           FLOOR(COALESCE(s.view_count, 0) / 150.0
                 * (0.2 + (CRC32(CONCAT(s.id, d.n)) % 100) / 50.0)
                 * CASE WHEN d.n < 7 THEN 3.0 WHEN d.n < 30 THEN 1.6 ELSE 1.0 END) AS views
    FROM scores s
    CROSS JOIN days d
    WHERE s.visibility = 'PUBLIC' AND s.original_score_id IS NULL AND s.deleted_at IS NULL
) x
WHERE x.views > 0
  AND NOT EXISTS (SELECT 1 FROM score_view_daily v WHERE v.score_id = x.score_id AND v.view_date = x.view_date);

-- 2) Điểm đóng góp rải theo thời gian (cộng thêm vào sổ điểm, ref_id giả dạng seed-p<số>-<8 ký tự đầu id>, tối đa 36 ký tự).
INSERT INTO points_ledger (id, member_id, reason, ref_id, xp, notes, created_at)
SELECT UUID(), m.id, t.reason, CONCAT('seed-p', t.n, '-', LEFT(m.id, 8)), t.xp, 10, NOW(6) - INTERVAL t.days DAY
FROM (
    SELECT 'minh.tran@music.com' AS email, 'SCORE_OFFICIAL' AS reason, 100 AS xp, 1 AS n, 200 AS days
    UNION ALL SELECT 'minh.tran@music.com', 'SUGGESTION_ACCEPTED', 15, 2, 90
    UNION ALL SELECT 'minh.tran@music.com', 'SUGGESTION_ACCEPTED', 15, 3, 45
    UNION ALL SELECT 'trang.dang@music.com', 'FORUM_ANSWER_ACCEPTED', 15, 1, 150
    UNION ALL SELECT 'trang.dang@music.com', 'SUGGESTION_ACCEPTED', 15, 2, 60
    UNION ALL SELECT 'trang.dang@music.com', 'SUGGESTION_ACCEPTED', 15, 3, 2
    UNION ALL SELECT 'trang.dang@music.com', 'FORUM_ANSWER_ACCEPTED', 15, 4, 3
    UNION ALL SELECT 'an.vo@music.com', 'SUGGESTION_ACCEPTED', 15, 1, 20
    UNION ALL SELECT 'an.vo@music.com', 'SUGGESTION_ACCEPTED', 15, 2, 12
    UNION ALL SELECT 'huong.le@music.com', 'SCORE_OFFICIAL', 100, 1, 15
    UNION ALL SELECT 'lan.nguyen@music.com', 'FORUM_ANSWER_ACCEPTED', 15, 1, 300
) t
JOIN members m ON m.email = t.email
WHERE NOT EXISTS (
    SELECT 1 FROM points_ledger l
    WHERE l.reason = t.reason AND l.ref_id = CONCAT('seed-p', t.n, '-', LEFT(m.id, 8))
);
