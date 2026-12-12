-- Đổi tên tính năng Playlist thành Album: bảng, cột khoá ngoại, tên ràng buộc và chỉ mục.
-- Không sửa V1__init_schema.sql / V7__seed_social.sql (đã chạy trên các DB có sẵn, Flyway kiểm checksum),
-- nên DB mới vẫn tạo bảng playlists rồi đổi tên ở bước này.

ALTER TABLE playlist_items DROP FOREIGN KEY fk_playlist_items_playlist;
ALTER TABLE playlist_items DROP FOREIGN KEY fk_playlist_items_score;
ALTER TABLE playlists DROP FOREIGN KEY fk_playlists_member;

RENAME TABLE playlists TO albums, playlist_items TO album_items;

ALTER TABLE album_items RENAME COLUMN playlist_id TO album_id;

ALTER TABLE albums RENAME INDEX fk_playlists_member TO fk_albums_member;
ALTER TABLE album_items RENAME INDEX fk_playlist_items_playlist TO fk_album_items_album;
ALTER TABLE album_items RENAME INDEX fk_playlist_items_score TO fk_album_items_score;

ALTER TABLE albums
    ADD CONSTRAINT fk_albums_member FOREIGN KEY (member_id) REFERENCES members (id);
ALTER TABLE album_items
    ADD CONSTRAINT fk_album_items_album FOREIGN KEY (album_id) REFERENCES albums (id),
    ADD CONSTRAINT fk_album_items_score FOREIGN KEY (score_id) REFERENCES scores (id);
