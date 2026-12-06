-- Album công khai / riêng tư (hiện ở Khám phá > Album) kèm thời điểm tạo và cập nhật để sắp xếp.
ALTER TABLE albums
    ADD COLUMN visibility VARCHAR(16) NOT NULL DEFAULT 'PRIVATE',
    ADD COLUMN created_at DATETIME(6)  NULL,
    ADD COLUMN updated_at DATETIME(6)  NULL,
    ADD CONSTRAINT chk_albums_visibility CHECK (visibility IN ('PRIVATE', 'PUBLIC'));

UPDATE albums SET created_at = NOW(6), updated_at = NOW(6) WHERE created_at IS NULL;

CREATE INDEX idx_albums_visibility_updated ON albums (visibility, updated_at);
