-- Thích album công khai: mỗi người thích một album tối đa một lần; like_count lưu sẵn để sắp xếp "Nhiều lượt thích".
CREATE TABLE IF NOT EXISTS album_likes (
    id         VARCHAR(36) NOT NULL,
    album_id   VARCHAR(36) NOT NULL,
    member_id  VARCHAR(36) NOT NULL,
    created_at DATETIME(6) NULL,
    PRIMARY KEY (id),
    CONSTRAINT uk_album_likes_album_member UNIQUE (album_id, member_id),
    CONSTRAINT fk_album_likes_album FOREIGN KEY (album_id) REFERENCES albums (id) ON DELETE CASCADE,
    CONSTRAINT fk_album_likes_member FOREIGN KEY (member_id) REFERENCES members (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE INDEX idx_album_likes_member_created ON album_likes (member_id, created_at);

ALTER TABLE albums ADD COLUMN like_count INT NOT NULL DEFAULT 0;
