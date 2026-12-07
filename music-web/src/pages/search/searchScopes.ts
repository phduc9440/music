import type { IconName } from '../../components/ui';
import { t } from '../../i18n/core';
import type { Composer } from '../../types';

/** Chủ đề tìm kiếm: dùng chung cho hộp tìm trên thanh trên (trước khi Enter) và cột lọc ở trang /search. */
export type SearchScope = 'all' | 'scores' | 'genres' | 'composers' | 'people' | 'teams' | 'albums' | 'topics';

export const SEARCH_SCOPES: { id: SearchScope; icon: IconName; readonly label: string }[] = [
  {
    id: 'all',
    icon: 'search',
    get label() {
      return t('search.scopes.all');
    },
  },
  {
    id: 'scores',
    icon: 'music',
    get label() {
      return t('search.scopes.scores');
    },
  },
  {
    id: 'genres',
    icon: 'tag',
    get label() {
      return t('search.scopes.genres');
    },
  },
  {
    id: 'composers',
    icon: 'star',
    get label() {
      return t('search.scopes.composers');
    },
  },
  {
    id: 'people',
    icon: 'user',
    get label() {
      return t('search.scopes.people');
    },
  },
  {
    id: 'teams',
    icon: 'users',
    get label() {
      return t('search.scopes.teams');
    },
  },
  {
    id: 'albums',
    icon: 'layers',
    get label() {
      return t('search.scopes.albums');
    },
  },
  {
    id: 'topics',
    icon: 'inbox',
    get label() {
      return t('search.scopes.topics');
    },
  },
];

export const isSearchScope = (value: string | null): value is SearchScope => SEARCH_SCOPES.some((s) => s.id === value);

export const searchPath = (query: string, scope: SearchScope) => {
  const params = new URLSearchParams({ q: query.trim() });
  if (scope !== 'all') params.set('type', scope);
  return `/search?${params.toString()}`;
};

/** So khớp không phân biệt hoa thường và dấu ("ban nhac" khớp "Ban nhạc"); dùng để lọc nhóm ngay trên máy. */
export const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase(); // i18n-ignore: bỏ dấu

/**
 * Các đoạn [từ, đến) của `text` khớp `query` khi bỏ dấu và hoa thường. Bỏ dấu có thể đổi độ dài chuỗi nên dựng bản đồ
 * từ vị trí trong chuỗi đã bỏ dấu về vị trí trong chuỗi gốc.
 */
export function matchRanges(text: string, query: string): [number, number][] {
  const needle = fold(query.trim());
  if (!needle || !text) return [];
  let folded = '';
  const origin: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const piece = fold(text[i]);
    for (let k = 0; k < piece.length; k++) origin.push(i);
    folded += piece;
  }
  const ranges: [number, number][] = [];
  let at = folded.indexOf(needle);
  while (at !== -1) {
    ranges.push([origin[at], origin[at + needle.length - 1] + 1]);
    at = folded.indexOf(needle, at + needle.length);
  }
  return ranges;
}

// ---- Tìm gần đây (lưu trên máy, giống ô tìm của Facebook)
const RECENT_KEY = 'recentSearches';
const RECENT_MAX = 6;

export interface RecentSearch {
  query: string;
  scope: SearchScope;
}

export function getRecentSearches(): RecentSearch[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as RecentSearch[];
    return Array.isArray(parsed)
      ? parsed.filter((r) => typeof r?.query === 'string' && isSearchScope(r.scope)).slice(0, RECENT_MAX)
      : [];
  } catch {
    return [];
  }
}

export function saveRecentSearch(entry: RecentSearch) {
  const query = entry.query.trim();
  if (!query) return;
  const rest = getRecentSearches().filter((r) => !(fold(r.query) === fold(query) && r.scope === entry.scope));
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([{ query, scope: entry.scope }, ...rest].slice(0, RECENT_MAX)));
  } catch {
    // Trình duyệt chặn localStorage: bỏ qua, tìm vẫn chạy bình thường
  }
}

export function removeRecentSearch(entry: RecentSearch) {
  const rest = getRecentSearches().filter((r) => !(r.query === entry.query && r.scope === entry.scope));
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(rest));
  } catch {
    // như trên
  }
}

/** "1810 – 1849 · Ba Lan": năm sinh – mất và quốc gia của nhạc sĩ (thiếu phần nào thì bỏ phần đó). */
export const composerYears = (c: Composer) => {
  const years = c.birthYear ? `${c.birthYear}${c.deathYear ? ` – ${c.deathYear}` : ''}` : '';
  return [years, c.country].filter(Boolean).join(' · ');
};
