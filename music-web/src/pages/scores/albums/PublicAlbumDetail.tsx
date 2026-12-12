import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import AlbumCover from '../../../components/scores/album/AlbumCover';
import AlbumLikeButton from '../../../components/scores/album/AlbumLikeButton';
import { BackLink, Icon } from '../../../components/ui';
import { albumApi, API_BASE_URL } from '../../../services';
import type { Album, AlbumItem } from '../../../types';
import { Link } from '../../../routes/transition-nav';
import { useNavigate } from '../../../routes/useTransitionNavigate';
import { DIFFICULTY_LABELS, formatRelative } from '../../../utils/score';
import { isGuest } from '../../../utils/session';
import { t } from '../../../i18n/core';
import '../../../components/scores/scores.css';
import './albums.css';

/** Trang một album công khai (/explore/albums/:id): chỉ liệt kê các bài đã công khai, theo thứ tự của chủ album. */
export default function PublicAlbumDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  // Kết quả gắn với id đã tải: chuyển sang album khác thì tự về trạng thái đang tải
  const [loaded, setLoaded] = useState<{ id: string; album: Album | null; items: AlbumItem[] | null } | null>(null);
  const current = loaded?.id === id ? loaded : null;
  const album = current?.album ?? null;
  const items = current?.items ?? null;
  const missing = !!current && !current.album;

  useEffect(() => {
    let cancelled = false;
    Promise.all([albumApi.publicGet(id), albumApi.publicItems(id)])
      .then(([a, i]) => !cancelled && setLoaded({ id, album: a.data.result, items: i.data.result }))
      .catch(() => !cancelled && setLoaded({ id, album: null, items: null }));
    return () => {
      cancelled = true;
    };
  }, [id]);

  const scorePath = (scoreId: string) => (isGuest() ? `/s/${scoreId}` : `/scores/${scoreId}`);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/explore/albums/${id}`);
      toast.success(t('albums.explore.linkCopied'));
    } catch {
      toast.error(t('albums.explore.linkCopyFailed'));
    }
  };

  if (missing) {
    return (
      <div className="sc-page">
        <main className="sc-container">
          <div className="sc-empty">
            <h3>{t('albums.explore.notFoundTitle')}</h3>
            <p>{t('albums.explore.notFoundText')}</p>
            <Link to="/explore/albums" className="sc-btn">
              {t('albums.explore.backToExplore')}
            </Link>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="sc-page">
      <div className="sc-backbar">
        <BackLink label={t('albums.explore.backToExplore')} to="/explore/albums" />
      </div>
      <main className="sc-container">
        <header className="pa-hero" aria-busy={!album}>
          {album ? (
            <>
              <AlbumCover name={album.name} coverUrls={album.coverUrls} size="hero" />
              <div className="pa-hero__body">
                <span className="pa-hero__kicker">
                  <Icon name="globe" size={14} />
                  {t('albums.explore.kicker')}
                </span>
                <h1>{album.name}</h1>
                <p className="pa-hero__meta">
                  {album.ownerName && (
                    <span>
                      <Icon name="user" size={14} />
                      {album.ownerName}
                    </span>
                  )}
                  <span>
                    <Icon name="music" size={14} />
                    {t('scores.albumPicker.itemCount', { count: album.scoreCount })}
                  </span>
                  {album.updatedAt && (
                    <span>{t('albums.explore.updated', { time: formatRelative(album.updatedAt) })}</span>
                  )}
                </p>
                {album.description && <p className="pa-hero__desc">{album.description}</p>}
                <div className="pa-hero__actions">
                  {items && items.length > 0 && (
                    <button
                      type="button"
                      className="sc-btn sc-btn--primary"
                      onClick={() => navigate(scorePath(items[0].scoreId))}
                    >
                      <Icon name="play" size={16} />
                      {t('albums.explore.openFirst')}
                    </button>
                  )}
                  <AlbumLikeButton
                    albumId={album.id}
                    albumName={album.name}
                    liked={!!album.likedByMe}
                    count={album.likeCount ?? 0}
                    variant="pill"
                  />
                  <button type="button" className="sc-btn" onClick={copyLink}>
                    <Icon name="link" size={16} />
                    {t('albums.explore.copyLink')}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="pa-hero__skeleton" aria-hidden="true" />
          )}
        </header>

        <section className="pa-tracks" aria-label={t('albums.explore.tracksLabel')}>
          {items?.map((item, index) => (
            <Link key={item.scoreId} to={scorePath(item.scoreId)} className="pa-track">
              <span className="pa-track__no">{index + 1}</span>
              <TrackThumb item={item} />
              <span className="pa-track__main">
                <span className="pa-track__title">{item.title}</span>
                <span className="pa-track__sub">{item.composer || t('albums.explore.unknownComposer')}</span>
              </span>
              {item.difficulty && <span className="pa-track__tag">{DIFFICULTY_LABELS[item.difficulty]}</span>}
              {item.measureCount ? (
                <span className="pa-track__measures">{t('albums.explore.measures', { count: item.measureCount })}</span>
              ) : null}
              <Icon name="chevronRight" size={18} />
            </Link>
          ))}
        </section>
      </main>
    </div>
  );
}

/** Ảnh nhỏ của bài; không có ảnh thì ô nốt nhạc. */
function TrackThumb({ item }: { item: AlbumItem }) {
  const [broken, setBroken] = useState(false);
  const src = item.coverUrl?.startsWith('/api/') ? API_BASE_URL + item.coverUrl.slice('/api'.length) : item.coverUrl;
  if (!src || broken) {
    return (
      <span className="pa-track__thumb pa-track__thumb--empty" aria-hidden="true">
        <Icon name="music" size={18} />
      </span>
    );
  }
  return <img className="pa-track__thumb" src={src} alt="" loading="lazy" onError={() => setBroken(true)} />;
}
