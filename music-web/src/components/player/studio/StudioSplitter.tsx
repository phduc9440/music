import type { KeyboardEvent, PointerEvent } from 'react';

/** Bước đổi cỡ khi dùng phím mũi tên (px). */
const KEY_STEP = 24;

interface StudioSplitterProps {
  label: string;
  className?: string;
  /** Khung được đổi cỡ và khung nhường chỗ, tìm trong trang luyện tập. */
  target: string;
  donor: string;
  /** Cỡ nhỏ nhất của hai khung (px). */
  min: number;
  donorMin: number;
  /** 1: kéo xuống làm khung đích to ra (khung đích nằm trên); -1: kéo lên làm nó to ra (nằm dưới). */
  direction: 1 | -1;
  /** Cỡ hiện tại, tính bằng % chiều cao màn hình (cho trình đọc màn hình). */
  value: number;
  /** Cỡ mới theo % chiều cao màn hình; null là về mặc định. */
  onResize: (value: number | null) => void;
}

/** Thanh ngang kéo được giữa hai khung của màn luyện tập. Bấm đúp để về cỡ mặc định. */
export default function StudioSplitter(props: StudioSplitterProps) {
  const { label, className = '', target, donor, min, donorMin, direction, value, onResize } = props;

  /** Chốt cỡ hai khung lúc bắt đầu, trả về hàm đổi cỡ theo quãng kéo (px, dương là xuống dưới). */
  const measure = (handle: HTMLElement) => {
    const root = handle.closest('.studio-player');
    const height = (selector: string) => root?.querySelector(selector)?.getBoundingClientRect().height ?? 0;
    const size = height(target);
    const max = size + Math.max(0, height(donor) - donorMin);
    return (delta: number) => {
      const next = Math.min(max, Math.max(min, size + direction * delta));
      onResize(Math.round((next / window.innerHeight) * 1000) / 10);
    };
  };

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const startY = event.clientY;
    const resize = measure(handle);
    const move = (e: globalThis.PointerEvent) => resize(e.clientY - startY);
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('lostpointercapture', stop);
    };
    handle.setPointerCapture(event.pointerId);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', stop);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    // mũi tên ở đây chỉ để đổi cỡ, không để lọt xuống phím tắt của đàn
    event.preventDefault();
    event.stopPropagation();
    measure(event.currentTarget)(event.key === 'ArrowDown' ? KEY_STEP : -KEY_STEP);
  };

  return (
    <div
      className={`studio-player__splitter ${className}`}
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={100}
      title={label}
      tabIndex={0}
      onPointerDown={startDrag}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onResize(null)}
    />
  );
}
