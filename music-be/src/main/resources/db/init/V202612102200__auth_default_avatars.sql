-- Mọi tài khoản đều có ảnh đại diện: ai chưa có thì nhận ảnh mặc định (cùng công thức với DefaultAvatars).
UPDATE members
SET avatar_url = CONCAT('/avatars/avatar-', CRC32(LOWER(email)) % 8 + 1, '.svg')
WHERE avatar_url IS NULL
   OR avatar_url = '';
