import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { useNavigate } from '../../../routes/useTransitionNavigate';
import { toast } from 'react-toastify';
import Modal from '../../../components/scores/common/Modal';
import AlbumFormModal from '../../../components/scores/album/AlbumFormModal';
import Rich from '../../../i18n/Rich';
import { albumApi, scoreApi } from '../../../services';
import { getErrorMessage } from '../../../utils/score';
import { DIFFICULTY_LABELS } from '../../../utils/score';
import type { Album, AlbumItem, ScoreSummary } from '../../../types';
import Icon from '../../../components/ui/Icon';
import '../../../components/scores/scores.css';
import './albums.css';
import AlbumCover from '../../../components/scores/album/AlbumCover';
import VisibilityBadge from '../../../components/scores/common/VisibilityBadge';
import { Link } from '../../../routes/transition-nav';
import { t } from '../../../i18n/core';
import { BackLink } from '../../../components/ui';

/**
 * Trang /albums/:id (mục 3.10): xem, thêm, bỏ bài (từng bài hoặc nhiều bài, luôn hỏi xác nhận), kéo thả đổi thứ tự,
 * sửa và xóa album ngay tại trang.
 */
export default function AlbumDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { pathname } = useLocation(); // để trang chi tiết bản nhạc quay lại đúng album này
  const [album, setAlbum] = useState<Album | null>(null);
  const [items, setItems] = useState<AlbumItem[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deletingAlbum, setDeletingAlbum] = useState(false);
  /** Bài đang chờ xác nhận bỏ khỏi album (một hoặc nhiều scoreId). */
  const [removing, setRemoving] = useState<string[] | null>(null);
  /** Lựa chọn theo scoreId nên kéo thả đổi thứ tự không làm lệch. */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const loadAlbum = useCallback(
    () =>
      albumApi
        .get(id)
        .then((res) => setAlbum(res.data.result))
        .catch(() => {
          toast.error(t('scores.albumPicker.loadFailed'));
          navigate('/albums');
        }),
    [id, navigate],
  );

  useEffect(() => {
    void loadAlbum();
    albumApi
      .items(id)
      .then((res) => setItems(res.data.result))
      .catch(() => undefined);
  }, [id, loadAlbum]);

  /** Nhận danh sách mới từ máy chủ và bỏ chọn những bài không còn trong album. */
  const applyItems = useCallback((next: AlbumItem[]) => {
    setItems(next);
    const ids = new Set(next.map((i) => i.scoreId));
    setSelected((prev) => new Set([...prev].filter((scoreId) => ids.has(scoreId))));
  }, []);

  const run = useCallback(
    async (action: () => Promise<{ data: { result: AlbumItem[] } }>, fallback: string) => {
      setBusy(true);
      try {
        const res = await action();
        applyItems(res.data.result);
        return true;
      } catch (err) {
        toast.error(getErrorMessage(err, fallback));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [applyItems],
  );

  const total = items?.length ?? 0;
  const allSelected = total > 0 && selected.size === total;
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = selected.size > 0 && !allSelected;
  }, [selected, allSelected]);

  const toggle = (scoreId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(scoreId)) next.delete(scoreId);
      else next.add(scoreId);
      return next;
    });

  const toggleAll = () => setSelected(allSelected || !items ? new Set() : new Set(items.map((i) => i.scoreId)));

  const confirmRemove = async () => {
    if (!removing) return;
    const ids = removing;
    const ok = await run(
      () => (ids.length === 1 ? albumApi.removeScore(id, ids[0]) : albumApi.removeScores(id, ids)),
      t('albums.removeFailed'),
    );
    if (ok) {
      toast.success(t('albums.removed', { count: ids.length }));
      setRemoving(null);
    }
  };

  const confirmDeleteAlbum = async () => {
    setBusy(true);
    try {
      await albumApi.remove(id);
      toast.success(t('albums.deleted'));
      navigate('/albums');
    } catch (err) {
      toast.error(getErrorMessage(err, t('albums.deleteFailed')));
      setBusy(false);
    }
  };

  const drop = async (target: number) => {
    if (!items || dragIndex === null || dragIndex === target) return;
    const next = [...items];
    const [moved] = next.splice(dragIndex, 1);
    next.splice(target, 0, moved);
    setItems(next); // cập nhật ngay, BE trả lại danh sách chuẩn (hoặc báo lỗi thì tải lại)
    const ok = await run(
      () =>
        albumApi.reorder(
          id,
          next.map((i) => i.scoreId),
        ),
      t('albums.reorderFailed'),
    );
    if (!ok) albumApi.items(id).then((res) => applyItems(res.data.result));
  };

  const removingName =
    removing && removing.length === 1 ? (items?.find((i) => i.scoreId === removing[0])?.title ?? '') : '';

  return (
    <div className="sc-page">
      <div className="sc-backbar">
        <BackLink label={t('albums.backToList')} to="/albums" />
      </div>

      <main className="sc-container">
        <header className="pl-hero">
          <AlbumCover name={album?.name ?? ''} coverUrls={album?.coverUrls} size="lg" />
          <div className="pl-hero__text">
            <h1>{album?.name ?? t('common.nav.items.albums')}</h1>
            {album?.description && <p>{album.description}</p>}
            {items && (
              <div className="pl-hero__meta">
                {album?.visibility && <VisibilityBadge value={album.visibility} />}
                <span className="pl-count">{t('scores.albumPicker.itemCount', { count: items.length })}</span>
                {album?.visibility === 'PUBLIC' && items.some((i) => i.visibility === 'PUBLIC') && (
                  <Link to={`/explore/albums/${album.id}`} className="pl-public-link">
                    <Icon name="external" size={14} />
                    {t('albums.visibility.viewPublic')}
                  </Link>
                )}
              </div>
            )}
            {album?.visibility === 'PUBLIC' && items && (
              <PublicHint total={items.length} visible={items.filter((i) => i.visibility === 'PUBLIC').length} />
            )}
          </div>
          <div className="pl-hero__actions" role="group" aria-label={t('albums.actions')}>
            <button type="button" className="sc-btn" onClick={() => setEditing(true)} disabled={!album}>
              <Icon name="edit" size={16} />
              {t('albums.edit')}
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--danger"
              onClick={() => setDeletingAlbum(true)}
              disabled={!album}
            >
              <Icon name="trash" size={16} />
              {t('albums.deleteAlbum')}
            </button>
            <button type="button" className="sc-btn sc-btn--primary" onClick={() => setAdding(true)}>
              {t('albums.addScore')}
            </button>
          </div>
        </header>

        {items && items.length === 0 && (
          <div className="pl-empty">
            <h3>{t('albums.noItems')}</h3>
            <p>{t('albums.noItemsHint')}</p>
            <button className="sc-btn sc-btn--primary" onClick={() => setAdding(true)}>
              {t('albums.addScore')}
            </button>
          </div>
        )}

        {items && items.length > 0 && (
          <section className="pl-panel">
            <div className="pl-toolbar">
              <label className="pl-check pl-check--all">
                <input ref={selectAllRef} type="checkbox" checked={allSelected} onChange={toggleAll} disabled={busy} />
                <span>{t('albums.selectAll')}</span>
              </label>
              <span className="pl-toolbar__count" aria-live="polite">
                {selected.size > 0 ? t('albums.selectedCount', { count: selected.size }) : t('albums.dragHint')}
              </span>
              {selected.size > 0 && (
                <button
                  type="button"
                  className="sc-btn sc-btn--sm sc-btn--danger"
                  disabled={busy}
                  onClick={() => setRemoving([...selected])}
                >
                  <Icon name="trash" size={14} />
                  {t('albums.removeSelected', { count: selected.size })}
                </button>
              )}
            </div>
            <ol className="pl-list">
              {items.map((item, index) => (
                <li
                  key={item.scoreId}
                  draggable={!busy}
                  onDragStart={() => setDragIndex(index)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (overIndex !== index) setOverIndex(index);
                  }}
                  onDrop={() => {
                    drop(index);
                    setDragIndex(null);
                    setOverIndex(null);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setOverIndex(null);
                  }}
                  className={`pl-row${dragIndex === index ? ' is-dragging' : ''}${
                    overIndex === index && dragIndex !== null && dragIndex !== index ? ' is-over' : ''
                  }${selected.has(item.scoreId) ? ' is-selected' : ''}`}
                >
                  <label className="pl-check">
                    <input
                      type="checkbox"
                      checked={selected.has(item.scoreId)}
                      onChange={() => toggle(item.scoreId)}
                      disabled={busy}
                      aria-label={t('albums.selectScore', { title: item.title })}
                    />
                  </label>
                  <span className="pl-grip" title={t('albums.dragLabel')} aria-hidden="true" />
                  <span className="pl-pos">{index + 1}</span>
                  <div className="pl-row__main">
                    <span className="pl-row__title" title={item.title}>
                      {item.title}
                    </span>
                    <div className="pl-row__meta">
                      {item.composer && <span>{item.composer}</span>}
                      {item.difficulty && (
                        <span className={`pl-chip pl-chip--${item.difficulty}`}>
                          {DIFFICULTY_LABELS[item.difficulty]}
                        </span>
                      )}
                      {item.measureCount ? (
                        <span>{t('scores.card.measures', { count: item.measureCount })}</span>
                      ) : null}
                      {!item.composer && !item.difficulty && !item.measureCount && <span>{t('albums.noInfo')}</span>}
                    </div>
                  </div>
                  <div className="pl-actions">
                    <button
                      type="button"
                      className="pl-icon-btn"
                      title={t('albums.openScore')}
                      aria-label={`${t('albums.openScore')}: ${item.title}`}
                      onClick={() => navigate(`/scores/${item.scoreId}`, { state: { from: pathname } })}
                    >
                      <Icon name="play" />
                    </button>
                    <button
                      type="button"
                      className="pl-icon-btn pl-icon-btn--danger"
                      title={t('albums.remove')}
                      aria-label={`${t('albums.remove')}: ${item.title}`}
                      disabled={busy}
                      onClick={() => setRemoving([item.scoreId])}
                    >
                      <Icon name="x" />
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}
      </main>

      {adding && items && (
        <AddScoreModal
          existing={new Set(items.map((i) => i.scoreId))}
          onClose={() => setAdding(false)}
          onAdd={(scoreId) => run(() => albumApi.addScore(id, scoreId), t('albums.addFailed'))}
        />
      )}

      {editing && album && (
        <AlbumFormModal
          album={album}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void loadAlbum();
          }}
        />
      )}

      {removing && (
        <Modal title={t('albums.removeTitle')} onClose={() => !busy && setRemoving(null)}>
          <p className="sc-delete__text">
            <Rich
              text={
                removing.length === 1
                  ? t('albums.removeOne', { name: removingName })
                  : t('albums.removeMany', { count: removing.length })
              }
            />
          </p>
          <div className="sc-modal__actions">
            <button className="sc-btn" onClick={() => setRemoving(null)} disabled={busy}>
              {t('common.cancel')}
            </button>
            <button className="sc-btn sc-btn--danger-solid" onClick={() => void confirmRemove()} disabled={busy}>
              {busy ? t('albums.removing') : t('albums.remove')}
            </button>
          </div>
        </Modal>
      )}

      {deletingAlbum && album && (
        <Modal title={t('albums.deleteTitle')} onClose={() => !busy && setDeletingAlbum(false)}>
          <p className="sc-delete__text">
            <Rich text={t('albums.deleteText', { name: album.name })} />
          </p>
          <div className="sc-modal__actions">
            <button className="sc-btn" onClick={() => setDeletingAlbum(false)} disabled={busy}>
              {t('common.cancel')}
            </button>
            <button
              className="sc-btn sc-btn--danger-solid"
              onClick={() => void confirmDeleteAlbum()}
              disabled={busy}
            >
              {busy ? t('scores.trash.deleting') : t('common.delete')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

interface AddScoreModalProps {
  existing: Set<string>;
  onClose: () => void;
  onAdd: (scoreId: string) => Promise<boolean>;
}

/** Chọn bài từ thư viện của tôi (tìm theo tên), bài đã có trong album thì khóa nút. */
function AddScoreModal({ existing, onClose, onAdd }: AddScoreModalProps) {
  const [keyword, setKeyword] = useState('');
  const [scores, setScores] = useState<ScoreSummary[] | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      scoreApi
        .list({ keyword: keyword.trim() || undefined, size: 30 })
        .then((res) => setScores(res.data.result.content))
        .catch(() => toast.error(t('albums.libraryFailed')));
    }, 250);
    return () => clearTimeout(timer);
  }, [keyword]);

  return (
    <Modal title={t('albums.addTitle')} onClose={onClose}>
      <input
        className="sc-input"
        placeholder={t('albums.searchScores')}
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        autoFocus
      />
      <div className="pl-picker">
        {scores && scores.length === 0 && <p className="pl-hint">{t('albums.noneFound')}</p>}
        {scores?.map((s) => (
          <div key={s.id} className="pl-pick">
            <div className="pl-pick__main">
              <strong>{s.title}</strong>
              {s.composer && <span>{s.composer}</span>}
            </div>
            <button className="sc-btn sc-btn--sm" disabled={existing.has(s.id)} onClick={() => onAdd(s.id)}>
              {existing.has(s.id) ? t('scores.albumPicker.addedShort') : t('scores.albumPicker.add')}
            </button>
          </div>
        ))}
      </div>
      <div className="sc-modal__actions">
        <button className="sc-btn" onClick={onClose}>
          {t('albums.done')}
        </button>
      </div>
    </Modal>
  );
}

/** Album công khai: nhắc chủ album bài nào người khác không thấy (bài riêng tư / chờ duyệt bị ẩn ở Khám phá). */
function PublicHint({ total, visible }: { total: number; visible: number }) {
  if (total === 0) return null;
  const hidden = total - visible;
  if (visible === 0) {
    return (
      <p className="pl-public-hint pl-public-hint--warn" role="status">
        <Icon name="alert" size={14} />
        {t('albums.visibility.hintNoneVisible')}
      </p>
    );
  }
  if (hidden === 0) return null;
  return (
    <p className="pl-public-hint" role="status">
      <Icon name="eye" size={14} />
      {t('albums.visibility.hintHidden', { hidden, visible })}
    </p>
  );
}
