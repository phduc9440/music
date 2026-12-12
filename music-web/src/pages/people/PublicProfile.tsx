import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Pagination from '../../components/scores/common/Pagination';
import ScoreGrid from '../../components/scores/library/ScoreGrid';
import PublicAlbumCard from '../../components/scores/album/PublicAlbumCard';
import MemberAvatar from '../../components/people/MemberAvatar';
import { BackLink, Icon } from '../../components/ui';
import type { IconName } from '../../components/ui';
import { memberApi } from '../../services';
import type { PageResult, PublicProfile as Profile, ScoreSummary } from '../../types';
import { t } from '../../i18n/core';
import '../../components/scores/scores.css';
import '../scores/albums/albums.css';
import '../search/search.css';

const PAGE_SIZE = 12;

/** Hồ sơ công khai /u/:id (mở từ "Mọi người" ở ô tìm kiếm): album công khai và bản nhạc công khai của người đó. */
export default function PublicProfile() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const page = Math.max(0, Number(params.get('page')) || 0);
  const [profile, setProfile] = useState<{ id: string; data: Profile | null } | null>(null);
  const [scores, setScores] = useState<{ key: string; data: PageResult<ScoreSummary> } | null>(null);
  const current = profile?.id === id ? profile : null;
  const scoreKey = `${id}|${page}`;
  const scorePage = scores?.key === scoreKey ? scores.data : null;

  useEffect(() => {
    let cancelled = false;
    memberApi
      .profile(id)
      .then((res) => !cancelled && setProfile({ id, data: res.data.result }))
      .catch(() => !cancelled && setProfile({ id, data: null }));
    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    memberApi
      .scores(id, { page, size: PAGE_SIZE })
      .then((res) => !cancelled && setScores({ key: scoreKey, data: res.data.result }))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [id, page, scoreKey]);

  if (current && !current.data) {
    return (
      <div className="sc-page">
        <main className="sc-container">
          <div className="sc-empty">
            <h3>{t('search.profile.notFoundTitle')}</h3>
            <p>{t('search.profile.notFoundText')}</p>
          </div>
        </main>
      </div>
    );
  }

  const member = current?.data?.member;
  const albums = current?.data?.albums ?? [];
  const tabParam = params.get('tab');
  const tab: ProfileTab = tabParam === 'albums' || tabParam === 'about' ? tabParam : 'scores';
  const switchTab = (next: ProfileTab) => {
    const q = new URLSearchParams();
    if (next !== 'scores') q.set('tab', next);
    setParams(q, { replace: true });
  };
  const joined = member?.joinedAt
    ? new Date(member.joinedAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    : '';
  const scoreCount = member?.publicScoreCount ?? 0;

  return (
    <div className="sc-page">
      <div className="sc-backbar">
        <BackLink label={t('search.profile.back')} onClick={() => navigate(-1)} />
      </div>
      <main className="sc-container">
        <header className="pp-head" aria-busy={!member}>
          <div className="pp-cover" aria-hidden="true" />
          {member ? (
            <div className="pp-head__row">
              <MemberAvatar member={member} size="lg" />
              <div className="pp-head__id">
                <h1>{member.fullName}</h1>
                <p className="pp-head__meta">
                  <span>
                    <Icon name="music" size={15} />
                    {t('search.profile.scores', { count: scoreCount })}
                  </span>
                  <span>
                    <Icon name="layers" size={15} />
                    {t('search.profile.albums', { count: albums.length })}
                  </span>
                </p>
              </div>
            </div>
          ) : (
            <div className="pp-head__row pp-head__row--loading" aria-hidden="true">
              <span className="sx-skeleton pp-head__ghost" />
            </div>
          )}
          <nav className="pp-tabs" role="tablist" aria-label={t('search.profile.tabsLabel')}>
            {TABS.map(({ id, icon, label }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={`pp-tab${tab === id ? ' is-active' : ''}`}
                onClick={() => switchTab(id)}
              >
                <Icon name={icon} size={17} />
                {label}
                {id !== 'about' && (
                  <span className="pp-tab__count">{id === 'scores' ? scoreCount : albums.length}</span>
                )}
              </button>
            ))}
          </nav>
        </header>

        <div className="pp-layout">
          <section className="pp-content" role="tabpanel">
            {tab === 'about' && member && (
              <div className="pp-aboutpanel">
                <h2>{t('search.profile.about')}</h2>
                <dl className="pp-facts">
                  {joined && (
                    <div>
                      <dt>
                        <Icon name="calendar" size={18} />
                        {t('search.profile.joinedLabel')}
                      </dt>
                      <dd>{joined}</dd>
                    </div>
                  )}
                  <div>
                    <dt>
                      <Icon name="music" size={18} />
                      {t('search.profile.scoresLabel')}
                    </dt>
                    <dd>{scoreCount}</dd>
                  </div>
                  <div>
                    <dt>
                      <Icon name="layers" size={18} />
                      {t('search.profile.albumsLabel')}
                    </dt>
                    <dd>{albums.length}</dd>
                  </div>
                </dl>
                <div className="pp-aboutpanel__actions">
                  <button type="button" className="sc-btn" onClick={() => switchTab('scores')}>
                    <Icon name="music" size={16} />
                    {t('search.profile.seeScores')}
                  </button>
                  <button type="button" className="sc-btn" onClick={() => switchTab('albums')}>
                    <Icon name="layers" size={16} />
                    {t('search.profile.seeAlbums')}
                  </button>
                </div>
              </div>
            )}
            {tab === 'albums' && (
              <>
                {member && albums.length === 0 && (
                  <ProfileEmpty
                    icon="layers"
                    title={t('search.profile.albumsTitle')}
                    text={t('search.profile.noAlbums')}
                  />
                )}
                {albums.length > 0 && (
                  <div className="pa-grid">
                    {albums.map((a) => (
                      <PublicAlbumCard key={a.id} album={a} />
                    ))}
                  </div>
                )}
              </>
            )}
            {tab === 'scores' && (
              <>
                {scorePage && scorePage.content.length === 0 && (
                  <ProfileEmpty
                    icon="music"
                    title={t('search.profile.scoresTitle')}
                    text={t('search.profile.noScores')}
                  />
                )}
                {scorePage && scorePage.content.length > 0 && (
                  <>
                    <ScoreGrid scores={scorePage.content} />
                    <Pagination
                      page={scorePage.pageNumber}
                      totalPages={scorePage.totalPages}
                      totalElements={scorePage.totalElements}
                      onChange={(p) => {
                        const next = new URLSearchParams(params);
                        if (p) next.set('page', String(p));
                        else next.delete('page');
                        setParams(next);
                      }}
                    />
                  </>
                )}
              </>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

type ProfileTab = 'scores' | 'albums' | 'about';

const TABS: { id: ProfileTab; icon: IconName; readonly label: string }[] = [
  {
    id: 'scores',
    icon: 'music',
    get label() {
      return t('search.profile.tabScores');
    },
  },
  {
    id: 'albums',
    icon: 'layers',
    get label() {
      return t('search.profile.tabAlbums');
    },
  },
  {
    id: 'about',
    icon: 'user',
    get label() {
      return t('search.profile.about');
    },
  },
];

function ProfileEmpty({ icon, title, text }: { icon: IconName; title: string; text: string }) {
  return (
    <div className="sx-empty">
      <span className="sx-empty__icon" aria-hidden="true">
        <Icon name={icon} size={28} />
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}
