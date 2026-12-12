import { useState } from 'react';
import type { FormEvent } from 'react';
import { toast } from 'react-toastify';
import { albumApi } from '../../../services';
import { getErrorMessage } from '../../../utils/score';
import Modal from '../common/Modal';
import type { Album, AlbumVisibility } from '../../../types';
import Icon from '../../ui/Icon';
import { t } from '../../../i18n/core';
import InfoHint from '../../ui/InfoHint';

const MAX_NAME = 255; // khớp BE (mã lỗi 2602)
const MAX_DESCRIPTION = 2000; // khớp BE (mã lỗi 2603)

interface Props {
  /** Có giá trị = sửa, không có = tạo mới. */
  album?: Album;
  onClose: () => void;
  onSaved: () => void;
}

export default function AlbumFormModal({ album, onClose, onSaved }: Props) {
  const [name, setName] = useState(album?.name ?? '');
  const [description, setDescription] = useState(album?.description ?? '');
  const [visibility, setVisibility] = useState<AlbumVisibility>(album?.visibility ?? 'PRIVATE');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError(t('albums.form.nameRequired'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      const data = { name: name.trim(), description: description.trim(), visibility };
      if (album) await albumApi.update(album.id, data);
      else await albumApi.create(data);
      toast.success(album ? t('albums.form.saved') : t('albums.form.created'));
      onSaved();
    } catch (err) {
      setError(getErrorMessage(err, t('albums.form.saveFailed')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={album ? t('albums.form.editTitle') : t('albums.form.createTitle')} onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <label className="sc-label" htmlFor="pl-name">
          {t('albums.form.name')}
        </label>
        <input
          id="pl-name"
          className="sc-input"
          value={name}
          maxLength={MAX_NAME}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('albums.form.namePlaceholder')}
          autoFocus
        />
        <label className="sc-label" htmlFor="pl-desc">
          {t('albums.form.description')}
        </label>
        <textarea
          id="pl-desc"
          className="sc-input"
          rows={4}
          value={description}
          maxLength={MAX_DESCRIPTION}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t('albums.form.descriptionPlaceholder')}
        />
        <fieldset className="pl-visibility">
          <legend className="sc-label">{t('albums.visibility.label')}</legend>
          {(['PRIVATE', 'PUBLIC'] as AlbumVisibility[]).map((v) => (
            <label key={v} className={`pl-visibility__opt${visibility === v ? ' is-checked' : ''}`}>
              <input
                type="radio"
                name="pl-visibility"
                value={v}
                checked={visibility === v}
                onChange={() => setVisibility(v)}
              />
              <Icon name={v === 'PUBLIC' ? 'globe' : 'lock'} size={18} />
              <span>
                <strong>
                  {t(`albums.visibility.${v}`)}
                  <InfoHint text={t(`albums.visibility.${v}_hint`)} />
                </strong>
              </span>
            </label>
          ))}
        </fieldset>
        {error && <div className="sc-error">{error}</div>}
        <div className="sc-modal__actions">
          <button type="button" className="sc-btn" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="sc-btn sc-btn--primary" disabled={saving}>
            {saving ? t('scores.edit.saving') : t('common.save')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
