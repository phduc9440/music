import { useEffect, useRef } from 'react';
import type { PointerEvent } from 'react';

/** Dải phím hiển thị: C2–C7. */
const KEYS_FROM = 36;
const KEYS_TO = 96;
const BLACK = new Set([1, 3, 6, 8, 10]);
const WHITES = Array.from({ length: KEYS_TO - KEYS_FROM + 1 }, (_, i) => KEYS_FROM + i).filter(
  (m) => !BLACK.has(m % 12),
);

interface Props {
  held: readonly number[];
  /** Phím được đánh dấu: điểm chia hai tay (một khuông thì là Đô giữa). */
  markMidi: number;
  onNoteOn: (midi: number, velocity: number, at: number) => void;
  onNoteOff: (midi: number, at: number) => void;
}

const keyAt = (e: PointerEvent): number | null => {
  const key = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-midi]');
  return key ? Number(key.dataset.midi) : null;
};

/**
 * Dải phím piano C2–C7: phím đang giữ sáng lên, bấm được bằng chuột / cảm ứng (nhiều ngón, kéo qua phím khác thì đánh phím
 * đó). Người dùng bàn phím máy tính đánh bằng phím chữ (useComputerKeys) nên dải này ẩn với trình đọc màn hình.
 */
export default function PianoKeys({ held, markMidi, onNoteOn, onNoteOff }: Props) {
  /** Ngón đang chạm → nốt đang giữ. */
  const pointers = useRef(new Map<number, number>());
  const offRef = useRef(onNoteOff);
  useEffect(() => {
    offRef.current = onNoteOff;
  }, [onNoteOff]);
  useEffect(() => {
    const active = pointers.current;
    return () => {
      active.forEach((midi) => offRef.current(midi, performance.now()));
      active.clear();
    };
  }, []);

  const release = (e: PointerEvent) => {
    const midi = pointers.current.get(e.pointerId);
    if (midi === undefined) return;
    pointers.current.delete(e.pointerId);
    if (![...pointers.current.values()].includes(midi)) onNoteOff(midi, e.timeStamp);
  };
  const press = (e: PointerEvent, midi: number) => {
    const sounding = [...pointers.current.values()].includes(midi);
    pointers.current.set(e.pointerId, midi);
    if (!sounding) onNoteOn(midi, 0.8, e.timeStamp);
  };

  const lit = new Set(held);
  return (
    <div
      className="sc-record-keys"
      aria-hidden
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const midi = keyAt(e);
        if (midi === null) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        press(e, midi);
      }}
      onPointerMove={(e) => {
        const current = pointers.current.get(e.pointerId);
        if (current === undefined) return;
        const midi = keyAt(e);
        if (midi === current) return;
        release(e);
        if (midi !== null) press(e, midi);
        else pointers.current.set(e.pointerId, -1);
      }}
      onPointerUp={release}
      onPointerCancel={release}
    >
      {WHITES.map((m) => (
        <span
          key={m}
          data-midi={m}
          className={`sc-record-key${lit.has(m) ? ' is-lit' : ''}${m === markMidi ? ' is-mark' : ''}`}
        >
          {BLACK.has((m + 1) % 12) && m + 1 <= KEYS_TO && (
            <span
              data-midi={m + 1}
              className={`sc-record-key sc-record-key--black${lit.has(m + 1) ? ' is-lit' : ''}`}
            />
          )}
        </span>
      ))}
    </div>
  );
}
