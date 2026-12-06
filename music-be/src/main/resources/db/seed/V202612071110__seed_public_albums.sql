-- Dữ liệu mẫu cho Khám phá > Album: công khai vài album của V7 (người khác chỉ thấy các bản nhạc PUBLIC bên trong).
UPDATE albums a
JOIN members m ON m.id = a.member_id
SET a.visibility = 'PUBLIC'
WHERE (m.email, a.name) IN (
    ('user@music.com', 'Cổ điển yêu thích'),
    ('lan.nguyen@music.com', 'Chopin và Beethoven'),
    ('minh.tran@music.com', 'Baroque cho tay trái'),
    ('huong.le@music.com', 'Setlist đám cưới'),
    ('an.vo@music.com', 'Piano giản dị'),
    ('admin@music.com', 'Kho mẫu cho người mới')
);
