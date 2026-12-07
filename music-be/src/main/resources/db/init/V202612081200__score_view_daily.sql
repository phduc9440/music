-- Lượt xem bản nhạc theo ngày: để xếp "Top bản nhạc" theo tuần / tháng / năm (score.view_count chỉ là tổng cộng dồn).
CREATE TABLE IF NOT EXISTS score_view_daily (
    score_id  VARCHAR(36) NOT NULL,
    view_date DATE        NOT NULL,
    views     INT         NOT NULL DEFAULT 0,
    PRIMARY KEY (score_id, view_date),
    KEY idx_score_view_daily_date (view_date),
    CONSTRAINT fk_score_view_daily_score FOREIGN KEY (score_id) REFERENCES scores (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
