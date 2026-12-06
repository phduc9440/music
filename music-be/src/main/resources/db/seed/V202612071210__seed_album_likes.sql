-- Lượt thích mẫu cho các album công khai (V202612071110), để Khám phá > Album có số liệu khi demo.
INSERT IGNORE INTO album_likes (id, album_id, member_id, created_at)
SELECT UUID(), a.id, m.id, NOW(6) - INTERVAL t.days DAY
FROM (
    SELECT 'lan.nguyen@music.com' AS owner, 'Chopin và Beethoven' AS album, 'user@music.com' AS fan, 2 AS days
    UNION ALL SELECT 'lan.nguyen@music.com', 'Chopin và Beethoven', 'minh.tran@music.com', 3
    UNION ALL SELECT 'lan.nguyen@music.com', 'Chopin và Beethoven', 'an.vo@music.com', 1
    UNION ALL SELECT 'lan.nguyen@music.com', 'Chopin và Beethoven', 'huong.le@music.com', 4
    UNION ALL SELECT 'user@music.com', 'Cổ điển yêu thích', 'lan.nguyen@music.com', 2
    UNION ALL SELECT 'user@music.com', 'Cổ điển yêu thích', 'trang.dang@music.com', 5
    UNION ALL SELECT 'user@music.com', 'Cổ điển yêu thích', 'an.vo@music.com', 6
    UNION ALL SELECT 'admin@music.com', 'Kho mẫu cho người mới', 'trang.dang@music.com', 1
    UNION ALL SELECT 'admin@music.com', 'Kho mẫu cho người mới', 'user@music.com', 2
    UNION ALL SELECT 'huong.le@music.com', 'Setlist đám cưới', 'lan.nguyen@music.com', 3
    UNION ALL SELECT 'minh.tran@music.com', 'Baroque cho tay trái', 'lan.nguyen@music.com', 4
) t
JOIN members o ON o.email = t.owner
JOIN albums a ON a.member_id = o.id AND a.name = t.album AND a.visibility = 'PUBLIC'
JOIN members m ON m.email = t.fan;

UPDATE albums a SET a.like_count = (SELECT COUNT(*) FROM album_likes l WHERE l.album_id = a.id);
