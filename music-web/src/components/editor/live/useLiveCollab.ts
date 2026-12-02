import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { errorCodeMessage, t } from '../../../i18n/core';
import type { LiveSelection, LiveStatus } from '../../../types';
import type { ScoreDocument } from '../core/ScoreDocument';
import { LiveSession, revokesAiDraft, type LiveState } from './LiveSession';

/** Cầu nối từ phiên đồng bộ sang editor; editor gắn vào khi mount. */
export interface LiveBindings {
  onDocChanged: (touched: ReadonlySet<string> | 'all') => void;
  onVersion: (version: number, mine: boolean) => void;
  onNotice: (text: string) => void;
}

export interface LiveCollab {
  /** Đang bật chế độ đồng chỉnh sửa (đã tạo phiên). */
  active: boolean;
  state: LiveState;
  session: LiveSession | null;
  /** Có người khác (hoặc tab khác của mình) đang cùng sửa. */
  othersEditing: boolean;
  /** Tạm rời phiên cho việc server chỉ làm khi không còn phiên (khôi phục phiên bản); xong gọi resume. */
  suspend: () => Promise<void>;
  resume: () => void;
  /** Editor gắn (hoặc gỡ bằng null) nơi nhận thay đổi từ người khác. */
  bind: (bindings: LiveBindings | null) => void;
  /**
   * Tăng mỗi lần server không cho giữ bản nháp hợp âm AI nữa: người khác vừa mở trước, hoặc đã chặn người khác quá 15
   * phút (0 = chưa lần nào). Editor gỡ bản nháp, gợi ý vẫn mở.
   */
  draftRevoked: number;
}

const IDLE: LiveState = {
  status: 'off' satisfies LiveStatus,
  participants: [],
  selfSessionId: null,
  locks: null,
  pending: 0,
  unsaved: false,
};

interface Options {
  scoreId: string;
  doc: ScoreDocument | null;
  enabled: boolean;
  /** Vùng chọn hiện tại để gửi kèm nhịp tim. */
  getSelection: () => LiveSelection | null;
}

/** Tạo và dọn phiên đồng chỉnh sửa theo `enabled`; trạng thái phiên được đẩy vào React state. */
/** Mã lỗi BE khi quyền chia sẻ của mình vừa đổi trong lúc đang cùng sửa. */
const LIVE_ACCESS_CHANGED = 3128;

export function useLiveCollab({ scoreId, doc, enabled, getSelection }: Options): LiveCollab {
  const [state, setState] = useState<LiveState>(IDLE);
  const [session, setSession] = useState<LiveSession | null>(null);
  const [suspended, setSuspended] = useState(false);
  const [draftRevoked, setDraftRevoked] = useState(0);
  const bindings = useRef<LiveBindings | null>(null);
  const bind = useCallback((next: LiveBindings | null) => {
    bindings.current = next;
  }, []);
  const selectionRef = useRef(getSelection);
  useEffect(() => {
    selectionRef.current = getSelection;
  });

  useEffect(() => {
    if (!enabled || suspended || !doc) return;
    const created = new LiveSession(scoreId, doc, true, {
      onState: setState,
      onDocChanged: (touched) => bindings.current?.onDocChanged(touched),
      onVersion: (version, mine) => bindings.current?.onVersion(version, mine),
      onNotice: (key, params) => bindings.current?.onNotice(t(key, params)),
      onServerError: (error) => {
        toast.error(errorCodeMessage(error.code, error.message) ?? error.message, { toastId: `live-${error.code}` });
        // Chủ vừa đổi quyền của mình (C-05): tải lại để nhận quyền mới (thành chỉ xem, hoặc vào lại phiên)
        if (error.code === LIVE_ACCESS_CHANGED) window.setTimeout(() => window.location.reload(), 1500);
        if (revokesAiDraft(error.code)) setDraftRevoked((n) => n + 1);
      },
      getSelection: () => selectionRef.current(),
    });
    setSession(created);
    created.start();
    return () => {
      setSession(null);
      setState(IDLE);
      void created.stop();
    };
  }, [enabled, suspended, doc, scoreId]);

  const suspend = useCallback(async () => {
    await session?.stop(); // gửi "leave" xong rồi mới cho gọi API
    setSuspended(true);
  }, [session]);
  const resume = useCallback(() => setSuspended(false), []);
  const othersEditing = state.participants.some((p) => p.editing && p.sessionId !== state.selfSessionId);

  return useMemo(
    () => ({ active: session !== null, state, session, othersEditing, suspend, resume, bind, draftRevoked }),
    [session, state, othersEditing, suspend, resume, bind, draftRevoked],
  );
}
