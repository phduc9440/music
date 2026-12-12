import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import Pagination from '../../components/scores/common/Pagination';
import ScoreGrid from '../../components/scores/library/ScoreGrid';
import PublicAlbumCard from '../../components/scores/album/PublicAlbumCard';
import Highlight from '../../components/search/Highlight';
import { Icon } from '../../components/ui';
import type { IconName } from '../../components/ui';
import { albumApi, composerApi, forumApi, memberApi, scoreApi, tagApi, teamApi } from '../../services';
import type { Album, Composer, ForumThread, PageResult, PublicMember, ScoreSummary, Tag, Team } from '../../types';
import { Link } from '../../routes/transition-nav';
import { useNavigate } from '../../routes/useTransitionNavigate';
import MemberAvatar from '../../components/people/MemberAvatar';
import { t } from '../../i18n/core';
import { SEARCH_SCOPES, composerYears, fold, isSearchScope } from './searchScopes';
import type { SearchScope } from './searchScopes';
import '../../components/scores/scores.css';
import '../scores/albums/albums.css';
import './search.css';
import InfoHint from '../../components/ui/InfoHint';

const PAGE_SIZE = 12;
const PREVIEW = { people: 6, scores: 10, albums: 5, teams: 4, topics: 4, composers: 6 };
const COMPOSER_LIMIT = 48;
/** Số thể loại khớp được hiện kèm bản nhạc ("Tất cả" ít hơn để trang không quá dài). */
const GENRE_LIMIT = { all: 2, genres: 4 };
const COUNT_CAP = 99;

/** Cách sắp xếp bản nhạc ở trang kết quả; BEST là điểm tổng hợp nhiều yếu tố (xem ScoreRanking ở backend). */
const SCORE_SORTS = ['BEST', 'VIEWS', 'RATING', 'CONTRIBUTORS', 'NEWEST'] as const;
type ScoreSort = (typeof SCORE_SORTS)[number];
const isScoreSort = (v: string | null): v is ScoreSort => SCORE_SORTS.some((s) => s === v);

interface GenreResult {
  tag: Tag;
  scores: PageResult<ScoreSummary>;
}

/** Thể loại có tên khớp từ khóa (không phân biệt dấu), mỗi thể loại kèm vài bản nhạc công khai mới nhất. */
async function searchGenres(query: string, all: boolean): Promise<{ items: GenreResult[]; total: number }> {
  const needle = fold(query);
  const matching = (await tagApi.list()).data.result.filter((tag) => fold(tag.name).includes(needle));
  const tags = matching.slice(0, all ? GENRE_LIMIT.all : GENRE_LIMIT.genres);
  const pages = await Promise.all(
    tags.map((tag) => scoreApi.explore({ tagId: tag.id, size: all ? 5 : 10 }).then((r) => r.data.result)),
  );
  return { items: tags.map((tag, i) => ({ tag, scores: pages[i] })), total: matching.length };
}

interface Data {
  mine: ScoreSummary[];
  publicScores: PageResult<ScoreSummary> | null;
  people: PageResult<PublicMember> | null;
  albums: PageResult<Album> | null;
  teams: Team[];
  topics: PageResult<ForumThread> | null;
  composers: Composer[];
  genres: GenreResult[];
}

type Counts = Partial<Record<SearchScope, number>>;

/** Chuyển sang chủ đề "Tất cả" (undefined khi đang ở Tất cả): nút gợi ý ở trạng thái không có kết quả. */
const SearchEverywhere = createContext<(() => void) | undefined>(undefined);

const emptyPage = <T,>(): PageResult<T> => ({
  content: [],
  pageNumber: 0,
  pageSize: PAGE_SIZE,
  totalElements: 0,
  totalPages: 0,
});

/**
 * Trang kết quả tìm kiếm (/search?q=...&type=...) kiểu Facebook: bên trái chỉ có dòng "Kết quả tìm kiếm" và các nút chọn
 * loại (Tất cả, Bản nhạc, Thể loại, Nhạc sĩ, Mọi người, Nhóm, Album, Chủ đề) kèm số kết quả; bên phải là kết quả.
 * Từ khóa và loại đang chọn hiện ở ô tìm trên thanh trên (UserLayout). "Tất cả" hiện vài kết quả mỗi loại kèm
 * "Xem tất cả"; chọn một loại thì hiện đủ, có phân trang. Phần chữ khớp từ khóa được tô sáng.
 */
export default function SearchResults() {
  const [params, setParams] = useSearchParams();
  const query = (params.get('q') ?? '').trim();
  const scope: SearchScope = isSearchScope(params.get('type')) ? (params.get('type') as SearchScope) : 'all';
  const page = Math.max(0, Number(params.get('page')) || 0);
  const sort: ScoreSort = isScoreSort(params.get('sort')) ? (params.get('sort') as ScoreSort) : 'BEST';
  const [result, setResult] = useState<{ key: string; data: Data } | null>(null);
  // Số kết quả từng loại: gom dần theo từ khóa, nên đi từ "Tất cả" sang một loại vẫn còn đủ số của các loại khác
  const [counted, setCounted] = useState<{ query: string; values: Counts }>({ query: '', values: {} });
  const requestKey = `${scope}|${query}|${page}|${sort}`;
  const data = result?.key === requestKey ? result.data : null;
  const counts = counted.query === query ? counted.values : {};

  useEffect(() => {
    if (!query) return;
    let cancelled = false;
    const all = scope === 'all';
    const want = (s: SearchScope) => all || scope === s;
    const listPage = all ? 0 : page;
    Promise.allSettled([
      want('scores') ? scoreApi.list({ keyword: query, size: PREVIEW.scores }) : null,
      want('scores')
        ? scoreApi.explore({
            keyword: query,
            page: listPage,
            size: all ? PREVIEW.scores : PAGE_SIZE,
            // "Tất cả" luôn xếp theo điểm tổng hợp; chọn riêng Bản nhạc thì theo cách người dùng chọn
            sort: all ? 'BEST' : sort,
          })
        : null,
      want('people')
        ? memberApi.search({ keyword: query, page: listPage, size: all ? PREVIEW.people : PAGE_SIZE })
        : null,
      want('albums')
        ? albumApi.publicList({
            keyword: query,
            page: listPage,
            size: all ? PREVIEW.albums : PAGE_SIZE,
            sort: 'MOST_LIKED',
          })
        : null,
      want('teams') ? teamApi.list() : null,
      want('topics')
        ? forumApi.threads({ keyword: query, page: listPage, size: all ? PREVIEW.topics : PAGE_SIZE })
        : null,
      // Luôn lấy tối đa COMPOSER_LIMIT để số nhạc sĩ ở cột lọc đúng, chỉ cắt bớt khi hiển thị
      want('composers') ? composerApi.list({ keyword: query, limit: COMPOSER_LIMIT }) : null,
      want('genres') ? searchGenres(query, all) : null,
    ]).then(([own, pub, people, albums, teams, topics, composers, genres]) => {
      if (cancelled) return;
      const ok = <T,>(r: PromiseSettledResult<{ data: { result: T } } | null>) =>
        r.status === 'fulfilled' && r.value ? r.value.data.result : null;
      const needle = fold(query);
      const ownPage = ok<PageResult<ScoreSummary>>(own);
      const pubPage = want('scores') ? (ok<PageResult<ScoreSummary>>(pub) ?? emptyPage<ScoreSummary>()) : null;
      const peoplePage = want('people') ? (ok<PageResult<PublicMember>>(people) ?? emptyPage<PublicMember>()) : null;
      const albumPage = want('albums') ? (ok<PageResult<Album>>(albums) ?? emptyPage<Album>()) : null;
      const topicPage = want('topics') ? (ok<PageResult<ForumThread>>(topics) ?? emptyPage<ForumThread>()) : null;
      const composerList = ok<Composer[]>(composers) ?? [];
      const genreResult = genres.status === 'fulfilled' && genres.value ? genres.value : { items: [], total: 0 };
      const teamList = (ok<Team[]>(teams) ?? []).filter((team) =>
        fold(`${team.name} ${team.description ?? ''}`).includes(needle),
      );
      const values: Counts = {};
      if (pubPage) {
        const privateMine = (ownPage?.content ?? []).filter((s) => s.visibility !== 'PUBLIC').length;
        values.scores = pubPage.totalElements + privateMine;
      }
      if (want('genres')) values.genres = genreResult.total;
      if (want('composers')) values.composers = composerList.length;
      if (peoplePage) values.people = peoplePage.totalElements;
      if (want('teams')) values.teams = teamList.length;
      if (albumPage) values.albums = albumPage.totalElements;
      if (topicPage) values.topics = topicPage.totalElements;
      setCounted((prev) => ({ query, values: { ...(prev.query === query ? prev.values : {}), ...values } }));
      setResult({
        key: requestKey,
        data: {
          mine: ownPage?.content ?? [],
          publicScores: pubPage,
          people: peoplePage,
          albums: albumPage,
          composers: composerList,
          genres: genreResult.items,
          topics: topicPage,
          teams: teamList,
        },
      });
    });
    return () => {
      cancelled = true;
    };
  }, [page, query, requestKey, scope, sort]);

  const update = (next: { q?: string; type?: SearchScope; page?: number; sort?: ScoreSort }) => {
    const p = new URLSearchParams(params);
    if (next.sort !== undefined) {
      if (next.sort === 'BEST') p.delete('sort');
      else p.set('sort', next.sort);
    }
    if (next.q !== undefined) p.set('q', next.q);
    if (next.type !== undefined) {
      if (next.type === 'all') p.delete('type');
      else p.set('type', next.type);
    }
    if (next.page) p.set('page', String(next.page));
    else p.delete('page');
    setParams(p);
    window.scrollTo({ top: 0 });
  };

  const searchEverywhere = scope === 'all' ? undefined : () => update({ type: 'all' });
  return (
    <div className="sc-page">
      <main className="sc-container">
        <div className="sx-layout">
          <aside className="sx-side" aria-label={t('search.results.title')}>
            <h1 className="sx-side__title">{t('search.results.title')}</h1>
            <nav className="sx-filters" aria-label={t('search.results.filters')}>
              {SEARCH_SCOPES.map((s) => {
                const count = s.id === 'all' ? undefined : counts[s.id];
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={`sx-filter${scope === s.id ? ' is-active' : ''}`}
                    aria-current={scope === s.id ? 'page' : undefined}
                    onClick={() => update({ type: s.id })}
                  >
                    <span className="sx-filter__icon" aria-hidden="true">
                      <Icon name={s.icon} size={18} />
                    </span>
                    <span className="sx-filter__label">{s.label}</span>
                    {count !== undefined && (
                      <span className={`sx-filter__count${count === 0 ? ' is-zero' : ''}`}>
                        {count > COUNT_CAP ? `${COUNT_CAP}+` : count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </aside>

          <SearchEverywhere.Provider value={searchEverywhere}>
            <section className="sx-main" aria-busy={!!query && !data}>
              <div className="sx-main__inner">
                {!query && (
                  <Empty icon="search" title={t('search.results.startTitle')} text={t('search.results.startHint')} />
                )}
                {query && !data && <div className="sx-skeleton" aria-hidden="true" />}
                {query && data && scope === 'all' && (
                  <AllResults data={data} query={query} onSeeAll={(type) => update({ type })} />
                )}
                {query && data && scope === 'scores' && (
                  <ScoreResults
                    data={data}
                    sort={sort}
                    onSort={(next) => update({ sort: next })}
                    onPage={(p) => update({ page: p })}
                  />
                )}
                {query && data && scope === 'people' && data.people && (
                  <Paged page={data.people} onPage={(p) => update({ page: p })} empty={t('search.results.emptyPeople')}>
                    <PeopleList people={data.people.content} query={query} />
                  </Paged>
                )}
                {query && data && scope === 'teams' && <TeamList teams={data.teams} query={query} />}
                {query && data && scope === 'composers' && <ComposerList composers={data.composers} query={query} />}
                {query && data && scope === 'genres' && <GenreResults genres={data.genres} />}
                {query && data && scope === 'topics' && data.topics && (
                  <Paged page={data.topics} onPage={(p) => update({ page: p })} empty={t('search.results.emptyTopics')}>
                    <TopicList topics={data.topics.content} query={query} />
                  </Paged>
                )}
                {query && data && scope === 'albums' && data.albums && (
                  <Paged page={data.albums} onPage={(p) => update({ page: p })} empty={t('search.results.emptyAlbums')}>
                    <div className="pa-grid">
                      {data.albums.content.map((a) => (
                        <PublicAlbumCard key={a.id} album={a} />
                      ))}
                    </div>
                  </Paged>
                )}
              </div>
            </section>
          </SearchEverywhere.Provider>
        </div>
      </main>
    </div>
  );
}

function AllResults({ data, query, onSeeAll }: { data: Data; query: string; onSeeAll: (type: SearchScope) => void }) {
  const ownIds = new Set(data.mine.map((s) => s.id));
  const scores = [...data.mine, ...(data.publicScores?.content ?? []).filter((s) => !ownIds.has(s.id))].slice(
    0,
    PREVIEW.scores,
  );
  const people = data.people?.content ?? [];
  const albums = data.albums?.content ?? [];
  const teams = data.teams.slice(0, PREVIEW.teams);
  const topics = data.topics?.content ?? [];
  const composers = data.composers.slice(0, PREVIEW.composers);
  const genres = data.genres;
  if (
    !scores.length &&
    !people.length &&
    !albums.length &&
    !teams.length &&
    !topics.length &&
    !composers.length &&
    !genres.length
  ) {
    return <Empty icon="search" title={t('search.results.emptyTitle')} text={t('search.results.emptyHint')} />;
  }
  return (
    <>
      {genres.length > 0 && <GenreResults genres={genres} />}
      {composers.length > 0 && (
        <Section icon="star" title={t('search.scopes.composers')} onSeeAll={() => onSeeAll('composers')}>
          <ComposerList composers={composers} query={query} />
        </Section>
      )}
      {people.length > 0 && (
        <Section icon="user" title={t('search.scopes.people')} onSeeAll={() => onSeeAll('people')}>
          <PeopleList people={people} query={query} />
        </Section>
      )}
      {scores.length > 0 && (
        <Section icon="music" title={t('search.scopes.scores')} onSeeAll={() => onSeeAll('scores')}>
          <ScoreGrid scores={scores} />
        </Section>
      )}
      {albums.length > 0 && (
        <Section icon="layers" title={t('search.scopes.albums')} onSeeAll={() => onSeeAll('albums')}>
          <div className="pa-grid">
            {albums.map((a) => (
              <PublicAlbumCard key={a.id} album={a} />
            ))}
          </div>
        </Section>
      )}
      {topics.length > 0 && (
        <Section icon="inbox" title={t('search.scopes.topics')} onSeeAll={() => onSeeAll('topics')}>
          <TopicList topics={topics} query={query} />
        </Section>
      )}
      {teams.length > 0 && (
        <Section icon="users" title={t('search.scopes.teams')} onSeeAll={() => onSeeAll('teams')}>
          <TeamList teams={teams} query={query} />
        </Section>
      )}
    </>
  );
}

function ScoreResults({
  data,
  sort,
  onSort,
  onPage,
}: {
  data: Data;
  sort: ScoreSort;
  onSort: (sort: ScoreSort) => void;
  onPage: (page: number) => void;
}) {
  const pub = data.publicScores ?? emptyPage<ScoreSummary>();
  const ownIds = new Set(data.mine.map((s) => s.id));
  const publicOnly = pub.content.filter((s) => !ownIds.has(s.id));
  if (!data.mine.length && !pub.content.length) {
    return <Empty icon="music" title={t('search.results.emptyTitle')} text={t('search.results.emptyScores')} />;
  }
  return (
    <>
      <div className="sx-sortbar">
        <label className="sx-sortbar__field">
          <span>{t('search.results.sortBy')}</span>
          <select className="sc-input" value={sort} onChange={(e) => onSort(e.target.value as ScoreSort)}>
            {SCORE_SORTS.map((s) => (
              <option key={s} value={s}>
                {t(`search.results.sort.${s}`)}
              </option>
            ))}
          </select>
        </label>
        <InfoHint text={t(`search.results.sortHint.${sort}`)} />
      </div>
      {data.mine.length > 0 && pub.pageNumber === 0 && (
        <Section icon="user" title={t('search.results.myScores')}>
          <ScoreGrid scores={data.mine} owned />
        </Section>
      )}
      {pub.content.length > 0 && (
        <Section icon="globe" title={t('search.results.publicScores', { count: pub.totalElements })}>
          <ScoreGrid scores={publicOnly} showTip />
          <Pagination
            page={pub.pageNumber}
            totalPages={pub.totalPages}
            totalElements={pub.totalElements}
            onChange={onPage}
          />
        </Section>
      )}
    </>
  );
}

function Section({
  title,
  icon,
  onSeeAll,
  children,
}: {
  title: string;
  icon: IconName;
  onSeeAll?: () => void;
  children: ReactNode;
}) {
  return (
    <section className="sx-section">
      <div className="sx-section__head">
        <h2>
          <span className="sx-section__icon" aria-hidden="true">
            <Icon name={icon} size={16} />
          </span>
          {title}
        </h2>
        {onSeeAll && (
          <button type="button" className="sx-section__more" onClick={onSeeAll}>
            {t('search.results.seeAll')}
            <Icon name="chevronRight" size={16} />
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

function Paged<T>({
  page,
  onPage,
  empty,
  children,
}: {
  page: PageResult<T>;
  onPage: (page: number) => void;
  empty: string;
  children: ReactNode;
}) {
  if (page.content.length === 0) return <Empty icon="search" title={t('search.results.emptyTitle')} text={empty} />;
  return (
    <>
      {children}
      <Pagination
        page={page.pageNumber}
        totalPages={page.totalPages}
        totalElements={page.totalElements}
        onChange={onPage}
      />
    </>
  );
}

function PeopleList({ people, query }: { people: PublicMember[]; query: string }) {
  return (
    <ul className="sx-cards">
      {people.map((p) => (
        <li key={p.id}>
          <Link to={`/u/${p.id}`} className="sx-card">
            <MemberAvatar member={p} />
            <span className="sx-card__main">
              <span className="sx-card__title">
                <Highlight text={p.fullName} query={query} />
              </span>
              <span className="sx-card__sub">
                {t('search.people.counts', { scores: p.publicScoreCount, albums: p.publicAlbumCount })}
              </span>
              {(p.contributionPoints ?? 0) > 0 && (
                <span className="sx-card__badge">
                  <Icon name="star" size={13} />
                  {t('search.people.contribution', { points: p.contributionPoints ?? 0 })}
                </span>
              )}
            </span>
            <span className="sx-card__go" aria-hidden="true">
              <Icon name="chevronRight" size={18} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function TeamList({ teams, query }: { teams: Team[]; query: string }) {
  if (teams.length === 0) {
    return <Empty icon="users" title={t('search.results.emptyTitle')} text={t('search.results.emptyTeams')} />;
  }
  return (
    <ul className="sx-cards">
      {teams.map((team) => (
        <li key={team.id}>
          <Link to={`/teams/${team.id}`} className="sx-card">
            <span className="sx-avatar sx-avatar--md sx-avatar--team" aria-hidden="true">
              <Icon name="users" size={20} />
            </span>
            <span className="sx-card__main">
              <span className="sx-card__title">
                <Highlight text={team.name} query={query} />
              </span>
              <span className="sx-card__sub">
                {[t('search.teams.members', { count: team.memberCount }), team.description].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="sx-card__go" aria-hidden="true">
              <Icon name="chevronRight" size={18} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Bỏ ký hiệu markdown (**đậm**, _nghiêng_, `mã`, #, >) khỏi đoạn trích để chỉ còn chữ. */
const plainText = (text: string) =>
  text
    .replace(/[*_`#>~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Chủ đề trên Diễn đàn: tiêu đề, chuyên mục, người viết, số trả lời và đoạn trích. */
function TopicList({ topics, query }: { topics: ForumThread[]; query: string }) {
  return (
    <ul className="sx-list">
      {topics.map((topic) => (
        <li key={topic.id}>
          <Link to={`/forum/threads/${topic.id}`} className="sx-row sx-row--topic">
            <span className="sx-avatar sx-avatar--md sx-avatar--team" aria-hidden="true">
              <Icon name="inbox" size={20} />
            </span>
            <span className="sx-row__main">
              <span className="sx-row__title">
                <Highlight text={topic.title} query={query} />
              </span>
              <span className="sx-row__sub">
                {[
                  topic.categoryName,
                  topic.author.fullName ?? t('search.topics.member'),
                  t('search.topics.replies', { count: topic.replyCount }),
                ].join(' · ')}
              </span>
              {topic.excerpt && <span className="sx-row__excerpt">{plainText(topic.excerpt)}</span>}
            </span>
            <Icon name="chevronRight" size={18} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Mỗi thể loại khớp: tên thể loại, vài bản nhạc công khai, "Xem tất cả" mở Khám phá đã lọc theo thể loại đó. */
function GenreResults({ genres }: { genres: GenreResult[] }) {
  const navigate = useNavigate();
  if (genres.length === 0) {
    return <Empty icon="tag" title={t('search.results.emptyTitle')} text={t('search.results.emptyGenres')} />;
  }
  return (
    <>
      {genres.map(({ tag, scores }) => (
        <Section
          key={tag.id}
          icon="tag"
          title={t('search.genres.title', { name: tag.name, count: scores.totalElements })}
          onSeeAll={() => navigate(`/explore?tag=${encodeURIComponent(tag.id)}`)}
        >
          {scores.content.length > 0 ? (
            <ScoreGrid scores={scores.content} />
          ) : (
            <p className="pl-liked__empty">{t('search.genres.noScores')}</p>
          )}
        </Section>
      ))}
    </>
  );
}

/** Nhạc sĩ: ảnh chân dung (hoặc chữ cái đầu), năm sinh – mất, quốc gia, số bản công khai; mở trang nhạc sĩ. */
function ComposerList({ composers, query }: { composers: Composer[]; query: string }) {
  if (composers.length === 0) {
    return <Empty icon="star" title={t('search.results.emptyTitle')} text={t('search.results.emptyComposers')} />;
  }
  return (
    <ul className="sx-cards">
      {composers.map((c) => (
        <li key={c.id}>
          <Link to={`/composers/${c.slug}`} className="sx-card">
            <ComposerAvatar composer={c} />
            <span className="sx-card__main">
              <span className="sx-card__title">
                <Highlight text={c.name} query={query} />
              </span>
              <span className="sx-card__sub">
                {[composerYears(c), t('search.composers.scores', { count: c.scoreCount })].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="sx-card__go" aria-hidden="true">
              <Icon name="chevronRight" size={18} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function ComposerAvatar({ composer }: { composer: Composer }) {
  const [broken, setBroken] = useState(false);
  if (composer.imageUrl && !broken) {
    return (
      <img
        className="sx-avatar sx-avatar--md sx-avatar--portrait"
        src={composer.imageUrl}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span className="sx-avatar sx-avatar--md sx-avatar--initial" aria-hidden="true">
      {composer.name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function Empty({ icon, title, text }: { icon: IconName; title: string; text: string }) {
  const searchEverywhere = useContext(SearchEverywhere);
  return (
    <div className="sx-empty">
      <span className="sx-empty__icon" aria-hidden="true">
        <Icon name={icon} size={28} />
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
      {searchEverywhere && (
        <button type="button" className="sc-btn" onClick={searchEverywhere}>
          <Icon name="search" size={16} />
          {t('search.results.searchAll')}
        </button>
      )}
    </div>
  );
}
