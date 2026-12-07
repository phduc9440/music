package com.ptit.music_be.service.score;

import java.text.Normalizer;
import java.util.Locale;

/**
 * Cách xếp hạng kết quả tìm bản nhạc công khai. Điểm là tổng của bốn yếu tố. Độ khớp từ khóa là yếu tố chính (tối đa
 * 100); ba yếu tố tương tác cộng lại thường dưới 100 nên bản nổi tiếng nhưng lạc đề không đè được bản khớp đúng, còn giữa
 * các bản khớp ngang nhau thì lượt xem, đánh giá và đóng góp của người đăng quyết định thứ tự:
 *
 * <ul>
 *   <li><b>Độ khớp từ khóa</b> (0 - 100): tên trùng hẳn 100, bắt đầu bằng từ khóa 70, có từ khớp nguyên 55, chứa từ
 *       khóa 40, chỉ khớp tên tác giả 25. Không có từ khóa (duyệt) thì 0.
 *   <li><b>Lượt xem</b> (4 x ln(1 + lượt xem)): lấy logarit để bản 2000 lượt xem hơn bản 200 lượt nhưng không gấp 10 lần.
 *   <li><b>Chất lượng</b> (0 - 15): điểm sao trung bình x 3, nhân với min(số lượt chấm, 5)/5 nên một lượt chấm 5 sao
 *       chưa đủ sức vượt bản được nhiều người chấm.
 *   <li><b>Đóng góp của người đăng</b> (6 x ln(1 + đóng góp)): đóng góp = tổng XP trong sổ điểm thưởng + 10 điểm cho mỗi
 *       bản nhạc công khai của họ. Bản của người đóng góp nhiều được đẩy lên.
 * </ul>
 *
 * Lớp thuần (không đụng cơ sở dữ liệu) nên kiểm thử và chỉnh trọng số dễ.
 */
public final class ScoreRanking {

    public static final double VIEW_WEIGHT = 4.0;
    public static final double RATING_WEIGHT = 3.0;
    public static final int RATING_CONFIDENCE_COUNT = 5;
    public static final double AUTHOR_WEIGHT = 6.0;
    /** Mỗi bản nhạc công khai của người đăng được tính tương đương bấy nhiêu XP. */
    public static final long POINTS_PER_PUBLIC_SCORE = 10;

    public static final double TEXT_EXACT = 100;
    public static final double TEXT_PREFIX = 70;
    public static final double TEXT_WORD = 55;
    public static final double TEXT_CONTAINS = 40;
    public static final double TEXT_COMPOSER = 25;

    private ScoreRanking() {}

    /** Số liệu của một bản nhạc dùng để chấm điểm. */
    public record Signals(
            String title,
            String composer,
            long views,
            double ratingAverage,
            long ratingCount,
            long authorContribution) {}

    public static long contribution(long xp, long publicScores) {
        return Math.max(0, xp) + POINTS_PER_PUBLIC_SCORE * Math.max(0, publicScores);
    }

    public static double relevance(Signals s, String keyword) {
        return textScore(s.title(), s.composer(), keyword)
                + VIEW_WEIGHT * Math.log1p(Math.max(0, s.views()))
                + quality(s.ratingAverage(), s.ratingCount())
                + AUTHOR_WEIGHT * Math.log1p(Math.max(0, s.authorContribution()));
    }

    static double quality(double average, long count) {
        if (count <= 0 || average <= 0) {
            return 0;
        }
        double confidence = Math.min(count, RATING_CONFIDENCE_COUNT) / (double) RATING_CONFIDENCE_COUNT;
        return RATING_WEIGHT * average * confidence;
    }

    public static double textScore(String title, String composer, String keyword) {
        String needle = fold(keyword);
        if (needle.isEmpty()) {
            return 0;
        }
        String name = fold(title);
        if (name.equals(needle)) {
            return TEXT_EXACT;
        }
        if (name.startsWith(needle)) {
            return TEXT_PREFIX;
        }
        if (containsWord(name, needle)) {
            return TEXT_WORD;
        }
        if (name.contains(needle)) {
            return TEXT_CONTAINS;
        }
        return fold(composer).contains(needle) ? TEXT_COMPOSER : 0;
    }

    /** Có từ nào trong {@code text} bắt đầu bằng {@code needle} ("ba" khớp "Ave Ba..." nhưng không khớp "Bach" ở giữa từ). */
    private static boolean containsWord(String text, String needle) {
        int from = 0;
        while (true) {
            int at = text.indexOf(needle, from);
            if (at < 0) {
                return false;
            }
            if (at == 0 || !Character.isLetterOrDigit(text.charAt(at - 1))) {
                return true;
            }
            from = at + 1;
        }
    }

    /** Bỏ dấu tiếng Việt, đ -> d, viết thường: "Chopin" khớp "chöpin", "Hà Nội" khớp "ha noi". */
    public static String fold(String text) {
        if (text == null) {
            return "";
        }
        return Normalizer.normalize(text.trim(), Normalizer.Form.NFD)
                .replaceAll("\\p{M}+", "")
                .replace('đ', 'd')
                .replace('Đ', 'D')
                .toLowerCase(Locale.ROOT);
    }
}
