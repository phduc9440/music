-- P-05: nhật ký sự kiện thanh toán, chỉ ghi thêm (append-only), không sửa không xóa. Mỗi lần cổng báo kết quả (IPN),
-- trang return gửi tham số về, hoặc job đối soát hỏi lại cổng (querydr) là một dòng, kể cả khi sai chữ ký / sai số tiền /
-- xử lý lỗi. Đây là dữ kiện gốc không có ở bảng nào khác (payment_orders.raw_payload chỉ giữ lần gọi sau cùng), dùng khi
-- đối soát hoặc tranh chấp: IPN nào đến lúc nào, bao nhiêu lần, từ IP nào, hệ thống trả gì.
CREATE TABLE IF NOT EXISTS payment_events (
    id         VARCHAR(36) NOT NULL,
    order_id   VARCHAR(36) NULL COMMENT 'Đơn có mã trùng mã cổng gửi (kể cả khi sai chữ ký); NULL nếu không có đơn nào',
    source     VARCHAR(16) NOT NULL COMMENT 'IPN / RETURN / QUERYDR',
    payload    TEXT        NULL COMMENT 'Tham số thô cổng gửi (IPN, RETURN) hoặc câu trả lời querydr đã đọc, dạng JSON',
    result     VARCHAR(32) NOT NULL COMMENT 'Kết quả xử lý: OK, INVALID_SIGNATURE, ORDER_NOT_FOUND, INVALID_AMOUNT, ALREADY_CONFIRMED, ERROR (IPN/RETURN); PAID, FAILED, EXPIRED, ALREADY_HANDLED, RESUMED (QUERYDR)',
    client_ip  VARCHAR(45) NULL COMMENT 'IP gửi request (IPN: máy chủ cổng; RETURN: trình duyệt người mua); NULL với QUERYDR',
    created_at DATETIME(6) NOT NULL,
    PRIMARY KEY (id),
    KEY idx_payment_events_order (order_id, created_at),
    KEY idx_payment_events_created (created_at),
    CONSTRAINT fk_payment_events_order FOREIGN KEY (order_id) REFERENCES payment_orders (id),
    CONSTRAINT chk_payment_events_source CHECK (source IN ('IPN', 'RETURN', 'QUERYDR'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
