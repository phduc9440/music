import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Pagination from '../../components/scores/common/Pagination';
import ScoreGrid from '../../components/scores/library/ScoreGrid';
import PublicAlbumCard from '../../components/scores/album/PublicAlbumCard';
import MemberAvatar from '../../components/people/MemberAvatar';
import { BackLink, Icon } from '../../components/ui';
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
  return (
    <div className="sc-page">
      <div className="sc-backbar">
        <BackLink label={t('search.profile.back')} onClick={() => navigate(-1)} />
      </div>
      <main className="sc-container">
        <header className="pp-hero" aria-busy={!member}>
          {member ? (
            <>
              <MemberAvatar member={member} size="lg" />
              <div className="pp-hero__body">
                <h1>{member.fullName}</h1>
                <p className="pp-hero__meta">
                  <span>
                    <Icon name="music" size={15} />
                    {t('search.profile.scores', { count: member.publicScoreCount })}
                  </span>
                  <span>
                    <Icon name="layers" size={15} />
                    {t('search.profile.albums', { count: albums.length })}
                  </span>
                  {member.joinedAt && (
                    <span>
                      <Icon name="calendar" size={15} />
                      {t('search.profile.joined', {
                        date: new Date(member.joinedAt).toLocaleDateString(undefined, {
                          month: 'long',
                          year: 'numeric',
                        }),
                      })}
                    </span>
                  )}
                </p>
              </div>
            </>
          ) : (
            <div className="sr-skeleton" aria-hidden="true" />
          )}
        </header>

        {albums.length > 0 && (
          <section className="sr-section">
            <div className="sr-section__head">
              <h2>{t('search.profile.albumsTitle')}</h2>
            </div>
            <div className="pa-grid">
              {albums.map((a) => (
                <PublicAlbumCard key={a.id} album={a} />
              ))}
            </div>
          </section>
        )}

        <section className="sr-section">
          <div className="sr-section__head">
            <h2>{t('search.profile.scoresTitle')}</h2>
          </div>
          {scorePage && scorePage.content.length === 0 && (
            <p className="pl-liked__empty">{t('search.profile.noScores')}</p>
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
        </section>
      </main>
    </div>
  );
}
