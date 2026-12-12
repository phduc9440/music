import type { ReactNode } from 'react';
import { matchRanges } from '../../pages/search/searchScopes';

/** Tô sáng phần chữ khớp từ khóa (không phân biệt hoa thường và dấu: "chopin" khớp "Chöpin", "ba lan" khớp "Ba Lan"). */
export default function Highlight({ text, query }: { text: string; query: string }) {
  const ranges = matchRanges(text, query);
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let last = 0;
  ranges.forEach(([from, to], i) => {
    if (from > last) parts.push(text.slice(last, from));
    parts.push(
      <mark key={i} className="sx-mark">
        {text.slice(from, to)}
      </mark>,
    );
    last = to;
  });
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
