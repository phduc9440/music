import { useEffect, useRef, useState } from 'react';
import type { Dispatch, FormEvent, SetStateAction } from 'react';
import { useNavigate } from '../../../routes/useTransitionNavigate';
import { toast } from 'react-toastify';
import CreateGuide from '../../../components/scores/create/CreateGuide';
import UploadDropzone from '../../../components/scores/upload/UploadDropzone';
import UploadFileItem from '../../../components/scores/upload/UploadFileItem';
import type { UploadItem } from '../../../components/scores/upload/UploadFileItem';
import { albumApi, billingApi, omrApi, scoreApi, tagApi } from '../../../services';
import type { Album, MySubscription, OmrConfig, OmrSourceType, Tag } from '../../../types';
import {
  getScorePath,
  getUploadErrorMessage,
  guessSourceType,
  isPdf,
  MAX_COMPOSER,
  MAX_TITLE,
  OMR_SOURCE_LABELS,
  titleFromFileName,
  UPLOAD_MAX_PDF_PAGES,
  validateUploadBatch,
  validateUploadFile,
} from '../../../utils/score';
import { clearPendingUpload, isImportBatch, peekPendingUpload } from '../../../utils/pendingUpload';
import { reportPlanLimit, showPlanLimit } from '../../../utils/planLimit';
import { inspectFile, rotateImageFile } from '../../../utils/uploadInspect';
import '../../../components/scores/scores.css';
import './ScoreUpload.css';
import CreateAlternatives from '../../../components/scores/upload/CreateAlternatives';
import { t } from '../../../i18n/core';
import { useDuplicateTitle } from '../../../components/scores/common/useDuplicateTitle';

const SOURCE_TYPES = Object.keys(OMR_SOURCE_LABELS) as OmrSourceType[];

const newItem = (file: File): UploadItem => ({
  id: crypto.randomUUID(),
  file,
  rotation: 0,
  // File sai đuôi/rỗng/quá lớn thì không cần đọc nội dung
  inspecting: !validateUploadFile(file),
});

/** Đọc nội dung từng file mới (pdf.js / kích thước ảnh), xong cái nào cập nhật cái đó. */
const inspectItems = (added: UploadItem[], setItems: Dispatch<SetStateAction<UploadItem[]>>) => {
  added
    .filter((it) => it.inspecting)
    .forEach((it) => {
      inspectFile(it.file)
        .catch(() => ({ error: t('upload.inspect.fileUnreadable') }))
        .then((result) => {
          setItems((prev) =>
            prev.map((p) => (p.id === it.id ? { ...p, ...result, inspectError: result.error, inspecting: false } : p)),
          );
        });
    });
};

/** File chờ từ trang chủ của khách (nhóm PDF/ảnh); nhóm nhập file thuộc trang /scores/import. */
const takePendingScan = (): File[] => {
  const pending = peekPendingUpload();
  return pending && !isImportBatch(pending) ? pending : [];
};

const MAX_TAGS = 10; // khớp BE (mã lỗi 2302)

/** Trang /scores/upload: chọn PDF hoặc ảnh, kiểm tra ngay ở client rồi gửi lên /omr/upload (doc mục 2.1). */
export default function ScoreUpload() {
  const navigate = useNavigate();
  const { checkTitle, removeReplaced, duplicateDialog } = useDuplicateTitle();
  const [initial] = useState<UploadItem[]>(() => takePendingScan().map(newItem));
  const [items, setItems] = useState<UploadItem[]>(initial);
  const [title, setTitle] = useState(() => (initial.length ? titleFromFileName(initial[0].file.name) : ''));
  const [titleTouched, setTitleTouched] = useState(false); // người dùng đã tự sửa tiêu đề thì không tự điền nữa
  const [composer, setComposer] = useState('');
  // Thể loại và album chọn ngay lúc tạo (giống trang nhập file); lỗi tải danh sách thì vẫn tải lên được
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [albumId, setAlbumId] = useState('');
  // Loại nguồn người dùng tự chọn; chưa chọn thì tự đoán theo file (xem ``sourceType`` bên dưới)
  const [chosenSource, setChosenSource] = useState<OmrSourceType | null>(null);
  const [uploading, setUploading] = useState(false);
  const [preparing, setPreparing] = useState(false); // đang xoay ảnh trước khi gửi
  // Chặn gửi hai lần (bấm đúp, Enter liên tiếp) trước khi state kịp vẽ lại: mỗi lần gửi tạo một bản nhạc và trừ hạn mức
  const submittingRef = useRef(false);
  const [progress, setProgress] = useState(0);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  // Hạn mức của gói và trần hệ thống (OMR-04), cờ AI xác minh bên ngoài (X-05); lỗi thì để BE kiểm như cũ
  const [plan, setPlan] = useState<MySubscription | null>(null);
  const [omrConfig, setOmrConfig] = useState<OmrConfig | null>(null);

  useEffect(() => {
    let cancelled = false;
    billingApi
      .mine()
      .then((res) => !cancelled && setPlan(res.data.result))
      .catch(() => undefined);
    omrApi
      .config()
      .then((res) => !cancelled && setOmrConfig(res.data.result))
      .catch(() => undefined);
    tagApi
      .list()
      .then((res) => !cancelled && setAllTags(res.data.result))
      .catch(() => undefined);
    albumApi
      .list()
      .then((res) => !cancelled && setAlbums(res.data.result))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const files = items.map((it) => it.file);
  // Lỗi tính trực tiếp từ danh sách nên luôn khớp với những gì đang hiển thị
  const itemErrors = items.map((it) => validateUploadFile(it.file) || it.inspectError || '');
  const batchError = validateUploadBatch(files);
  const inspecting = items.some((it) => it.inspecting);
  const busy = uploading || preparing;
  const onlyImages = items.length > 0 && !items.some((it) => isPdf(it.file));
  // Loại nguồn tự đoán theo nội dung file, gồm loại PDF đọc từ lệnh vẽ trang 1 (O-11): PDF scan -> Bản scan
  const sourceType =
    chosenSource ??
    guessSourceType(
      files,
      items.map((it) => it.pdfKind),
    );
  const detectedKind = items.length > 0 && items.every((it) => isPdf(it.file)) ? items[0].pdfKind : undefined;
  const totalPages = onlyImages ? items.length : (items.find((it) => isPdf(it.file))?.pageCount ?? 0);

  // Trần thật của một lần = số nhỏ hơn giữa gói và hệ thống; còn lại trong tháng = hạn mức tháng - đã dùng (OMR-04)
  const hardMax = omrConfig?.maxPdfPages ?? UPLOAD_MAX_PDF_PAGES;
  // BE cũ không trả limits cho SUPER_ADMIN: khi đó dùng hạn mức của gói chính (gói Unlimited, mọi chỉ số null)
  const limits = plan ? (plan.limits ?? plan.plan?.limits ?? {}) : undefined;
  const planPerJob = limits?.omrMaxPagesPerJob;
  const perJob = planPerJob == null ? hardMax : Math.min(planPerJob, hardMax);
  const monthlyLimit = limits ? (limits.omrPagesPerMonth ?? null) : undefined;
  const remaining = monthlyLimit == null ? null : Math.max(0, monthlyLimit - (plan?.omrPagesUsed ?? 0));
  const quota: { metric: 'OMR_PAGES_PER_JOB' | 'OMR_PAGES'; limit: number; message: string } | null = !plan
    ? null
    : totalPages > perJob && planPerJob != null && planPerJob < hardMax
      ? {
          metric: 'OMR_PAGES_PER_JOB',
          limit: perJob,
          message: t('upload.quota.perJobExceeded', { pages: totalPages, max: perJob }),
        }
      : remaining != null && totalPages > remaining
        ? {
            metric: 'OMR_PAGES',
            limit: monthlyLimit ?? 0,
            message: t('upload.quota.monthExceeded', { pages: totalPages, remaining }),
          }
        : null;

  const canSubmit =
    items.length > 0 &&
    !itemErrors.some(Boolean) &&
    !batchError &&
    !inspecting &&
    !busy &&
    !quota &&
    title.length <= MAX_TITLE &&
    composer.length <= MAX_COMPOSER;

  // File chờ đã được lấy vào danh sách: đọc nội dung chúng rồi xóa khỏi bộ nhớ để lần mở sau không điền lại
  useEffect(() => {
    inspectItems(initial, setItems);
    clearPendingUpload();
  }, [initial]);

  // Đang tải lên mà thoát trang thì trình duyệt cảnh báo
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  const updateItems = (next: UploadItem[]) => {
    setItems(next);
    // Tiêu đề tự điền theo tên file đầu tiên, trừ khi người dùng đã tự sửa (loại nguồn tự đoán ở ``sourceType``)
    if (!titleTouched) setTitle(next.length ? titleFromFileName(next[0].file.name) : '');
  };

  const handleAdd = (added: File[]) => {
    if (added.length === 0) return;
    const addedItems = added.map(newItem);
    // PDF đi một mình: chọn PDF mới thì thay toàn bộ danh sách cũ (nếu chọn nhiều file kèm PDF thì để
    // validateUploadBatch báo lỗi cho người dùng tự bỏ bớt)
    const next = added.some(isPdf) ? addedItems : [...items.filter((it) => !isPdf(it.file)), ...addedItems];
    updateItems(next);
    inspectItems(addedItems, setItems);
  };

  const moveItem = (from: number, to: number) => {
    if (from === to || to < 0 || to >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    updateItems(next);
  };

  const rotateItem = (id: string) =>
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, rotation: (it.rotation + 90) % 360 } : it)));

  const resetDrag = () => {
    setDragIndex(null);
    setOverIndex(null);
  };

  const toggleTag = (id: string) =>
    setTagIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit || submittingRef.current) return;
    submittingRef.current = true;

    // Để trống thì lấy theo tên file; tên file rỗng hoặc dài hơn MAX_TITLE thì là "Untitled" (T37)
    const decision = await checkTitle(title.trim() || titleFromFileName(items[0].file.name));
    if (!decision) {
      submittingRef.current = false;
      return;
    }
    if (title.trim() && decision.title !== title.trim()) {
      setTitle(decision.title);
      setTitleTouched(true);
    }

    // Áp dụng góc xoay vào ảnh thật trước khi gửi
    let finalFiles: File[];
    setPreparing(true);
    try {
      finalFiles = await Promise.all(items.map((it) => rotateImageFile(it.file, it.rotation)));
    } catch {
      toast.error(t('upload.rotateFailed'));
      setPreparing(false);
      submittingRef.current = false;
      return;
    }
    setPreparing(false);

    setUploading(true);
    setProgress(0);
    try {
      const res = await omrApi.upload({ files: finalFiles, title: decision.title, composer, sourceType }, setProgress);
      toast.success(t('upload.uploaded'));
      const created = res.data.result;
      await removeReplaced(decision.replaceId);
      // Bản nhạc đã được tạo nên thể loại và album là việc phụ: lỗi thì chỉ báo, vẫn vào trang tiến độ số hóa
      if (tagIds.length > 0) {
        try {
          await scoreApi.updateTags(created.scoreId, tagIds);
        } catch {
          toast.error(t('upload.tagsFailed'));
        }
      }
      if (albumId) {
        try {
          await albumApi.addScore(albumId, created.scoreId);
          toast.success(
            t('upload.import.albumAdded', { count: 1, name: albums.find((a) => a.id === albumId)?.name ?? '' }),
          );
        } catch {
          toast.error(t('upload.import.albumAddFailed', { count: 1 }));
        }
      }
      navigate(getScorePath(created.scoreId, 'PENDING'), { replace: true });
    } catch (err) {
      // Giữ nguyên các file đã chọn để người dùng sửa rồi thử lại
      if (!reportPlanLimit(err)) toast.error(getUploadErrorMessage(err));
      setUploading(false);
      submittingRef.current = false;
    }
  };

  return (
    <div className="sc-page">
      <main className="sc-container">
        <header className="sc-lib-head">
          <div>
            <h1>{t('upload.title')}</h1>
            <p>{t('upload.subtitle')}</p>
          </div>
        </header>

        <form className="sc-upload" onSubmit={handleSubmit}>
          <section>
            <UploadDropzone disabled={busy} onFiles={handleAdd} maxPages={perJob} />
            {batchError && <div className="sc-error">{batchError}</div>}
            {items.length > 0 && (
              <>
                <div className="sc-upload__summary">
                  <span>
                    {onlyImages ? t('upload.images', { count: items.length }) : t('upload.onePdf')}
                    {totalPages > 0 && ` · ${t('upload.pages', { count: totalPages })}`}
                  </span>
                  {onlyImages && items.length > 1 && <span>{t('upload.reorderHint')}</span>}
                </div>
                <ul className={`sc-upfiles ${onlyImages ? 'sc-upfiles--grid' : ''}`}>
                  {items.map((it, i) => (
                    <UploadFileItem
                      key={it.id}
                      index={i}
                      item={it}
                      error={itemErrors[i]}
                      disabled={busy}
                      draggable={onlyImages && items.length > 1}
                      isDragOver={dragIndex !== null && overIndex === i && dragIndex !== i}
                      canMoveUp={i > 0}
                      canMoveDown={i < items.length - 1}
                      onMove={(d) => moveItem(i, i + d)}
                      onRotate={() => rotateItem(it.id)}
                      onRemove={() => updateItems(items.filter((p) => p.id !== it.id))}
                      onDragStart={() => setDragIndex(i)}
                      onDragOver={() => setOverIndex(i)}
                      onDrop={() => {
                        if (dragIndex !== null) moveItem(dragIndex, i);
                        resetDrag();
                      }}
                      onDragEnd={resetDrag}
                    />
                  ))}
                </ul>
              </>
            )}
            <CreateAlternatives options={['import', 'record', 'blank']} disabled={busy} />
          </section>

          <aside className="sc-upload__side">
            <label className="sc-label" htmlFor="up-title">
              {t('upload.fieldTitle')}
              <span className="sc-counter">
                {title.length}/{MAX_TITLE}
              </span>
            </label>
            <input
              id="up-title"
              className="sc-input"
              value={title}
              maxLength={MAX_TITLE}
              disabled={busy}
              placeholder={t('upload.titlePlaceholder')}
              onChange={(e) => {
                setTitle(e.target.value);
                setTitleTouched(true);
              }}
            />

            <label className="sc-label sc-upload__field" htmlFor="up-composer">
              {t('upload.fieldComposer')} <span className="sc-upload__optional">({t('scores.request.optional')})</span>
            </label>
            <input
              id="up-composer"
              className="sc-input"
              value={composer}
              maxLength={MAX_COMPOSER}
              disabled={busy}
              placeholder={t('upload.composerPlaceholder')}
              onChange={(e) => setComposer(e.target.value)}
            />

            {albums.length > 0 && (
              <>
                <label className="sc-label sc-upload__field" htmlFor="up-album">
                  {t('upload.import.album')}{' '}
                  <span className="sc-upload__optional">({t('scores.request.optional')})</span>
                </label>
                <select
                  id="up-album"
                  className="sc-input"
                  value={albumId}
                  disabled={busy}
                  onChange={(e) => setAlbumId(e.target.value)}
                >
                  <option value="">{t('upload.import.albumNone')}</option>
                  {albums.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </>
            )}

            {allTags.length > 0 && (
              <>
                <span className="sc-label sc-upload__field">
                  {t('scores.explore.tag')}{' '}
                  <span className="sc-upload__optional">({t('scores.request.optional')})</span>
                  <span className="sc-counter">
                    {tagIds.length}/{MAX_TAGS}
                  </span>
                </span>
                <div className="sc-tagpick" role="group" aria-label={t('scores.explore.tag')}>
                  {allTags.map((tag) => {
                    const active = tagIds.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        aria-pressed={active}
                        className={`sc-tagpick__opt ${active ? 'is-active' : ''}`}
                        disabled={busy || (!active && tagIds.length >= MAX_TAGS)}
                        onClick={() => toggleTag(tag.id)}
                      >
                        {tag.name}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            <span className="sc-label sc-upload__field">{t('upload.sourceType')}</span>
            <div className="sc-segment" role="radiogroup" aria-label={t('upload.sourceType')}>
              {SOURCE_TYPES.map((type) => (
                <button
                  key={type}
                  type="button"
                  role="radio"
                  aria-checked={sourceType === type}
                  className={`sc-segment__opt ${sourceType === type ? 'is-active' : ''}`}
                  disabled={busy}
                  onClick={() => setChosenSource(type)}
                >
                  {OMR_SOURCE_LABELS[type]}
                </button>
              ))}
            </div>
            {!chosenSource && detectedKind && (
              <p className="sc-upload__hint">
                {detectedKind === 'scan' ? t('upload.sourceDetected.scan') : t('upload.sourceDetected.vector')}
              </p>
            )}

            {plan && (
              <p className="sc-upload__hint sc-upload__quota">
                {remaining == null
                  ? t('upload.quota.unlimitedMonth', { max: perJob })
                  : t('upload.quota.summary', { remaining, limit: monthlyLimit ?? 0, max: perJob })}
              </p>
            )}
            {quota && (
              <div className="sc-error sc-upload__quota-error" role="alert">
                <span>{quota.message}</span>
                <button
                  type="button"
                  className="sc-btn sc-btn--sm"
                  onClick={() =>
                    showPlanLimit({
                      metric: quota.metric,
                      limit: quota.limit,
                      used: quota.metric === 'OMR_PAGES' ? (plan?.omrPagesUsed ?? 0) : totalPages,
                      upgradeTo: null,
                    })
                  }
                >
                  {t('upload.quota.seePlans')}
                </button>
              </div>
            )}

            {(busy || inspecting) && (
              <div className="sc-upload__progress" aria-live="polite">
                {uploading && (
                  <div
                    className="sc-progress sc-progress--wide"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progress}
                    aria-label={t('upload.progressLabel')}
                  >
                    <div className="sc-progress__bar" style={{ width: `${progress}%` }} />
                  </div>
                )}
                <span>
                  {uploading
                    ? t('upload.uploading', { progress })
                    : preparing
                      ? t('upload.preparing')
                      : t('upload.inspecting')}
                </span>
              </div>
            )}

            <button type="submit" className="sc-btn sc-btn--primary sc-upload__submit" disabled={!canSubmit}>
              {busy ? t('upload.uploadingShort') : t('upload.start')}
            </button>
            {omrConfig?.externalAiCheck && <p className="sc-upload__hint">{t('upload.externalAiNote')}</p>}
          </aside>
        </form>

        <CreateGuide variant="scan" />
        {duplicateDialog}
      </main>
    </div>
  );
}
