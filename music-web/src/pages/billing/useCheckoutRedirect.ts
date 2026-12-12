import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Khóa nút khi đang tạo đơn và chuyển sang trang thanh toán của cổng (P-11).
 *
 * - Khóa bằng ref chứ không chỉ state: hai lần bấm liền nhau trước khi React vẽ lại vẫn chỉ gửi một yêu cầu.
 * - Bấm Back từ trang cổng về, trình duyệt có thể khôi phục trang từ bfcache với state cũ (nút còn khóa, "đang chuyển…").
 *   Nghe sự kiện pageshow có {@code persisted} để mở khóa và gọi {@code onRestore} (ví dụ tải lại đơn, vì đơn có thể vừa
 *   được trả).
 */
export function useCheckoutRedirect<K extends string>(onRestore?: () => void) {
  const [busy, setBusy] = useState<K | null>(null);
  const locked = useRef(false);
  const restoreRef = useRef(onRestore);

  useEffect(() => {
    restoreRef.current = onRestore;
  });

  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      locked.current = false;
      setBusy(null);
      restoreRef.current?.();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  /** Bắt đầu chuyển cho {@code key}; trả false nếu đang có một lần chuyển khác (bỏ qua lần bấm này). */
  const start = useCallback((key: K) => {
    if (locked.current) return false;
    locked.current = true;
    setBusy(key);
    return true;
  }, []);

  /** Mở khóa khi tạo đơn lỗi hoặc không có link để chuyển. */
  const release = useCallback(() => {
    locked.current = false;
    setBusy(null);
  }, []);

  return { busy, start, release };
}
