import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { ScoreDocument } from '../../editor/core/ScoreDocument';
import type { ScoreEditor } from '../../editor/core/useScoreEditor';
import { harmoniesOf, readChord, replaceHarmonies } from '../../editor/notation/harmony';
import { t } from '../../../i18n/core';
import { suggestionApi } from '../../../services';
import type { SuggestionDetail } from '../../../types';
import { chordStatus, clearedChords, diffChords, draftNoteIds } from './aiChords';
import type { AiChordItem, AiChordStatus } from './aiChords';
import type { AiChordMark } from './aiChordHighlight';

/** Một hợp âm AI kèm tình trạng hiện tại trên bản nhạc. */
export interface AiChordRow extends AiChordItem {
  status: AiChordStatus;
  /** Hợp âm đang ghi ở nốt ("" nếu đã xóa). */
  now: string;
}

export interface AiChordDraft {
  suggestion: SuggestionDetail;
  /** Phiên bản lúc nạp gợi ý: lưu xong (phiên bản lớn hơn) thì đề xuất được đánh dấu đã áp dụng. */
  startVersion: number;
  items: AiChordItem[];
  /** Hợp âm cũ bị gỡ vì gợi ý lại đặt hợp âm mới ở nốt khác: "Bỏ gợi ý" trả lại nếu nốt vẫn trống. */
  cleared: { id: string; beforeHarmonies: Element[] }[];
  /** Phương án đang nạp (1 = A) và tổng số phương án AI đưa ra. */
  option: number;
  optionCount: number;
}

interface Options {
  doc: ScoreDocument;
  editor: ScoreEditor;
  canEdit: boolean;
  /** Không nạp được làm bản nháp (đề xuất lỗi thời, đã đóng...): mở trang duyệt đề xuất thay thế. */
  onFallback: (suggestionId: string) => void;
  /** Tên người khác trong phiên đang mở bản nháp hợp âm AI (null nếu không ai): khi đó chưa cho mở bản nháp. */
  otherReviewer?: string | null;
}

export interface AiChordDraftState {
  draft: AiChordDraft | null;
  loading: boolean;
  rows: AiChordRow[];
  /** Hợp âm AI còn trên bản nhạc, để tô trên canvas. */
  marks: AiChordMark[];
  /** Tải đề xuất hợp âm `suggestionId` và nạp vào bản nhạc thành một bước sửa (chưa lưu). */
  start: (suggestionId: string) => Promise<void>;
  /**
   * Gỡ các hợp âm AI còn nguyên (một bước sửa), đóng đề xuất (từ chối) và thoát chế độ bản nháp. Trả false nếu không gỡ
   * được (ô đang bị người khác giữ).
   */
  discard: () => Promise<boolean>;
  /** Đổi sang phương án `option` (1 = A): thay toàn bộ hợp âm AI bằng của phương án đó trong một bước sửa. */
  switchOption: (option: number) => Promise<void>;
  /** Đang tải / đổi phương án. */
  switching: boolean;
  /**
   * Gỡ hợp âm AI khỏi bản nhạc và thoát chế độ bản nháp nhưng giữ đề xuất còn mở (server không cho mở vì người khác vừa
   * mở trước): mở lại được sau.
   */
  drop: () => void;
}

const NO_ROWS: AiChordRow[] = [];

/** Hợp âm AI gợi ý được nạp làm bản nháp trong trình chỉnh sửa (hướng A: chỉ thành phiên bản mới khi người dùng lưu). */
export function useAiChordDraft({
  doc,
  editor,
  canEdit,
  onFallback,
  otherReviewer = null,
}: Options): AiChordDraftState {
  const [loaded, setDraft] = useState<AiChordDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [switching, setSwitching] = useState(false);
  const applyingRef = useRef(false);
  // Bản nhạc ngay trước khi nạp gợi ý (để so từng phương án với cùng một gốc) và các phương án đã tải
  const pristineRef = useRef<ScoreDocument | null>(null);
  const optionDocsRef = useRef(new Map<number, ScoreDocument>());
  // CH-12: bản nhạc chưa có thay đổi chưa lưu khi nạp gợi ý; bỏ gợi ý mà nội dung trở lại đúng như trước thì coi như
  // không có gì để lưu (không báo "Có thay đổi chưa lưu", rời trang không bị hỏi)
  const startedCleanRef = useRef(false);
  const { applyEdit, version, dirty, canUndo, canRedo, finishSuggestion, holdAutosave, pinNotes } = editor;

  const loadedRows = useMemo<AiChordRow[]>(() => {
    void editor.revision; // DOM sửa tại chỗ: tính lại sau mỗi lần sửa
    return loaded ? loaded.items.map((item) => ({ ...item, ...chordStatus(doc, item) })) : [];
  }, [loaded, doc, editor.revision]);

  // Phiên đồng chỉnh sửa không cấp được khóa (ô đang bị người khác giữ): ô được trả về bản của server và lệnh nạp bị bỏ
  // khỏi lịch sử. Khác với người dùng tự xóa hết (còn bước hoàn tác) hay hoàn tác lệnh nạp (còn bước làm lại). Khi đó
  // coi như không có bản nháp (suy ra lúc render, không cần đặt lại state).
  const reverted = loadedRows.length > 0 && loadedRows.every((r) => r.status === 'removed') && !canUndo && !canRedo;
  const draft = reverted ? null : loaded;
  const rows = reverted ? NO_ROWS : loadedRows;
  useEffect(() => {
    if (reverted) toast.warn(t('chords.draft.blocked'));
  }, [reverted]);

  // Đồng chỉnh sửa: server tự lưu phiên khi yên 30 giây, nên nghe thử / xem lâu một chút là bản nháp đã thành phiên bản
  // mới (và đề xuất bị đánh dấu đã áp dụng) dù chưa bấm Lưu. Còn bản nháp thì giữ không cho tự lưu.
  const hasDraft = draft !== null;
  useEffect(() => {
    holdAutosave(hasDraft);
  }, [hasDraft, holdAutosave]);
  useEffect(() => () => holdAutosave(false), [holdAutosave]);
  // Giữ khóa các ô có hợp âm AI suốt lúc mở bản nháp: người khác không chen vào sửa được, nên bỏ / bị gỡ bản nháp (kể cả
  // khi rời trang) luôn trả lại được, hợp âm AI không bị lưu theo phiên
  useEffect(() => {
    pinNotes(draftNoteIds(draft));
  }, [draft, pinNotes]);
  useEffect(() => () => pinNotes([]), [pinNotes]);

  const marks = useMemo<AiChordMark[]>(
    () => rows.filter((r) => r.status !== 'removed').map((r) => ({ id: r.id, text: r.now })),
    [rows],
  );

  const start = useCallback(
    async (suggestionId: string) => {
      if (!canEdit) {
        onFallback(suggestionId);
        return;
      }
      if (otherReviewer !== null) {
        toast.info(t('chords.draft.busy', { name: otherReviewer }));
        return;
      }
      setLoading(true);
      try {
        const [detailRes, xml] = await Promise.all([
          suggestionApi.get(suggestionId),
          suggestionApi.content(suggestionId),
        ]);
        const suggestion = detailRes.data.result;
        const usable =
          suggestion.status === 'OPEN' &&
          suggestion.source === 'CHORD_GENERATION' &&
          suggestion.canDecide &&
          !suggestion.stale &&
          !suggestion.structural;
        if (!usable) {
          toast.info(t('chords.draft.cannotDraft'));
          onFallback(suggestionId);
          return;
        }
        if (suggestion.baseVersion !== version) {
          toast.info(t('chords.draft.outdated'));
          onFallback(suggestionId);
          return;
        }
        const proposed = ScoreDocument.parse(xml);
        pristineRef.current = ScoreDocument.parse(doc.serialize());
        startedCleanRef.current = !dirty;
        optionDocsRef.current = new Map([[1, proposed]]);
        const items = diffChords(doc, proposed);
        const cleared = clearedChords(doc, proposed);
        if (items.length === 0) {
          toast.info(t('chords.draft.nothingNew'));
          onFallback(suggestionId);
          return;
        }
        const result = replaceHarmonies(
          doc,
          [
            ...items.map((i) => ({ id: i.id, harmonies: i.aiHarmonies })),
            ...cleared.map((c) => ({ id: c.id, harmonies: [] })),
          ],
          { key: 'editor.cmd.chord.ai' },
        );
        if (!applyEdit(result)) {
          toast.warn(t('chords.draft.blocked'));
          return;
        }
        setDraft({
          suggestion,
          startVersion: version,
          items,
          cleared,
          option: 1,
          optionCount: Math.max(1, suggestion.optionCount ?? 1),
        });
        toast.success(t('chords.draft.loaded', { count: items.length }));
      } catch {
        toast.error(t('chords.draft.loadFailed'));
      } finally {
        setLoading(false);
      }
    },
    [canEdit, onFallback, otherReviewer, doc, version, applyEdit, dirty],
  );

  /** Trả các nốt AI còn nguyên (và hợp âm cũ bị gỡ) về như trước khi nạp, một bước sửa. False nếu không sửa được. */
  const revert = useCallback(
    (d: AiChordDraft, current: AiChordRow[]) => {
      const untouched = current.filter((r) => r.status === 'ai');
      const restore = d.cleared.filter((c) => doc.getInfo(c.id) && !readChord(doc, c.id));
      if (untouched.length === 0 && restore.length === 0) return true;
      const result = replaceHarmonies(
        doc,
        [
          ...untouched.map((r) => ({ id: r.id, harmonies: r.beforeHarmonies })),
          ...restore.map((c) => ({ id: c.id, harmonies: c.beforeHarmonies })),
        ],
        { key: 'editor.cmd.chord.aiDiscard' },
      );
      return applyEdit(result);
    },
    [doc, applyEdit],
  );

  const discard = useCallback(async () => {
    if (!draft) return true;
    if (!revert(draft, rows)) {
      toast.warn(t('chords.draft.blocked'));
      return false;
    }
    setDraft(null);
    if (startedCleanRef.current && pristineRef.current && doc.serialize() === pristineRef.current.serialize()) {
      finishSuggestion();
    }
    try {
      await suggestionApi.reject(draft.suggestion.id);
    } catch {
      // gỡ khỏi bản nhạc là chính; đề xuất còn mở thì vẫn đóng được ở tab Đề xuất
    }
    toast.success(t('chords.draft.discarded'));
    return true;
  }, [draft, rows, doc, revert, finishSuggestion]);

  const drop = useCallback(() => {
    if (!draft) return;
    revert(draft, rows);
    setDraft(null);
  }, [draft, rows, revert]);

  // Rời trang khi còn bản nháp (Back, đóng tab, rời trình chỉnh sửa không qua hộp hỏi): gỡ hợp âm AI ngay để phiên đồng
  // chỉnh sửa không lưu chúng khi đóng phiên. Đề xuất vẫn mở, lần sau mở lại được bản nháp.
  const abandonRef = useRef<() => void>(() => {});
  const abandonedRef = useRef(false);
  useEffect(() => {
    abandonRef.current = () => {
      if (!draft || abandonedRef.current) return;
      abandonedRef.current = true;
      revert(draft, rows);
    };
  });
  useEffect(() => {
    const onPageHide = () => abandonRef.current();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      abandonRef.current();
    };
  }, []);

  const switchOption = useCallback(
    async (option: number) => {
      const pristine = pristineRef.current;
      if (!draft || !pristine || option === draft.option || option < 1 || option > draft.optionCount) return;
      setSwitching(true);
      try {
        let proposed = optionDocsRef.current.get(option);
        if (!proposed) {
          proposed = ScoreDocument.parse(await suggestionApi.content(draft.suggestion.id, option));
          optionDocsRef.current.set(option, proposed);
        }
        const items = diffChords(pristine, proposed);
        const cleared = clearedChords(pristine, proposed);
        // Mọi nốt phương án cũ hoặc mới chạm tới: nhận hợp âm của phương án mới, không thì trả về như trước khi nạp
        const next = new Map<string, Element[]>();
        for (const id of [...draft.items.map((i) => i.id), ...draft.cleared.map((c) => c.id)]) {
          next.set(id, harmoniesOf(pristine, id));
        }
        for (const c of cleared) next.set(c.id, []);
        for (const item of items) next.set(item.id, item.aiHarmonies);
        const result = replaceHarmonies(
          doc,
          [...next].map(([id, harmonies]) => ({ id, harmonies })),
          { key: 'editor.cmd.chord.aiOption', params: { option: String.fromCharCode(64 + option) } },
        );
        if (!applyEdit(result)) {
          toast.warn(t('chords.draft.blocked'));
          return;
        }
        setDraft({ ...draft, items, cleared, option });
      } catch {
        toast.error(t('chords.draft.loadFailed'));
      } finally {
        setSwitching(false);
      }
    },
    [draft, doc, applyEdit],
  );

  // Lưu xong (phiên bản tăng, không còn thay đổi chờ gửi): đánh dấu đề xuất đã áp dụng vào phiên bản đó.
  // Nếu không còn hợp âm AI nào (đã xóa hết, hoặc khôi phục phiên bản cũ) thì chỉ thoát chế độ bản nháp.
  useEffect(() => {
    if (!draft || dirty || version <= draft.startVersion || applyingRef.current) return;
    const kept = rows.some((r) => r.status !== 'removed');
    setDraft(null);
    if (!kept) return;
    applyingRef.current = true;
    suggestionApi
      .markApplied(draft.suggestion.id, version)
      .then(() => toast.success(t('chords.draft.applied', { version })))
      .catch(() => toast.warn(t('chords.draft.appliedFailed')))
      .finally(() => {
        applyingRef.current = false;
      });
  }, [draft, dirty, version, rows]);

  return { draft, loading, rows, marks, start, discard, switchOption, switching, drop };
}
