import { useEffect, useState } from 'react';
import { STUDIO_KEYBOARD_MAP } from '../../player/engine/studioKeyboardMap';

const BASE_MIDI = 60;
const MAX_SHIFT = 2;

interface Options {
  enabled: boolean;
  /** Chỉ dùng phím chữ: phím số, dấu chấm, dấu phẩy là phím tắt chọn trường độ ở chế độ từng nốt. */
  lettersOnly: boolean;
  onNoteOn: (midi: number, velocity: number, at: number) => void;
  onNoteOff: (midi: number, at: number) => void;
}

/**
 * Đánh đàn bằng bàn phím máy tính khi không có đàn MIDI: cùng cách xếp phím với Studio (A–K là Đô4–Đô5, hàng dưới thấp hơn
 * một quãng tám), Z / X dời quãng tám. Trả về số quãng tám đang dời.
 */
export function useComputerKeys({ enabled, lettersOnly, onNoteOn, onNoteOff }: Options): number {
  const [shift, setShift] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    // nhớ nốt theo phím đã bấm: đổi quãng tám khi đang giữ phím vẫn nhả đúng nốt
    const held = new Map<string, number>();
    const release = (code: string, at: number) => {
      const midi = held.get(code);
      if (midi === undefined) return;
      held.delete(code);
      onNoteOff(midi, at);
    };
    const onKeyUp = (e: KeyboardEvent) => release(e.code, e.timeStamp);
    const releaseAll = () => [...held.keys()].forEach((code) => release(code, performance.now()));
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const typing = 'input:not([type="radio"], [type="checkbox"]), select, textarea, [role="dialog"]';
      if (e.target instanceof HTMLElement && e.target.closest(typing)) return;
      const key = e.key.toLowerCase();
      if (key === 'z' || key === 'x') {
        e.preventDefault();
        setShift((s) => Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, s + (key === 'z' ? -1 : 1))));
        return;
      }
      const semitone = STUDIO_KEYBOARD_MAP[key];
      if (semitone === undefined || (lettersOnly && !/^[a-z]$/.test(key))) return;
      e.preventDefault();
      const midi = BASE_MIDI + shift * 12 + semitone;
      if ([...held.values()].includes(midi)) return;
      held.set(e.code, midi);
      onNoteOn(midi, 0.8, e.timeStamp);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseAll);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseAll);
      releaseAll();
    };
  }, [enabled, lettersOnly, shift, onNoteOn, onNoteOff]);
  return shift;
}
