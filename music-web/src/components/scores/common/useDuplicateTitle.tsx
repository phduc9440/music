import { useCallback, useState } from 'react';
import { toast } from 'react-toastify';
import { scoreApi } from '../../../services';
import type { ScoreSummary } from '../../../types';
import { UNTITLED_TITLE } from '../../../utils/score';
import { baseTitle, sameTitle, suggestTitle } from '../../../utils/duplicateTitle';
import DuplicateTitleDialog from './DuplicateTitleDialog';
import type { DuplicateChoice } from './DuplicateTitleDialog';
import { t } from '../../../i18n/core';

const PAGE_SIZE = 50; // trần của BE
const MAX_PAGES = 10;

/** Bản nhạc của tôi có tên chứa ``keyword``. Tìm cả hai dạng Unicode vì DB so chuỗi theo từng ký tự. */
const searchMine = async (keyword: string): Promise<ScoreSummary[]> => {
  const found = new Map<string, ScoreSummary>();
  for (const variant of new Set([keyword.normalize('NFC'), keyword.normalize('NFD')])) {
    for (let page = 0; page < MAX_PAGES; page++) {
      const { result } = (await scoreApi.list({ keyword: variant, page, size: PAGE_SIZE })).data;
      result.content.forEach((score) => found.set(score.id, score));
      if (page + 1 >= result.totalPages) break;
    }
  }
  return [...found.values()];
};

export interface TitleDecision {
  title: string;
  /** Bản cũ cần chuyển vào thùng rác sau khi tạo xong bản mới. */
  replaceId: string | null;
}

interface CheckOptions {
  /** Tên các bản sắp tạo cùng đợt, chưa có trên máy chủ. */
  taken?: string[];
  /** Bản cũ đã được chọn để thay trong cùng đợt. */
  replaced?: string[];
}

interface Pending {
  title: string;
  suggestion: string;
  replaceable: ScoreSummary[];
  resolve: (choice: DuplicateChoice | null) => void;
}

/** Hỏi người dùng khi tên bài trùng với bản đã có: đặt tên khác, thay bản cũ, hoặc giữ cả hai. */
export function useDuplicateTitle() {
  const [pending, setPending] = useState<Pending | null>(null);

  const close = useCallback(
    (choice: DuplicateChoice | null) => {
      pending?.resolve(choice);
      setPending(null);
    },
    [pending],
  );

  /** null: người dùng hủy. Tên "Untitled" là tên tạm nên không hỏi. */
  const checkTitle = useCallback(
    async (wanted: string, { taken = [], replaced = [] }: CheckOptions = {}): Promise<TitleDecision | null> => {
      let title = wanted;
      for (;;) {
        if (!title.trim() || sameTitle(title, UNTITLED_TITLE)) return { title, replaceId: null };
        let mine: ScoreSummary[];
        try {
          mine = await searchMine(baseTitle(title));
        } catch {
          return { title, replaceId: null }; // không tra được thì không chặn việc tạo bài
        }
        mine = mine.filter((score) => !replaced.includes(score.id));
        const matches = mine.filter((score) => sameTitle(score.title, title));
        if (matches.length === 0 && !taken.some((other) => sameTitle(other, title))) return { title, replaceId: null };

        const current = title;
        const choice = await new Promise<DuplicateChoice | null>((resolve) =>
          setPending({
            title: current,
            suggestion: suggestTitle(current, [...taken, ...mine.map((score) => score.title)]),
            // Bản trong kho mẫu chỉ quản trị viên xóa được
            replaceable: matches.filter((score) => !score.isOfficial),
            resolve,
          }),
        );
        if (!choice) return null;
        if (choice.action === 'keep') return { title, replaceId: null };
        if (choice.action === 'replace') return { title, replaceId: choice.scoreId };
        title = choice.title; // tên mới cũng phải kiểm lại
      }
    },
    [],
  );

  /** Chuyển bản cũ vào thùng rác; gọi sau khi bản mới đã tạo xong để lỗi giữa chừng không làm mất bài. */
  const removeReplaced = useCallback(async (scoreId: string | null) => {
    if (!scoreId) return;
    try {
      await scoreApi.remove(scoreId);
      toast.info(t('upload.duplicate.replaced'));
    } catch {
      toast.error(t('upload.duplicate.replaceFailed'));
    }
  }, []);

  const duplicateDialog = pending && <DuplicateTitleDialog key={pending.title} {...pending} onClose={close} />;

  return { checkTitle, removeReplaced, duplicateDialog };
}
