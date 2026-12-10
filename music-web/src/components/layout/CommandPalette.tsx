import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from '../../routes/useTransitionNavigate';
import { Icon } from '../ui';
import Highlight from '../search/Highlight';
import type { IconName } from '../ui';
import { albumApi, composerApi, forumApi, memberApi, scoreApi, tagApi, teamApi } from '../../services';
import type { Album, Composer, ForumThread, PublicMember, ScoreSummary, Tag, Team } from '../../types';
import { t } from '../../i18n/core';
import { getScorePath } from '../../utils/score';
import {
  SEARCH_SCOPES,
  fold,
  getRecentSearches,
  removeRecentSearch,
  saveRecentSearch,
  searchPath,
  composerYears,
} from '../../pages/search/searchScopes';
import type { RecentSearch, SearchScope } from '../../pages/search/searchScopes';
import './command-palette.css';

interface Entry {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: IconName;
  /** Chữ cái đầu thay cho icon (kết quả "Mọi người"). */
  initial?: string;
  avatarUrl?: string | null;
  /** Không tô sáng từ khóa trong nhãn (dòng "Tìm …", lần tìm gần đây). */
  plain?: boolean;
  run: () => void;
  onRemove?: () => void;
}

interface Results {
  mine: ScoreSummary[];
  publicScores: ScoreSummary[];
  people: PublicMember[];
  albums: Album[];
  topics: ForumThread[];
  composers: Composer[];
}

const EMPTY: Results = { mine: [], publicScores: [], people: [], albums: [], topics: [], composers: [] };
const MIN_QUERY = 2;
const DEBOUNCE_MS = 300;

/**
 * Hộp tìm toàn cục (nút tìm trên thanh trên hoặc Ctrl/Cmd+K). Chọn chủ đề (Tất cả, Bản nhạc, Mọi người, Nhóm, Album)
 * rồi gõ: kết quả hiện ngay bên dưới; Enter ở dòng đầu mở trang kết quả đầy đủ /search có cột lọc bên cạnh.
 * Chưa gõ gì thì hiện các lần tìm gần đây. Mũi tên để chọn, Enter để mở, Esc để đóng.
 */
export default function CommandPalette({
  onClose,
  initialQuery = '',
  initialScope = 'all',
}: {
  onClose: () => void;
  /** Từ khóa và chủ đề đang tìm ở trang kết quả: mở hộp ra là sửa tiếp được ngay. */
  initialQuery?: string;
  initialScope?: SearchScope;
}) {
  const navigate = useNavigate();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<SearchScope>(initialScope);
  const [results, setResults] = useState<{ key: string; data: Results } | null>(null);
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [genres, setGenres] = useState<Tag[] | null>(null);
  const [recent, setRecent] = useState<RecentSearch[]>(() => getRecentSearches());
  const [active, setActive] = useState(0);

  // Chọn sẵn toàn bộ chữ cũ để gõ đè luôn, hoặc bấm mũi tên để sửa
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const trimmed = query.trim();
  const searching = trimmed.length >= MIN_QUERY;
  const requestKey = `${scope}|${trimmed}`;
  const data = results?.key === requestKey ? results.data : null;
  const loading = searching && !data;

  // Nhóm là riêng tư: chỉ tìm trong các nhóm tôi đang tham gia, tải một lần rồi lọc ngay trên máy
  useEffect(() => {
    if (teams || (scope !== 'all' && scope !== 'teams')) return;
    let cancelled = false;
    teamApi
      .list()
      .then((res) => !cancelled && setTeams(res.data.result))
      .catch(() => !cancelled && setTeams([]));
    return () => {
      cancelled = true;
    };
  }, [scope, teams]);

  // Thể loại ít (vài chục): tải một lần rồi lọc theo tên ngay trên máy, không phân biệt dấu
  useEffect(() => {
    if (genres || (scope !== 'all' && scope !== 'genres')) return;
    let cancelled = false;
    tagApi
      .list()
      .then((res) => !cancelled && setGenres(res.data.result))
      .catch(() => !cancelled && setGenres([]));
    return () => {
      cancelled = true;
    };
  }, [scope, genres]);

  // Tìm sau khi ngừng gõ một lúc; chỉ gọi các nguồn thuộc chủ đề đang chọn
  useEffect(() => {
    if (!searching) return;
    let cancelled = false;
    const per = scope === 'all' ? 3 : 6;
    const want = (s: SearchScope) => scope === 'all' || scope === s;
    const timer = setTimeout(() => {
      Promise.allSettled([
        want('scores') ? scoreApi.list({ keyword: trimmed, size: per }) : null,
        want('scores') ? scoreApi.explore({ keyword: trimmed, size: per, sort: 'BEST' }) : null,
        want('people') ? memberApi.search({ keyword: trimmed, size: per }) : null,
        want('albums') ? albumApi.publicList({ keyword: trimmed, size: per, sort: 'MOST_LIKED' }) : null,
        want('topics') ? forumApi.threads({ keyword: trimmed, size: per }) : null,
        want('composers') ? composerApi.list({ keyword: trimmed, limit: per }) : null,
      ]).then(([own, pub, people, albums, topics, composers]) => {
        if (cancelled) return;
        const pick = <T,>(r: PromiseSettledResult<{ data: { result: { content: T[] } } } | null>) =>
          r.status === 'fulfilled' && r.value ? r.value.data.result.content : [];
        setResults({
          key: requestKey,
          data: {
            mine: pick(own),
            publicScores: pick(pub),
            people: pick(people),
            albums: pick(albums),
            topics: pick(topics),
            composers: composers.status === 'fulfilled' && composers.value ? composers.value.data.result : [],
          },
        });
      });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [requestKey, scope, searching, trimmed]);

  const go = (to: string, state?: unknown) => {
    onClose();
    navigate(to, state ? { state } : undefined);
  };

  const openResults = (q: string, s: SearchScope) => {
    saveRecentSearch({ query: q, scope: s });
    go(searchPath(q, s));
  };

  const scopeLabel = (s: SearchScope) => SEARCH_SCOPES.find((x) => x.id === s)?.label ?? '';

  const entries = useMemo<Entry[]>(() => {
    if (!trimmed) {
      return recent.map<Entry>((r) => ({
        id: `recent-${r.scope}-${r.query}`,
        plain: true,
        group: t('search.palette.recent'),
        label: r.query,
        hint: r.scope === 'all' ? undefined : scopeLabel(r.scope),
        icon: 'clock',
        run: () => openResults(r.query, r.scope),
        onRemove: () => {
          removeRecentSearch(r);
          setRecent(getRecentSearches());
        },
      }));
    }
    const list: Entry[] = [
      {
        id: 'search-all',
        plain: true,
        group: t('search.palette.searchGroup'),
        label: t('search.palette.searchFor', { query: trimmed }),
        hint: scope === 'all' ? t('search.palette.seeAll') : t('search.palette.inScope', { scope: scopeLabel(scope) }),
        icon: 'search',
        run: () => openResults(trimmed, scope),
      },
    ];
    if (!searching) return list;
    const want = (s: SearchScope) => scope === 'all' || scope === s;
    const d = data ?? EMPTY;
    const per = scope === 'all' ? 3 : 6;
    if (want('scores')) {
      const ownIds = new Set(d.mine.map((s) => s.id));
      const scores = [...d.mine, ...d.publicScores.filter((s) => !ownIds.has(s.id))].slice(0, per + 1);
      list.push(
        ...scores.map<Entry>((s) => ({
          id: `score-${s.id}`,
          group: t('search.scopes.scores'),
          label: s.title,
          hint: [s.composer, ownIds.has(s.id) ? t('search.palette.mine') : s.ownerName].filter(Boolean).join(' · '),
          icon: ownIds.has(s.id) ? 'music' : 'globe',
          run: () => go(getScorePath(s.id, s.processingStatus), { from: ownIds.has(s.id) ? '/scores' : '/explore' }),
        })),
      );
    }
    if (want('genres')) {
      const needle = fold(trimmed);
      list.push(
        ...(genres ?? [])
          .filter((g) => fold(g.name).includes(needle))
          .slice(0, per)
          .map<Entry>((g) => ({
            id: `genre-${g.id}`,
            group: t('search.scopes.genres'),
            label: g.name,
            hint: t('search.genres.hint'),
            icon: 'tag',
            run: () => go(`/explore?tag=${encodeURIComponent(g.id)}`),
          })),
      );
    }
    if (want('composers')) {
      list.push(
        ...d.composers.map<Entry>((c) => ({
          id: `composer-${c.id}`,
          group: t('search.scopes.composers'),
          label: c.name,
          hint: [composerYears(c), t('search.composers.scores', { count: c.scoreCount })].filter(Boolean).join(' · '),
          icon: 'star',
          run: () => go(`/composers/${c.slug}`),
        })),
      );
    }
    if (want('people')) {
      list.push(
        ...d.people.map<Entry>((p) => ({
          id: `person-${p.id}`,
          group: t('search.scopes.people'),
          label: p.fullName,
          hint: t('search.people.counts', { scores: p.publicScoreCount, albums: p.publicAlbumCount }),
          icon: 'user',
          initial: p.fullName.trim().charAt(0).toUpperCase(),
          avatarUrl: p.avatarUrl,
          run: () => go(`/u/${p.id}`),
        })),
      );
    }
    if (want('teams')) {
      const needle = fold(trimmed);
      list.push(
        ...(teams ?? [])
          .filter((team) => fold(`${team.name} ${team.description ?? ''}`).includes(needle))
          .slice(0, per)
          .map<Entry>((team) => ({
            id: `team-${team.id}`,
            group: t('search.scopes.teams'),
            label: team.name,
            hint: t('search.teams.members', { count: team.memberCount }),
            icon: 'users',
            run: () => go(`/teams/${team.id}`),
          })),
      );
    }
    if (want('albums')) {
      list.push(
        ...d.albums.map<Entry>((a) => ({
          id: `album-${a.id}`,
          group: t('search.scopes.albums'),
          label: a.name,
          hint: [a.ownerName, t('scores.albumPicker.itemCount', { count: a.scoreCount })].filter(Boolean).join(' · '),
          icon: 'layers',
          run: () => go(`/explore/albums/${a.id}`),
        })),
      );
    }
    if (want('topics')) {
      list.push(
        ...d.topics.map<Entry>((topic) => ({
          id: `topic-${topic.id}`,
          group: t('search.scopes.topics'),
          label: topic.title,
          hint: [topic.categoryName, t('search.topics.replies', { count: topic.replyCount })].join(' · '),
          icon: 'inbox',
          run: () => go(`/forum/threads/${topic.id}`),
        })),
      );
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- go/openResults chỉ dùng onClose/navigate cố định khi hộp đang mở
  }, [data, genres, recent, scope, searching, teams, trimmed]);

  const selected = Math.min(active, Math.max(entries.length - 1, 0));
  const noResults = searching && !loading && entries.length <= 1;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((selected + 1) % Math.max(entries.length, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((selected - 1 + entries.length) % Math.max(entries.length, 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (entries[selected]) entries[selected].run();
      else if (trimmed) openResults(trimmed, scope);
    }
  };

  // Giữ mục đang chọn trong vùng nhìn thấy khi di chuyển bằng bàn phím
  useEffect(() => {
    document.getElementById(`${listId}-${selected}`)?.scrollIntoView({ block: 'nearest' });
  }, [selected, listId]);

  return (
    <div className="cmdk-overlay" onMouseDown={onClose}>
      <div
        className="cmdk"
        role="dialog"
        aria-modal="true"
        aria-label={t('common.cmdk.label')}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="cmdk__search">
          <Icon name="search" size={22} />
          <input
            ref={inputRef}
            className="cmdk__input"
            placeholder={t('search.palette.placeholder', { scope: scopeLabel(scope).toLowerCase() })}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={entries[selected] ? `${listId}-${selected}` : undefined}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <kbd className="cmdk__kbd">Esc</kbd>
        </div>

        {/* Chọn chủ đề trước khi Enter, giống ô tìm của Facebook */}
        <div className="cmdk__scopes" role="radiogroup" aria-label={t('search.palette.scopeLabel')}>
          {SEARCH_SCOPES.map((s) => (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={scope === s.id}
              className={`cmdk__scope${scope === s.id ? ' is-active' : ''}`}
              onClick={() => {
                setScope(s.id);
                setActive(0);
                inputRef.current?.focus();
              }}
            >
              <Icon name={s.icon} size={15} />
              {s.label}
            </button>
          ))}
        </div>

        <div className="cmdk__list" id={listId} role="listbox">
          {!trimmed && recent.length === 0 && (
            <div className="cmdk__empty">
              <span className="cmdk__empty-icon" aria-hidden="true">
                <Icon name="search" size={22} />
              </span>
              <strong>{t('search.palette.startTitle')}</strong>
              <span>{t('search.palette.startHint')}</span>
            </div>
          )}
          {entries.map((entry, index) => {
            const heading = entries[index - 1]?.group !== entry.group ? entry.group : null;
            return (
              <div key={entry.id} className="cmdk__row">
                {heading && <div className="cmdk__group">{heading}</div>}
                <button
                  type="button"
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === selected}
                  className={`cmdk__item${index === selected ? ' cmdk__item--active' : ''}`}
                  onMouseMove={() => setActive(index)}
                  onClick={entry.run}
                >
                  <span className={`cmdk__icon${entry.initial ? ' cmdk__icon--avatar' : ''}`} aria-hidden="true">
                    {entry.avatarUrl ? (
                      <img src={entry.avatarUrl} alt="" />
                    ) : (
                      (entry.initial ?? <Icon name={entry.icon} size={18} />)
                    )}
                  </span>
                  <span className="cmdk__text">
                    <span className="cmdk__label">
                      {entry.plain ? entry.label : <Highlight text={entry.label} query={trimmed} />}
                    </span>
                    {entry.hint && <span className="cmdk__hint">{entry.hint}</span>}
                  </span>
                  {index === selected && !entry.onRemove && (
                    <kbd className="cmdk__enter" aria-hidden="true">
                      ↵
                    </kbd>
                  )}
                </button>
                {entry.onRemove && (
                  <button
                    type="button"
                    className="cmdk__remove"
                    aria-label={t('search.palette.removeRecent', { query: entry.label })}
                    onClick={entry.onRemove}
                  >
                    <Icon name="x" size={14} />
                  </button>
                )}
              </div>
            );
          })}
          {loading && <div className="cmdk__empty">{t('common.cmdk.searching')}</div>}
          {noResults && (
            <div className="cmdk__empty">
              <strong>{t('common.cmdk.noResults', { query: trimmed })}</strong>
              <span>{t('search.palette.noResultsHint')}</span>
            </div>
          )}
        </div>
        {/* gợi ý phím: dùng trọn bằng bàn phím */}
        <div className="cmdk__foot" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> {t('common.cmdk.keys.move')}
          </span>
          <span>
            <kbd>↵</kbd> {t('common.cmdk.keys.open')}
          </span>
          <span>
            <kbd>Esc</kbd> {t('common.cmdk.keys.close')}
          </span>
        </div>
      </div>
    </div>
  );
}
