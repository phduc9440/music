import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import Pagination from '../../../components/scores/common/Pagination';
import PublicAlbumCard from '../../../components/scores/album/PublicAlbumCard';
import { Icon } from '../../../components/ui';
import { albumApi } from '../../../services';
import type { PublicAlbumSort } from '../../../services/practice/albumApi';
import type { Album, PageResult } from '../../../types';
import { t } from '../../../i18n/core';
import '../../../components/scores/scores.css';
import '../library/ScoreLibrary.css';
import '../library/explore.css';
import './albums.css';

const PAGE_SIZE = 12;
const SORTS: PublicAlbumSort[] = ['NEWEST', 'MOST_LIKED', 'NAME'];

/** Khám phá > Album (/explore/albums): album người dùng để công khai, mỗi album chỉ hiện các bài đã công khai. */
export default function ExploreAlbums() {
  const [params, setParams] = useSearchParams();
  const keyword = params.get('q') ?? '';
  const sort = (
    SORTS.includes(params.get('sort') as PublicAlbumSort) ? params.get('sort') : 'NEWEST'
  ) as PublicAlbumSort;
  const page = Math.max(0, Number(params.get('page')) || 0);
  const [keywordInput, setKeywordInput] = useState(keyword);
  // Kết quả gắn với bộ lọc đã gửi: đổi bộ lọc thì data tự về null (hiện khung chờ) mà không cần setState trong effect
  const requestKey = `${keyword}|${sort}|${page}`;
  const [result, setResult] = useState<{ key: string; data: PageResult<Album> } | null>(null);
  const data = result?.key === requestKey ? result.data : null;

  useEffect(() => {
    let cancelled = false;
    albumApi
      .publicList({ page, size: PAGE_SIZE, keyword: keyword || undefined, sort })
      .then((res) => !cancelled && setResult({ key: requestKey, data: res.data.result }))
      .catch(() => {
        if (cancelled) return;
        toast.error(t('albums.explore.loadFailed'));
        setResult({
          key: requestKey,
          data: { content: [], pageNumber: 0, pageSize: PAGE_SIZE, totalElements: 0, totalPages: 0 },
        });
      });
    return () => {
      cancelled = true;
    };
  }, [keyword, sort, page, requestKey]);

  const setParam = (key: string, value: string | number | null) => {
    const next = new URLSearchParams(params);
    if (value === null || value === '') next.delete(key);
    else next.set(key, String(value));
    if (key !== 'page') next.delete('page');
    setParams(next);
  };

  return (
    <div className="sc-page">
      <main className="sc-container">
        <header className="ex-head sc-lib-head sc-lib-hero">
          <div>
            <h1>{t('albums.explore.title')}</h1>
            <p>{data ? t('albums.explore.count', { count: data.totalElements }) : t('albums.explore.subtitle')}</p>
          </div>
          <form
            className="ex-search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              setParam('q', keywordInput.trim() || null);
            }}
          >
            <Icon name="search" size={16} />
            <input
              placeholder={t('albums.explore.searchPlaceholder')}
              aria-label={t('albums.explore.searchLabel')}
              value={keywordInput}
              onChange={(e) => setKeywordInput(e.target.value)}
            />
            <button type="submit" className="sc-btn sc-btn--primary sc-btn--sm">
              {t('common.search')}
            </button>
          </form>
        </header>

        <div className="ex-toolbar">
          <div className="ex-chips">
            {keyword && (
              <button
                type="button"
                className="ex-chip"
                onClick={() => {
                  setKeywordInput('');
                  setParam('q', null);
                }}
              >
                “{keyword}”
                <Icon name="x" size={12} />
              </button>
            )}
          </div>
          <label className="ex-sort">
            <span>{t('scores.explore.sortBy')}</span>
            <select
              className="sc-input"
              value={sort}
              onChange={(e) => setParam('sort', e.target.value === 'NEWEST' ? null : e.target.value)}
            >
              {SORTS.map((s) => (
                <option key={s} value={s}>
                  {t(`albums.explore.sort.${s}`)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <section aria-busy={!data}>
          {!data && (
            <div className="pa-grid">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="pa-card pa-card--skeleton" aria-hidden="true" />
              ))}
            </div>
          )}

          {data && data.content.length === 0 && (
            <div className="sc-empty">
              <h3>{t('albums.explore.emptyTitle')}</h3>
              <p>{keyword ? t('albums.explore.emptyFiltered') : t('albums.explore.emptyNone')}</p>
              {keyword && (
                <button
                  type="button"
                  className="sc-btn"
                  onClick={() => {
                    setKeywordInput('');
                    setParam('q', null);
                  }}
                >
                  {t('scores.explore.clearFilters')}
                </button>
              )}
            </div>
          )}

          {data && data.content.length > 0 && (
            <div className="pa-grid">
              {data.content.map((a) => (
                <PublicAlbumCard key={a.id} album={a} />
              ))}
            </div>
          )}

          {data && (
            <Pagination
              page={data.pageNumber}
              totalPages={data.totalPages}
              totalElements={data.totalElements}
              onChange={(p) => setParam('page', p === 0 ? null : p)}
            />
          )}
        </section>
      </main>
    </div>
  );
}
