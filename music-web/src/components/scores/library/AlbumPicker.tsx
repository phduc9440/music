import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from '../../../routes/transition-nav';
import { toast } from 'react-toastify';
import Modal from '../common/Modal';
import { albumApi } from '../../../services';
import type { Album, ScoreSummary } from '../../../types';
import { t } from '../../../i18n/core';
import { getErrorMessage } from '../../../utils/score';
import './album-picker.css';
import Skeleton from '../../ui/Skeleton';

interface Props {
  score: Pick<ScoreSummary, 'id' | 'title'>;
  onClose: () => void;
}

/** Lưu một bản nhạc vào album của tôi: chọn album có sẵn hoặc tạo nhanh album mới. */
export default function AlbumPicker({ score, onClose }: Props) {
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [newName, setNewName] = useState('');

  useEffect(() => {
    albumApi
      .list()
      .then((res) => setAlbums(res.data.result))
      .catch(() => {
        toast.error(t('scores.albumPicker.loadFailed'));
        setAlbums([]);
      });
  }, []);

  const add = async (album: Album) => {
    setBusy(album.id);
    try {
      await albumApi.addScore(album.id, score.id);
      setAdded((prev) => [...prev, album.id]);
      toast.success(t('scores.albumPicker.added', { name: album.name }));
    } catch (err) {
      toast.error(getErrorMessage(err, t('scores.albumPicker.addFailed')));
    } finally {
      setBusy('');
    }
  };

  const createAndAdd = async (e: FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setBusy('new');
    try {
      const res = await albumApi.create({ name, description: '' });
      const created = res.data.result;
      setAlbums((prev) => [created, ...(prev ?? [])]);
      setNewName('');
      await add(created);
    } catch (err) {
      toast.error(getErrorMessage(err, t('scores.albumPicker.createFailed')));
      setBusy('');
    }
  };

  return (
    <Modal title={t('scores.albumPicker.title')} onClose={onClose}>
      <p className="pl-picker__score">{score.title}</p>
      {albums === null && <Skeleton lines={3} />}
      {albums && albums.length === 0 && <p className="pl-picker__note">{t('scores.albumPicker.empty')}</p>}
      {albums && albums.length > 0 && (
        <ul className="pl-picker__list">
          {albums.map((p) => {
            const done = added.includes(p.id);
            return (
              <li key={p.id}>
                <span>
                  <strong>{p.name}</strong>
                  <small>{t('scores.albumPicker.itemCount', { count: p.scoreCount })}</small>
                </span>
                <button
                  type="button"
                  className={`sc-btn sc-btn--sm${done ? '' : ' sc-btn--primary'}`}
                  disabled={done || busy !== ''}
                  onClick={() => add(p)}
                >
                  {done
                    ? t('scores.albumPicker.addedShort')
                    : busy === p.id
                      ? t('scores.albumPicker.adding')
                      : t('scores.albumPicker.add')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <form className="pl-picker__new" onSubmit={createAndAdd}>
        <input
          className="sc-input"
          placeholder={t('scores.albumPicker.newName')}
          maxLength={255}
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
        />
        <button type="submit" className="sc-btn" disabled={!newName.trim() || busy !== ''}>
          {t('scores.albumPicker.createAndAdd')}
        </button>
      </form>
      <div className="sc-modal__actions">
        <Link to="/albums" className="sc-btn" onClick={onClose}>
          {t('scores.albumPicker.openAlbums')}
        </Link>
        <button type="button" className="sc-btn sc-btn--primary" onClick={onClose}>
          Xong
        </button>
      </div>
    </Modal>
  );
}
