import { useCallback, useEffect, useRef } from 'react';
import { useDialog } from '../../ui/dialog-context';
import { t } from '../../../i18n/core';

const leaveDialogOptions = () => ({
  title: t('upload.record.leave.title'),
  message: t('upload.record.leave.message'),
  confirmLabel: t('upload.record.leave.confirm'),
  cancelLabel: t('upload.record.leave.stay'),
  tone: 'danger' as const,
});

/**
 * Giữ phần ghi chưa lưu trên trang /scores/record, cùng cách với trình chỉnh sửa (useDraftGuard): đóng / tải lại tab thì
 * trình duyệt hỏi; nút Back của trình duyệt thì thêm một mục lịch sử đệm để chặn và hỏi bằng hộp thoại của web; nút
 * trong trang gọi {@link confirmLeave} trước khi chuyển trang. `allowLeave()` dùng khi đã lưu xong và tự chuyển trang.
 */
export function useLeaveGuard(active: boolean) {
  const { confirm } = useDialog();
  const allowRef = useRef(false);

  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!allowRef.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    window.history.pushState(null, '', window.location.href);
    const onPopState = async () => {
      if (allowRef.current) return;
      if (await confirm(leaveDialogOptions())) {
        allowRef.current = true;
        window.history.go(-1);
      } else {
        window.history.pushState(null, '', window.location.href);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [active, confirm]);

  /** true nếu được rời trang: không có gì chưa lưu, hoặc người dùng đồng ý bỏ. */
  const confirmLeave = useCallback(async () => {
    if (!active || allowRef.current) return true;
    const leave = await confirm(leaveDialogOptions());
    if (leave) allowRef.current = true;
    return leave;
  }, [active, confirm]);

  const allowLeave = useCallback(() => {
    allowRef.current = true;
  }, []);

  return { confirmLeave, allowLeave };
}
