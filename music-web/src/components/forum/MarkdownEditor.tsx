import { useId, useRef, useState } from 'react';
import { t } from '../../i18n/core';
import { FORUM_BODY_MAX } from '../../types';
import Icon from '../ui/Icon';
import Markdown from './Markdown';

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
}

type Format = 'bold' | 'italic' | 'code' | 'list' | 'quote' | 'link';

/** Cách chèn Markdown cho từng nút: bọc phần đang chọn, hoặc thêm tiền tố ở đầu mỗi dòng. */
const FORMATS: Record<Format, { wrap?: [string, string]; line?: string; sample: string }> = {
  bold: { wrap: ['**', '**'], sample: 'chữ đậm' },
  italic: { wrap: ['*', '*'], sample: 'chữ nghiêng' },
  code: { wrap: ['`', '`'], sample: 'mã' },
  link: { wrap: ['[', '](https://)'], sample: 'tên liên kết' },
  list: { line: '- ', sample: 'mục' },
  quote: { line: '> ', sample: 'trích dẫn' },
};

const BUTTONS: { format: Format; glyph?: string; icon?: 'list' | 'link' | 'comment'; shortcut?: string }[] = [
  { format: 'bold', glyph: 'B', shortcut: 'Ctrl+B' },
  { format: 'italic', glyph: 'I', shortcut: 'Ctrl+I' },
  { format: 'code', glyph: '</>' },
  { format: 'list', icon: 'list' },
  { format: 'quote', icon: 'comment' },
  { format: 'link', icon: 'link', shortcut: 'Ctrl+K' },
];

/**
 * Ô soạn Markdown có thanh định dạng (đậm, nghiêng, mã, danh sách, trích dẫn, liên kết) và tab Soạn / Xem trước
 * (xem trước dùng đúng bộ dựng của trang đọc nên thấy sao đăng vậy).
 */
export default function MarkdownEditor({ label, value, onChange, rows = 8, placeholder, disabled }: Props) {
  const id = useId();
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState(false);

  const apply = (format: Format) => {
    const el = areaRef.current;
    if (!el || disabled) return;
    const { wrap, line, sample } = FORMATS[format];
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = value.slice(start, end) || sample;
    let insert: string;
    let selFrom: number;
    let selTo: number;
    if (wrap) {
      insert = wrap[0] + selected + wrap[1];
      selFrom = start + wrap[0].length;
      selTo = selFrom + selected.length;
    } else {
      // Thêm tiền tố ở đầu từng dòng; bắt đầu dòng mới nếu con trỏ đang giữa một dòng có chữ
      const needsBreak = start > 0 && value[start - 1] !== '\n';
      insert =
        (needsBreak ? '\n' : '') +
        selected
          .split('\n')
          .map((l) => line + l)
          .join('\n');
      selFrom = start + (needsBreak ? 1 : 0) + (line?.length ?? 0);
      selTo = start + insert.length;
    }
    const next = value.slice(0, start) + insert + value.slice(end);
    if (next.length > FORUM_BODY_MAX) return;
    onChange(next);
    // Chọn lại phần chữ vừa định dạng để gõ đè ngay
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(selFrom, selTo);
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    const format: Format | null = key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'k' ? 'link' : null;
    if (format) {
      e.preventDefault();
      apply(format);
    }
  };

  return (
    <div className="fm-editor">
      <div className="fm-editor__bar">
        <label className="sc-label" htmlFor={id}>
          {label}
        </label>
        <div className="fm-tabs" role="tablist" aria-label={t('forum.editor.mode')}>
          <button
            type="button"
            role="tab"
            aria-selected={!preview}
            className="fm-tab"
            onClick={() => setPreview(false)}
          >
            {t('forum.editor.write')}
          </button>
          <button type="button" role="tab" aria-selected={preview} className="fm-tab" onClick={() => setPreview(true)}>
            {t('forum.editor.preview')}
          </button>
        </div>
      </div>
      <div className={`fm-editor__box${preview ? ' is-preview' : ''}`}>
        {!preview && (
          <div className="fm-mdbar" role="toolbar" aria-label={t('forum.editor.toolbar')} aria-controls={id}>
            {BUTTONS.map((b) => {
              const name = t(`forum.editor.format.${b.format}`);
              const title = b.shortcut ? `${name} (${b.shortcut})` : name;
              return (
                <button
                  key={b.format}
                  type="button"
                  className={`fm-mdbar__btn fm-mdbar__btn--${b.format}`}
                  title={title}
                  aria-label={title}
                  disabled={disabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => apply(b.format)}
                >
                  {b.icon ? <Icon name={b.icon} size={16} /> : b.glyph}
                </button>
              );
            })}
            <span className="fm-mdbar__hint">{t('forum.editor.markdown')}</span>
          </div>
        )}
        {preview ? (
          <div className="fm-editor__preview" style={{ minHeight: `${rows * 1.5}em` }}>
            {value.trim() ? <Markdown source={value} /> : <p className="fm-muted">{t('forum.editor.emptyPreview')}</p>}
          </div>
        ) : (
          <textarea
            id={id}
            ref={areaRef}
            className="fm-editor__area"
            rows={rows}
            value={value}
            maxLength={FORUM_BODY_MAX}
            disabled={disabled}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
          />
        )}
      </div>
      <div className="fm-editor__foot">
        <span className="fm-muted">{t('forum.editor.hint')}</span>
        <span className="sc-counter">
          {value.length}/{FORUM_BODY_MAX}
        </span>
      </div>
    </div>
  );
}
