import { useEffect, useRef, useState } from 'react';
import type { ScoreSummary } from '../../../types';
import { formatDateTime, MAX_TITLE } from '../../../utils/score';
import { sameTitle } from '../../../utils/duplicateTitle';
import Icon from '../../ui/Icon';
import '../../ui/dialog.css';
import { t } from '../../../i18n/core';

export type DuplicateChoice = { action: 'create'; title: string } | { action: 'replace'; scoreId: string };

type Option = 'numbered' | 'rename' | 'replace';

interface Props {
  title: string;
  /** Tên gợi ý chưa dùng, điền sẵn vào ô "Đặt tên khác". */
  suggestion: string;
  /** Bản cũ trùng tên có thể thay; rỗng (chỉ trùng giữa các file đang nhập) thì không có lựa chọn thay thế. */
  replaceable: ScoreSummary[];
  onClose: (choice: DuplicateChoice | null) => void;
}

export default function DuplicateTitleDialog({ title, suggestion, replaceable, onClose }: Props) {
  const [action, setAction] = useState<Option>('numbered');
  const [newTitle, setNewTitle] = useState('');
  const [targetId, setTargetId] = useState(replaceable[0]?.id ?? '');
  const confirmRef = useRef<HTMLButtonElement>(null);
  const blocked = action === 'rename' && (!newTitle.trim() || sameTitle(newTitle, title));

  useEffect(() => {
    confirmRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = () => {
    if (blocked) return;
    if (action === 'replace') onClose({ action, scoreId: targetId });
    else onClose({ action: 'create', title: action === 'rename' ? newTitle.trim() : suggestion });
  };

  const option = (value: Option, label: string, hint?: string) => (
    <label className="ui-dialog__choice">
      <input type="radio" name="duplicate" checked={action === value} onChange={() => setAction(value)} />
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );

  return (
    <div className="ui-dialog-overlay" onMouseDown={() => onClose(null)}>
      <div
        className="ui-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dup-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="ui-dialog__body">
            <span className="ui-dialog__icon ui-dialog__icon--primary">
              <Icon name="alert" size={20} />
            </span>
            <div className="ui-dialog__text">
              <h2 id="dup-title" className="ui-dialog__title">
                {t('upload.duplicate.title')}
              </h2>
              <p className="ui-dialog__message">{t('upload.duplicate.message', { title })}</p>

              {option('numbered', t('upload.duplicate.numbered', { title: suggestion }))}
              {option('rename', t('upload.duplicate.rename'))}
              <input
                className="ui-dialog__input ui-dialog__choice-field"
                value={newTitle}
                maxLength={MAX_TITLE}
                placeholder={t('upload.duplicate.newTitle')}
                aria-label={t('upload.duplicate.newTitle')}
                onFocus={() => setAction('rename')}
                onChange={(e) => setNewTitle(e.target.value)}
              />

              {replaceable.length > 0 &&
                option('replace', t('upload.duplicate.replace'), t('upload.duplicate.replaceHint'))}
              {action === 'replace' && replaceable.length > 1 && (
                <select
                  className="ui-dialog__input ui-dialog__choice-field"
                  value={targetId}
                  aria-label={t('upload.duplicate.which')}
                  onChange={(e) => setTargetId(e.target.value)}
                >
                  {replaceable.map((score) => (
                    <option key={score.id} value={score.id}>
                      {[score.title, score.composer, score.updatedAt && formatDateTime(score.updatedAt)]
                        .filter(Boolean)
                        .join(' · ')}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
          <div className="ui-dialog__actions">
            <button type="button" className="ui-dialog__btn" onClick={() => onClose(null)}>
              {t('common.cancel')}
            </button>
            <button
              ref={confirmRef}
              type="submit"
              className="ui-dialog__btn ui-dialog__btn--primary"
              disabled={blocked}
            >
              {t('common.confirm')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
