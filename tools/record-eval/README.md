# Dữ liệu đo trang Ghi từ đàn MIDI

- `answers/`: sáu bài đáp án, chia tay ở Đô giữa, 80 BPM. Mở bằng MuseScore hoặc nhập vào web để in ra cho người chơi.
- `recordings/`: bản ghi thật, đặt tên `<bài>__<người>.json`, ví dụ `valse__nguoi-moi.json`.

Cách ghi: vào `/scores/record`, chọn đúng số chỉ nhịp của bài và tempo 80, bấm **Hiệu chỉnh** một lần cho máy đó, chọn lưới
"Móc kép" (bài `lien-ba` chọn "Móc kép + liên ba"), ghi một lượt, bấm **Tải bản ghi thô** rồi đổi tên file và chép vào đây.

Chạy: `cd music-web && npm run eval:record`. So với thuật toán cũ:

```
git show 7657a8fb:music-web/src/components/scores/record/recording.ts > music-web/src/components/scores/record/_old.ts
npm run eval:record -- --quantizer src/components/scores/record/_old.ts
rm src/components/scores/record/_old.ts
```
