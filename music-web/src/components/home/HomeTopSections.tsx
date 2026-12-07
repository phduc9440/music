import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from '../../routes/transition-nav';
import { Icon } from '../ui';
import AlbumCover from '../scores/album/AlbumCover';
import AuthImage from '../scores/common/AuthImage';
import MemberAvatar from '../people/MemberAvatar';
import { API_BASE_URL, homeApi } from '../../services';
import type { Album, LeaderboardPeriod, PublicMember, ScoreSummary } from '../../types';
import { t } from '../../i18n/core';
import { getScorePath } from '../../utils/score';
import { isGuest } from '../../utils/session';
import './home-top.css';

/** Mỗi danh sách lấy 10 mục, chia hai cột dọc. */
const SHOWN = 10;
const PERIODS: LeaderboardPeriod[] = ['WEEK', 'MONTH', 'YEAR'];

/** Ảnh của bản nhạc trong bảng xếp hạng: khách dùng ảnh trang 1 công khai, người dùng dùng ảnh bìa/ảnh trang 1 như thư viện. */
const imageOf = (s: ScoreSummary) =>
  s.coverUrl ?? (isGuest() && s.thumbnailUrl ? `${API_BASE_URL}/public/scores/${s.id}/thumbnail` : s.thumbnailUrl);

/** Huy chương cho ba hạng đầu, các hạng sau chỉ là số thứ tự. */
function Rank({ n }: { n: number }) {
  return (
    <span className={`ht__rank${n <= 3 ? ` ht__rank--${n}` : ''}`} aria-label={t('home.top.rank', { n })}>
      {n}
    </span>
  );
}

/**
 * Tải một danh sách "Top" theo khoảng thời gian đang chọn. `items` là null khi đang tải (đổi khoảng thì về null ngay,
 * không hiện nhầm danh sách của khoảng cũ); lỗi tải coi như danh sách rỗng, không chặn trang chủ.
 */
function useTop<T>(
  load: (period: LeaderboardPeriod, limit: number) => Promise<{ data: { result: T[] } }>,
  limit: number,
) {
  const [period, setPeriod] = useState<LeaderboardPeriod>('MONTH');
  const [result, setResult] = useState<{ period: LeaderboardPeriod; items: T[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    load(period, limit)
      .then((res) => !cancelled && setResult({ period, items: res.data.result }))
      .catch(() => !cancelled && setResult({ period, items: [] }));
    return () => {
      cancelled = true;
    };
  }, [limit, load, period]);

  // Đổi Tuần/Tháng/Năm: giữ danh sách cũ (làm mờ) tới khi có dữ liệu mới, không thay bằng khung chờ để trang không co giãn và trôi vị trí cuộn
  return { period, setPeriod, items: result?.items ?? null, loading: result?.period !== period };
}

/** Chọn tuần / tháng / năm cho danh sách ngay trong phần, kéo tới đâu chọn ở đó. */
function PeriodTabs({ value, onChange }: { value: LeaderboardPeriod; onChange: (p: LeaderboardPeriod) => void }) {
  return (
    <div className="ht__tabs" role="tablist" aria-label={t('home.top.periodLabel')}>
      {PERIODS.map((p) => (
        <button
          key={p}
          type="button"
          role="tab"
          aria-selected={value === p}
          className={`ht__tab${value === p ? ' is-active' : ''}`}
          onClick={() => onChange(p)}
        >
          {t(`home.top.period.${p}`)}
        </button>
      ))}
    </div>
  );
}

/** Khung chung của một danh sách: tab khoảng thời gian, khung chờ, "chưa có dữ liệu", danh sách và nút Xem thêm. */
function TopBlock<T>({
  top,
  render,
  viewAll,
}: {
  top: { period: LeaderboardPeriod; setPeriod: (p: LeaderboardPeriod) => void; items: T[] | null; loading?: boolean };
  render: (item: T, index: number) => ReactNode;
  viewAll?: string;
}) {
  return (
    <div className="ht">
      <PeriodTabs value={top.period} onChange={top.setPeriod} />
      {top.items === null && <div className="ht__skeleton" aria-hidden="true" />}
      {top.items?.length === 0 && <p className="ht__empty">{t('home.top.empty')}</p>}
      {top.items && top.items.length > 0 && (
        <ol className={`ht__list${top.loading ? ' is-loading' : ''}`} aria-busy={top.loading}>
          {top.items.map(render)}
        </ol>
      )}
      {viewAll && (
        <Link to={viewAll} className="ht__all">
          {t('home.top.viewAll')}
          <Icon name="chevronRight" size={14} />
        </Link>
      )}
    </div>
  );
}

const loadScores = (period: LeaderboardPeriod, limit: number) => homeApi.topScores(period, limit);
const loadUsers = (period: LeaderboardPeriod, limit: number) => homeApi.topUsers(period, limit);
const loadAlbums = (period: LeaderboardPeriod, limit: number) => homeApi.topAlbums(period, limit);

function TopScores() {
  const top = useTop<ScoreSummary>(loadScores, SHOWN);
  const guest = isGuest();
  return (
    <TopBlock
      top={top}
      viewAll="/explore?sort=BEST"
      render={(s, i) => (
        <li key={s.id}>
          <Link to={guest ? `/s/${s.id}` : getScorePath(s.id, s.processingStatus)} className="ht__row">
            <Rank n={i + 1} />
            <span className="ht__thumb">
              <AuthImage src={imageOf(s)} alt="" className="ht__img" />
            </span>
            <span className="ht__main">
              <strong title={s.title}>{s.title}</strong>
              <span className="ht__sub">{[s.composer, s.ownerName].filter(Boolean).join(' · ')}</span>
            </span>
            <span className="ht__stats">
              <span title={t('home.top.views')}>
                <Icon name="eye" size={14} />
                {s.viewCount ?? 0}
              </span>
              {s.ratingAverage != null && (
                <span title={t('home.top.rating')}>
                  <Icon name="star" size={14} />
                  {s.ratingAverage}
                </span>
              )}
            </span>
          </Link>
        </li>
      )}
    />
  );
}

function TopUsers() {
  const top = useTop<PublicMember>(loadUsers, SHOWN);
  return (
    <TopBlock
      top={top}
      render={(u, i) => (
        <li key={u.id}>
          <Link to={`/u/${u.id}`} className="ht__row">
            <Rank n={i + 1} />
            <span className="ht__crowned">
              {i < 3 && (
                <span className={`ht__crown ht__crown--${i + 1}`} aria-hidden="true">
                  <Icon name={i === 0 ? 'crown' : 'medal'} size={i === 0 ? 26 : 22} />
                </span>
              )}
              <span className="ht__thumb ht__thumb--round">
                <MemberAvatar member={u} />
              </span>
            </span>
            <span className="ht__main">
              <strong title={u.fullName}>{u.fullName}</strong>
              <span className="ht__sub">
                {t('search.people.counts', { scores: u.publicScoreCount, albums: u.publicAlbumCount })}
              </span>
            </span>
            <span className="ht__points" title={t('home.top.pointsHint')} aria-label={t('home.top.pointsHint')}>
              <Icon name="star" size={14} />
              {u.contributionPoints ?? 0}
            </span>
          </Link>
        </li>
      )}
    />
  );
}

function TopAlbums() {
  const top = useTop<Album>(loadAlbums, SHOWN);
  return (
    <TopBlock
      top={top}
      viewAll="/explore/albums?sort=MOST_LIKED"
      render={(a, i) => (
        <li key={a.id}>
          <Link to={`/explore/albums/${a.id}`} className="ht__row">
            <Rank n={i + 1} />
            <span className="ht__thumb ht__thumb--cover">
              <AlbumCover name={a.name} coverUrls={a.coverUrls} size="md" />
            </span>
            <span className="ht__main">
              <strong title={a.name}>{a.name}</strong>
              <span className="ht__sub">
                {[a.ownerName, t('scores.albumPicker.itemCount', { count: a.scoreCount })].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="ht__points" title={t('home.top.likes')}>
              <Icon name="heart" size={14} />
              {a.likeCount ?? 0}
            </span>
          </Link>
        </li>
      )}
    />
  );
}

/** Một phần (một "màn") của trang chủ: tiêu đề giữa trang rồi tới danh sách; hai trang chủ dùng đúng một kiểu này. */
function TopSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} data-screen={title} className="ht-section scr">
      <h2 className="ht-section__title scr-title">{title}</h2>
      {children}
    </section>
  );
}

/**
 * "Top bản nhạc", "Top người đóng góp" và "Top album" ở trang chủ. Dùng chung cho khách và người đã đăng nhập (một nơi
 * duy nhất, hai trang chỉ việc đặt `<HomeTopSections />`): ba phần riêng, mỗi phần tự chọn Tuần / Tháng / Năm và hiện 10
 * mục chia hai cột. Bản nhạc xếp theo lượt xem trong khoảng (kèm điểm sao và đóng góp của người đăng), người xếp theo XP
 * kiếm được trong khoảng (không gồm tài khoản quản trị), album xếp theo lượt thích.
 */
export default function HomeTopSections() {
  return (
    <>
      <TopSection id="top-scores" title={t('home.top.scoresTitle')}>
        <TopScores />
      </TopSection>
      <TopSection id="top-users" title={t('home.top.usersTitle')}>
        <TopUsers />
      </TopSection>
      <TopSection id="top-albums" title={t('home.top.albumsTitle')}>
        <TopAlbums />
      </TopSection>
    </>
  );
}
