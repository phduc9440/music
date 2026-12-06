import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import Modal from '../../../components/scores/common/Modal';
import AlbumFormModal from '../../../components/scores/album/AlbumFormModal';
import { albumApi } from '../../../services';
import { getErrorMessage } from '../../../utils/score';
import type { Album } from '../../../types';
import Icon from '../../../components/ui/Icon';
import { Link } from '../../../routes/transition-nav';
import '../../../components/scores/scores.css';
import './albums.css';
import AlbumCover from '../../../components/scores/album/AlbumCover';
import VisibilityBadge from '../../../components/scores/common/VisibilityBadge';
import PublicAlbumCard from '../../../components/scores/album/PublicAlbumCard';
import { t } from '../../../i18n/core';
import Rich from '../../../i18n/Rich';

/** Trang /albums: tạo, sửa, xóa album luyện tập (bấm Mở để quản lý bài trong album, mục 3.10). */
export default function Albums() {
  const [items, setItems] = useState<Album[] | null>(null);
  const [editing, setEditing] = useState<Album | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Album | null>(null);
  const [busy, setBusy] = useState(false);
  const [liked, setLiked] = useState<Album[] | null>(null);

  const load = useCallback(() => {
    albumApi
      .list()
      .then((res) => setItems(res.data.result))
      .catch(() => toast.error(t('albums.loadFailed')));
  }, []);

  useEffect(load, [load]);

  useEffect(() => {
    let cancelled = false;
    albumApi
      .liked()
      .then((res) => !cancelled && setLiked(res.data.result))
      .catch(() => !cancelled && setLiked([]));
    return () => {
      cancelled = true;
    };
  }, []);

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await albumApi.remove(deleting.id);
      toast.success(t('albums.deleted'));
      setDeleting(null);
      load();
    } catch (err) {
      toast.error(getErrorMessage(err, t('albums.deleteFailed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sc-page">
      <main className="sc-container">
        <header className="sc-lib-head">
          <div>
            <h1>{t('albums.title')}</h1>
            <p>{items ? t('albums.count', { count: items.length }) : t('albums.subtitle')}</p>
          </div>
          <button className="sc-btn sc-btn--primary" onClick={() => setEditing('new')}>
            {t('albums.create')}
          </button>
        </header>

        {items && items.length === 0 && (
          <div className="pl-empty">
            <span className="pl-cover pl-cover--lg" style={{ ['--pl-hue' as string]: 30 }} aria-hidden="true">
              <Icon name="music" size={36} />
            </span>
            <h3>{t('albums.emptyTitle')}</h3>
            <p>{t('albums.emptyHint')}</p>
            <button className="sc-btn sc-btn--primary" onClick={() => setEditing('new')}>
              {t('albums.create')}
            </button>
          </div>
        )}

        {items && items.length > 0 && (
          <div className="pl-grid">
            {items.map((p) => (
              <article key={p.id} className="pl-card">
                <div className="pl-card__top">
                  <AlbumCover name={p.name} coverUrls={p.coverUrls} />
                  <div className="pl-card__body">
                    <h3 className="pl-card__title">
                      <Link to={`/albums/${p.id}`} className="pl-card__link" title={t('albums.openAlbum')}>
                        {p.name}
                      </Link>
                    </h3>
                    <p className={`pl-card__desc${p.description ? '' : ' pl-card__desc--empty'}`}>
                      {p.description || t('albums.noDescription')}
                    </p>
                  </div>
                </div>
                <div className="pl-card__foot">
                  <span className="pl-card__info">
                    <span className="pl-count">{t('scores.albumPicker.itemCount', { count: p.scoreCount })}</span>
                    {p.visibility && <VisibilityBadge value={p.visibility} />}
                  </span>
                  <div className="pl-actions">
                    <button
                      type="button"
                      className="pl-icon-btn"
                      title={t('albums.edit')}
                      aria-label={`${t('albums.edit')}: ${p.name}`}
                      onClick={() => setEditing(p)}
                    >
                      <Icon name="edit" />
                    </button>
                    <button
                      type="button"
                      className="pl-icon-btn pl-icon-btn--danger"
                      title={t('common.delete')}
                      aria-label={`${t('common.delete')}: ${p.name}`}
                      onClick={() => setDeleting(p)}
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                </div>
              </article>
            ))}
            <button type="button" className="pl-new" onClick={() => setEditing('new')}>
              <Icon name="plus" size={22} />
              {t('albums.new')}
            </button>
          </div>
        )}

        <section className="pl-liked" aria-labelledby="pl-liked-title">
          <div className="pl-liked__head">
            <h2 id="pl-liked-title">
              <Icon name="heart" size={20} />
              {t('albums.like.sectionTitle')}
            </h2>
            {liked && liked.length > 0 && <span className="pl-count">{liked.length}</span>}
          </div>
          {liked && liked.length === 0 && (
            <p className="pl-liked__empty">
              {t('albums.like.sectionEmpty')}{' '}
              <Link to="/explore/albums">{t('albums.like.browse')}</Link>
            </p>
          )}
          {liked && liked.length > 0 && (
            <div className="pa-grid">
              {liked.map((a) => (
                <PublicAlbumCard
                  key={a.id}
                  album={a}
                  onLikeChange={(isLiked) => {
                    if (!isLiked) setLiked((list) => (list ?? []).filter((x) => x.id !== a.id));
                  }}
                />
              ))}
            </div>
          )}
        </section>
      </main>

      {editing && (
        <AlbumFormModal
          album={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}

      {deleting && (
        <Modal title={t('albums.deleteTitle')} onClose={() => setDeleting(null)}>
          <p className="sc-delete__text">
            <Rich text={t('albums.deleteText', { name: deleting.name })} />
          </p>
          <div className="sc-modal__actions">
            <button className="sc-btn" onClick={() => setDeleting(null)} disabled={busy}>
              {t('common.cancel')}
            </button>
            <button className="sc-btn sc-btn--danger-solid" onClick={confirmDelete} disabled={busy}>
              {busy ? t('scores.trash.deleting') : t('common.delete')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
