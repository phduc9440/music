import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import Pagination from '../../components/scores/common/Pagination';
import ScoreGrid from '../../components/scores/library/ScoreGrid';
import PublicAlbumCard from '../../components/scores/album/PublicAlbumCard';
import { Icon } from '../../components/ui';
import { albumApi, composerApi, forumApi, memberApi, scoreApi, tagApi, teamApi } from '../../services';
import type { Album, Composer, ForumThread, PageResult, PublicMember, ScoreSummary, Tag, Team } from '../../types';
import { Link } from '../../routes/transition-nav';
import { useNavigate } from '../../routes/useTransitionNavigate';
import MemberAvatar from '../../components/people/MemberAvatar';
import { t } from '../../i18n/core';
import { SEARCH_SCOPES, composerYears, fold, isSearchScope, saveRecentSearch } from './searchScopes';
import type { SearchScope } from './searchScopes';
import '../../components/scores/scores.css';
import '../scores/albums/albums.css';
import './search.css';

const PAGE_SIZE = 12;
const PREVIEW = { people: 4, scores: 6, albums: 4, teams: 4, topics: 4, composers: 4 };
const COMPOSER_LIMIT = 48;
/** Số thể loại khớp được hiện kèm bản nhạc ("Tất cả" ít hơn để trang không quá dài). */
const GENRE_LIMIT = { all: 2, genres: 4 };

interface GenreResult {
  tag: Tag;
  scores: PageResult<ScoreSummary>;
}

/** Thể loại có tên khớp từ khóa (không phân biệt dấu), mỗi thể loại kèm vài bản nhạc công khai mới nhất. */
async function searchGenres(query: string, all: boolean): Promise<GenreResult[]> {
  const needle = fold(query);
  const tags = (await tagApi.list()).data.result
    .filter((tag) => fold(tag.name).includes(needle))
    .slice(0, all ? GENRE_LIMIT.all : GENRE_LIMIT.genres);
  const pages = await Promise.all(
    tags.map((tag) => scoreApi.explore({ tagId: tag.id, size: all ? 3 : 6 }).then((r) => r.data.result)),
  );
  return tags.map((tag, i) => ({ tag, scores: pages[i] }));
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

const emptyPage = <T,>(): PageResult<T> => ({
  content: [],
  pageNumber: 0,
  pageSize: PAGE_SIZE,
  totalElements: 0,
  totalPages: 0,
});

/**
 * Trang kết quả tìm kiếm (/search?q=...&type=...): cột lọc bên trái như Facebook (Tất cả, Bản nhạc, Mọi người, Nhóm,
 * Album). "Tất cả" hiện vài kết quả mỗi loại kèm "Xem tất cả"; chọn một loại thì hiện đủ, có phân trang.
 */
export default function SearchResults() {
  const [params, setParams] = useSearchParams();
  const query = (params.get('q') ?? '').trim();
  const scope: SearchScope = isSearchScope(params.get('type')) ? (params.get('type') as SearchScope) : 'all';
  const page = Math.max(0, Number(params.get('page')) || 0);
  const [result, setResult] = useState<{ key: string; data: Data } | null>(null);
  const requestKey = `${scope}|${query}|${page}`;
  const data = result?.key === requestKey ? result.data : null;

  useEffect(() => {
    if (!query) return;
    let cancelled = false;
    const all = scope === 'all';
    const want = (s: SearchScope) => all || scope === s;
    const listPage = all ? 0 : page;
    Promise.allSettled([
      want('scores') ? scoreApi.list({ keyword: query, size: PREVIEW.scores }) : null,
      want('scores')
        ? scoreApi.explore({ keyword: query, page: listPage, size: all ? PREVIEW.scores : PAGE_SIZE })
        : null,
      want('people')
        ? memberApi.search({ keyword: query, page: listPage, size: all ? PREVIEW.people : PAGE_SIZE })
        : null,
      want('albums')
        ? albumApi.publicList({ keyword: query, page: listPage, size: all ? PREVIEW.albums : PAGE_SIZE })
        : null,
      want('teams') ? teamApi.list() : null,
      want('topics')
        ? forumApi.threads({ keyword: query, page: listPage, size: all ? PREVIEW.topics : PAGE_SIZE })
        : null,
      want('composers') ? composerApi.list({ keyword: query, limit: all ? PREVIEW.composers : COMPOSER_LIMIT }) : null,
      want('genres') ? searchGenres(query, all) : null,
    ]).then(([own, pub, people, albums, teams, topics, composers, genres]) => {
      if (cancelled) return;
      const ok = <T,>(r: PromiseSettledResult<{ data: { result: T } } | null>) =>
        r.status === 'fulfilled' && r.value ? r.value.data.result : null;
      const needle = fold(query);
      setResult({
        key: requestKey,
        data: {
          mine: ok<PageResult<ScoreSummary>>(own)?.content ?? [],
          publicScores: want('scores') ? (ok<PageResult<ScoreSummary>>(pub) ?? emptyPage()) : null,
          people: want('people') ? (ok<PageResult<PublicMember>>(people) ?? emptyPage()) : null,
          albums: want('albums') ? (ok<PageResult<Album>>(albums) ?? emptyPage()) : null,
          composers: ok<Composer[]>(composers) ?? [],
          genres: genres.status === 'fulfilled' && genres.value ? genres.value : [],
          topics: want('topics') ? (ok<PageResult<ForumThread>>(topics) ?? emptyPage()) : null,
          teams: (ok<Team[]>(teams) ?? []).filter((team) =>
            fold(`${team.name} ${team.description ?? ''}`).includes(needle),
          ),
        },
      });
    });
    return () => {
      cancelled = true;
    };
  }, [page, query, requestKey, scope]);

  const update = (next: { q?: string; type?: SearchScope; page?: number }) => {
    const p = new URLSearchParams(params);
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

  const submit = (value: string) => {
    const q = value.trim();
    if (!q) return;
    saveRecentSearch({ query: q, scope });
    update({ q });
  };

  return (
    <div className="sc-page">
      <main className="sc-container sr-layout">
        <aside className="sr-side" aria-label={t('search.results.filters')}>
          <h1 className="sr-side__title">{t('search.results.title')}</h1>
          <SidebarSearch key={query} initial={query} onSubmit={submit} />
          <p className="sr-side__label">{t('search.results.filters')}</p>
          <nav className="sr-filters">
            {SEARCH_SCOPES.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`sr-filter${scope === s.id ? ' is-active' : ''}`}
                aria-current={scope === s.id ? 'page' : undefined}
                onClick={() => update({ type: s.id })}
              >
                <span className="sr-filter__icon" aria-hidden="true">
                  <Icon name={s.icon} size={18} />
                </span>
                {s.label}
              </button>
            ))}
          </nav>
        </aside>

        <section className="sr-main" aria-busy={!!query && !data}>
          {!query && <Empty title={t('search.results.startTitle')} text={t('search.results.startHint')} />}
          {query && (
            <p className="sr-main__summary">
              {t('search.results.for', { query })}
              {scope !== 'all' && <span> · {SEARCH_SCOPES.find((s) => s.id === scope)?.label}</span>}
            </p>
          )}
          {query && !data && <div className="sr-skeleton" aria-hidden="true" />}
          {query && data && (scope === 'all' ? <AllResults data={data} onSeeAll={(type) => update({ type })} /> : null)}
          {query && data && scope === 'scores' && <ScoreResults data={data} onPage={(p) => update({ page: p })} />}
          {query && data && scope === 'people' && data.people && (
            <Paged page={data.people} onPage={(p) => update({ page: p })} empty={t('search.results.emptyPeople')}>
              <PeopleList people={data.people.content} />
            </Paged>
          )}
          {query && data && scope === 'teams' && <TeamList teams={data.teams} />}
          {query && data && scope === 'composers' && <ComposerList composers={data.composers} />}
          {query && data && scope === 'genres' && <GenreResults genres={data.genres} />}
          {query && data && scope === 'topics' && data.topics && (
            <Paged page={data.topics} onPage={(p) => update({ page: p })} empty={t('search.results.emptyTopics')}>
              <TopicList topics={data.topics.content} />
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
        </section>
      </main>
    </div>
  );
}

/** Ô tìm ở cột lọc; gắn key theo từ khóa trên URL nên tự đổi theo khi tìm từ hộp tìm trên thanh trên. */
function SidebarSearch({ initial, onSubmit }: { initial: string; onSubmit: (value: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <form
      className="sr-side__form"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(value);
      }}
    >
      <Icon name="search" size={16} />
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={t('search.results.placeholder')}
        aria-label={t('search.results.placeholder')}
      />
    </form>
  );
}

function AllResults({ data, onSeeAll }: { data: Data; onSeeAll: (type: SearchScope) => void }) {
  const ownIds = new Set(data.mine.map((s) => s.id));
  const scores = [...data.mine, ...(data.publicScores?.content ?? []).filter((s) => !ownIds.has(s.id))].slice(
    0,
    PREVIEW.scores,
  );
  const people = data.people?.content ?? [];
  const albums = data.albums?.content ?? [];
  const teams = data.teams.slice(0, PREVIEW.teams);
  const topics = data.topics?.content ?? [];
  const composers = data.composers;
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
    return <Empty title={t('search.results.emptyTitle')} text={t('search.results.emptyHint')} />;
  }
  return (
    <>
      {genres.length > 0 && <GenreResults genres={genres} />}
      {composers.length > 0 && (
        <Section title={t('search.scopes.composers')} onSeeAll={() => onSeeAll('composers')}>
          <ComposerList composers={composers} />
        </Section>
      )}
      {people.length > 0 && (
        <Section title={t('search.scopes.people')} onSeeAll={() => onSeeAll('people')}>
          <PeopleList people={people} />
        </Section>
      )}
      {scores.length > 0 && (
        <Section title={t('search.scopes.scores')} onSeeAll={() => onSeeAll('scores')}>
          <ScoreGrid scores={scores} />
        </Section>
      )}
      {albums.length > 0 && (
        <Section title={t('search.scopes.albums')} onSeeAll={() => onSeeAll('albums')}>
          <div className="pa-grid">
            {albums.map((a) => (
              <PublicAlbumCard key={a.id} album={a} />
            ))}
          </div>
        </Section>
      )}
      {topics.length > 0 && (
        <Section title={t('search.scopes.topics')} onSeeAll={() => onSeeAll('topics')}>
          <TopicList topics={topics} />
        </Section>
      )}
      {teams.length > 0 && (
        <Section title={t('search.scopes.teams')} onSeeAll={() => onSeeAll('teams')}>
          <TeamList teams={teams} />
        </Section>
      )}
    </>
  );
}

function ScoreResults({ data, onPage }: { data: Data; onPage: (page: number) => void }) {
  const pub = data.publicScores ?? emptyPage<ScoreSummary>();
  const ownIds = new Set(data.mine.map((s) => s.id));
  const publicOnly = pub.content.filter((s) => !ownIds.has(s.id));
  if (!data.mine.length && !pub.content.length) {
    return <Empty title={t('search.results.emptyTitle')} text={t('search.results.emptyScores')} />;
  }
  return (
    <>
      {data.mine.length > 0 && pub.pageNumber === 0 && (
        <Section title={t('search.results.myScores')}>
          <ScoreGrid scores={data.mine} owned />
        </Section>
      )}
      {pub.content.length > 0 && (
        <Section title={t('search.results.publicScores', { count: pub.totalElements })}>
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

function Section({ title, onSeeAll, children }: { title: string; onSeeAll?: () => void; children: ReactNode }) {
  return (
    <section className="sr-section">
      <div className="sr-section__head">
        <h2>{title}</h2>
        {onSeeAll && (
          <button type="button" className="sr-section__more" onClick={onSeeAll}>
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
  if (page.content.length === 0) return <Empty title={t('search.results.emptyTitle')} text={empty} />;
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

function PeopleList({ people }: { people: PublicMember[] }) {
  return (
    <ul className="sr-list">
      {people.map((p) => (
        <li key={p.id}>
          <Link to={`/u/${p.id}`} className="sr-row">
            <MemberAvatar member={p} />
            <span className="sr-row__main">
              <span className="sr-row__title">{p.fullName}</span>
              <span className="sr-row__sub">
                {t('search.people.counts', { scores: p.publicScoreCount, albums: p.publicAlbumCount })}
              </span>
            </span>
            <span className="sc-btn sc-btn--sm sr-row__action">{t('search.people.viewProfile')}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Nhạc sĩ: ảnh chân dung (hoặc chữ cái đầu), năm sinh – mất, quốc gia, số bản công khai; mở trang nhạc sĩ. */
/** Mỗi thể loại khớp: tên thể loại, vài bản nhạc công khai, "Xem tất cả" mở Khám phá đã lọc theo thể loại đó. */
function GenreResults({ genres }: { genres: GenreResult[] }) {
  const navigate = useNavigate();
  if (genres.length === 0)
    return <Empty title={t('search.results.emptyTitle')} text={t('search.results.emptyGenres')} />;
  return (
    <>
      {genres.map(({ tag, scores }) => (
        <Section
          key={tag.id}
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

function ComposerList({ composers }: { composers: Composer[] }) {
  if (composers.length === 0)
    return <Empty title={t('search.results.emptyTitle')} text={t('search.results.emptyComposers')} />;
  return (
    <ul className="sr-list">
      {composers.map((c) => (
        <li key={c.id}>
          <Link to={`/composers/${c.slug}`} className="sr-row">
            <ComposerAvatar composer={c} />
            <span className="sr-row__main">
              <span className="sr-row__title">{c.name}</span>
              <span className="sr-row__sub">
                {[composerYears(c), t('search.composers.scores', { count: c.scoreCount })].filter(Boolean).join(' · ')}
              </span>
            </span>
            <Icon name="chevronRight" size={18} />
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
        className="sr-avatar sr-avatar--md sr-avatar--portrait"
        src={composer.imageUrl}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span className="sr-avatar sr-avatar--md sr-avatar--initial" aria-hidden="true">
      {composer.name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function TeamList({ teams }: { teams: Team[] }) {
  if (teams.length === 0) return <Empty title={t('search.results.emptyTitle')} text={t('search.results.emptyTeams')} />;
  return (
    <ul className="sr-list">
      {teams.map((team) => (
        <li key={team.id}>
          <Link to={`/teams/${team.id}`} className="sr-row">
            <span className="sr-avatar sr-avatar--md sr-avatar--team" aria-hidden="true">
              <Icon name="users" size={20} />
            </span>
            <span className="sr-row__main">
              <span className="sr-row__title">{team.name}</span>
              <span className="sr-row__sub">
                {[t('search.teams.members', { count: team.memberCount }), team.description].filter(Boolean).join(' · ')}
              </span>
            </span>
            <Icon name="chevronRight" size={18} />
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
function TopicList({ topics }: { topics: ForumThread[] }) {
  return (
    <ul className="sr-list">
      {topics.map((topic) => (
        <li key={topic.id}>
          <Link to={`/forum/threads/${topic.id}`} className="sr-row sr-row--topic">
            <span className="sr-avatar sr-avatar--md sr-avatar--team" aria-hidden="true">
              <Icon name="inbox" size={20} />
            </span>
            <span className="sr-row__main">
              <span className="sr-row__title">{topic.title}</span>
              <span className="sr-row__sub">
                {[
                  topic.categoryName,
                  topic.author.fullName ?? t('search.topics.member'),
                  t('search.topics.replies', { count: topic.replyCount }),
                ].join(' · ')}
              </span>
              {topic.excerpt && <span className="sr-row__excerpt">{plainText(topic.excerpt)}</span>}
            </span>
            <Icon name="chevronRight" size={18} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="sc-empty">
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}
