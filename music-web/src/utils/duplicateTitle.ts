import { MAX_TITLE } from './score';

/** Khóa so tên: cùng dạng Unicode (tên file trên macOS là NFD), gộp khoảng trắng, không phân biệt hoa thường. */
const titleKey = (title: string): string => title.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

export const sameTitle = (a: string, b: string): boolean => titleKey(a) === titleKey(b);

/** "Canon (2)" -> "Canon". */
export const baseTitle = (title: string): string => title.trim().replace(/(?<=\S)\s*\(\d+\)$/, '');

/** Tên "<gốc> (n)" với n nhỏ nhất (từ 2) chưa có trong ``taken``, cắt phần gốc để vừa MAX_TITLE. */
export const suggestTitle = (title: string, taken: string[]): string => {
  const base = baseTitle(title);
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = base.slice(0, MAX_TITLE - suffix.length).trimEnd() + suffix;
    if (!taken.some((other) => sameTitle(other, candidate))) return candidate;
  }
};
