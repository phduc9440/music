/**
 * Phía client của đồng chỉnh sửa: giữ bản sao "đã được server xác nhận" của từng ô, hàng đợi thao tác (mỗi lúc chỉ một
 * thao tác đang bay, nên thứ tự luôn khớp với server), và áp dụng thao tác của người khác vào {@link ScoreDocument}.
 * Server là nguồn đúng duy nhất: thao tác bị từ chối thì ô được trả về bản của server. Không phụ thuộc React.
 */
import type { EditCommand } from '../core/commands';
import type { ScoreDocument } from '../core/ScoreDocument';
import type {
  LiveError,
  LiveJoinResult,
  LiveLockResult,
  LiveLocks,
  LiveMeasureChange,
  LiveMeasureRef,
  LiveMeasureXml,
  LiveOp,
  LiveParticipant,
  LivePresence,
  LiveRejected,
  LiveSelection,
  LiveStatus,
  LiveVersion,
} from '../../../types';
import { LiveClient, type LiveHandlers } from './LiveClient';
import { displayName } from './presence';
import { t } from '../../../i18n/core';

/** Sau chừng này (ms) không đụng tới, ô đang giữ khóa mà không còn được chọn sẽ được nhả. */
const RELEASE_IDLE_MS = 5_000;
/** Gom các lần đổi vùng chọn liên tiếp thành một yêu cầu khóa. */
const LOCK_DEBOUNCE_MS = 150;

/** Các phần tử trong <attributes> mà thay đổi chúng là thay đổi cấu trúc (khớp `LiveDocument.contextSignature` ở BE). */
const CONTEXT_TAGS = new Set(['divisions', 'key', 'time', 'clef', 'staves', 'transpose']);

/** Chờ sau lần đổi vùng chọn cuối cùng rồi mới báo cho người khác (ms). */
const PRESENCE_DEBOUNCE_MS = 250;

/**
 * Mã thao tác duy nhất, tối đa 36 ký tự (server và cột `score_live_ops.op_id` chỉ nhận chừng đó, duy nhất toàn bảng).
 * `randomUUID` chỉ có trong ngữ cảnh bảo mật (https, localhost); mở qua http thường thì ghép 16 byte ngẫu nhiên.
 */
export const newOpId = (): string => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

/** Chờ tối đa chừng này (ms) để server báo phiên bản mới sau khi bấm Lưu. */
const SAVE_WAIT_MS = 8000;
/** Server nhận tối đa chừng này ô trong một lần xin / nhả khóa hay một gói thao tác theo ô (MAX_LOCK_KEYS). */
const MAX_LOCK_KEYS = 64;

/**
 * Mã lỗi server buộc gỡ bản nháp hợp âm AI đang mở (gợi ý vẫn mở): 3125 người khác vừa mở bản nháp trước, 3120 bản nháp
 * đã chặn người cùng sửa quá 15 phút, 3119 máy chủ khởi động lại và đã trả bản nhạc về phiên bản đã lưu.
 */
export const revokesAiDraft = (code: number): boolean => code === 3125 || code === 3120 || code === 3119;

/** Các ô (không trùng, theo thứ tự gặp) chứa các nốt `ids`; id không còn trong bản nhạc thì bỏ qua. */
export function measureRefsOf(doc: ScoreDocument, ids: Iterable<string>): LiveMeasureRef[] {
  const seen = new Set<string>();
  const refs: LiveMeasureRef[] = [];
  for (const id of ids) {
    const info = doc.getInfo(id);
    if (!info) continue;
    const key = measureKey(info.partIndex, info.measureIndex);
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ partIndex: info.partIndex, measureIndex: info.measureIndex });
  }
  return refs;
}

/** Chia danh sách thành từng nhóm tối đa `size` phần tử. */
function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export const measureKey = (partIndex: number, measureIndex: number): string => `${partIndex}:${measureIndex}`;

export interface LiveState {
  status: LiveStatus;
  participants: LiveParticipant[];
  selfSessionId: string | null;
  locks: LiveLocks | null;
  /** Số thao tác chưa được server xác nhận. */
  pending: number;
  /** Có thay đổi đã đồng bộ nhưng chưa thành phiên bản. */
  unsaved: boolean;
}

export interface SessionCallbacks {
  onState: (state: LiveState) => void;
  /** Tài liệu vừa bị người khác (hoặc server) đổi: `'all'` nếu đổi cấu trúc, ngược lại là khóa các ô đã đổi. */
  onDocChanged: (touched: ReadonlySet<string> | 'all') => void;
  /** `mine`: phiên bản này là kết quả lần bấm Lưu của chính người dùng (không phải tự lưu hay người khác lưu). */
  onVersion: (version: number, mine: boolean) => void;
  /** Báo người dùng bằng khóa dịch; `error` là lỗi từ server. */
  onNotice: (key: string, params?: Record<string, string | number>) => void;
  onServerError: (error: LiveError) => void;
  getSelection: () => LiveSelection | null;
}

/** Phần của {@link LiveClient} mà phiên dùng tới; test thay bằng bản giả để không cần máy chủ STOMP. */
export type LiveTransport = Pick<
  LiveClient,
  'start' | 'stop' | 'connected' | 'join' | 'presence' | 'lock' | 'ops' | 'save' | 'hold'
>;

export type LiveTransportFactory = (
  scoreId: string,
  handlers: LiveHandlers,
  currentSelection: () => LiveSelection | null,
) => LiveTransport;

const stompTransport: LiveTransportFactory = (scoreId, handlers, currentSelection) =>
  new LiveClient(scoreId, handlers, currentSelection);

interface QueuedOp {
  opId: string;
  /** Null: thao tác cấu trúc. */
  measures: Array<{ ref: LiveMeasureRef; afterXml: string }> | null;
  structuralXml: string | null;
}

const serializer = new XMLSerializer();

function parseMeasure(xml: string): Element {
  return new DOMParser().parseFromString(xml, 'application/xml').documentElement;
}

function contextSignature(measure: Element): string {
  const parts: string[] = [];
  for (const attrs of Array.from(measure.children).filter((c) => c.tagName === 'attributes')) {
    for (const child of Array.from(attrs.children)) {
      if (CONTEXT_TAGS.has(child.tagName)) parts.push(serializer.serializeToString(child));
    }
  }
  return parts.join('|');
}

/** Lệnh đổi cấu trúc (đổi đầu file, số ô/part, hoặc khóa/nhịp/khuông/khóa nhạc của một ô) cần khóa cả bài. */
export function isStructural(command: EditCommand): boolean {
  if (command.head || command.parts) return true;
  return command.snapshots.some((s) => contextSignature(s.before) !== contextSignature(s.after));
}

export class LiveSession {
  private readonly client: LiveTransport;
  private link: 'connecting' | 'online' | 'offline' = 'connecting';
  private participants: LiveParticipant[] = [];
  private locks: LiveLocks | null = null;
  private selfSessionId: string | null = null;
  private awaitingJoin = false;
  private seq = -1;
  private unsaved = false;
  /** Đang giữ không cho server tự lưu khi yên (bản nháp hợp âm AI chưa duyệt); gửi lại mỗi lần vào lại phiên. */
  private autosaveHeld = false;
  /** Đã thôi giữ nhưng chưa báo server: đợi các thao tác đang chờ (gỡ hợp âm AI) được xác nhận xong mới báo. */
  private releasePending = false;
  /** Phiên bản server đang giữ (lúc vào phiên / lần lưu gần nhất), -1 khi chưa biết. */
  private version = -1;
  /** Đang chờ phiên bản mới sau khi người dùng bấm Lưu (server chỉ phát phiên bản, không nói ai lưu). */
  private saveTimer: number | null = null;
  /** Mã băm và XML do server xác nhận, theo part rồi theo ô. */
  private hashes: string[][] = [];
  private confirmed = new Map<string, string>();
  private queue: QueuedOp[] = [];
  private inFlight: QueuedOp | null = null;
  private waitingLock = false;
  private desired: LiveMeasureRef[] = [];
  /** Các ô giữ khóa bất kể vùng chọn (ô có hợp âm AI của bản nháp đang mở: lúc nào cũng gỡ được bản nháp). */
  private pinned: LiveMeasureRef[] = [];
  private lastWanted = new Map<string, number>();
  private lockTimer: number | null = null;
  private presenceTimer: number | null = null;
  private stopped = false;
  private readonly scoreId: string;
  private readonly doc: ScoreDocument;
  private readonly canEdit: boolean;
  private readonly cb: SessionCallbacks;

  constructor(
    scoreId: string,
    doc: ScoreDocument,
    canEdit: boolean,
    cb: SessionCallbacks,
    createTransport: LiveTransportFactory = stompTransport,
  ) {
    this.scoreId = scoreId;
    this.doc = doc;
    this.canEdit = canEdit;
    this.cb = cb;
    this.client = createTransport(
      scoreId,
      {
        onConnect: () => this.join(),
        onDisconnect: () => this.setLink('offline'),
        onJoin: (r) => this.onJoin(r),
        onPresence: (p) => this.onPresence(p),
        onLocks: (l) => this.onLocks(l),
        onLockResult: (r) => this.onLockResult(r),
        onOp: (op) => this.onOp(op),
        onRejected: (r) => this.onRejected(r),
        onVersion: (v) => this.onVersion(v),
        onError: (e) => {
          // Lưu bị từ chối (ví dụ có người đang xem bản nháp hợp âm AI): thôi chờ, để lần lưu sau không bị nhận là của mình
          if (this.saveTimer !== null) {
            window.clearTimeout(this.saveTimer);
            this.saveTimer = null;
          }
          this.cb.onServerError(e);
        },
      },
      cb.getSelection,
    );
  }

  start(): void {
    this.client.start();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.lockTimer !== null) window.clearTimeout(this.lockTimer);
    if (this.presenceTimer !== null) window.clearTimeout(this.presenceTimer);
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    await this.client.stop();
  }

  // ------------------------------------------------------------------ giao diện cho editor

  /** Tên người đang giữ khóa một trong các ô mà lệnh chạm tới (không phải mình), hoặc null nếu tự do sửa. */
  heldByOther(command: EditCommand): string | null {
    const mine = this.selfSessionId;
    const locks = this.locks;
    if (!locks) return null;
    const holderOf = (sessionId: string) => {
      const holder = this.participants.find((p) => p.sessionId === sessionId);
      return holder ? displayName(holder) : t('live.presence.anonymous');
    };
    if (locks.wholeHolder && locks.wholeHolder !== mine) return holderOf(locks.wholeHolder);
    for (const s of command.snapshots) {
      const entry = locks.locks.find(
        (l) => l.partIndex === s.partIndex && l.measureIndex === s.measureIndex && l.sessionId !== mine,
      );
      if (entry) return holderOf(entry.sessionId);
    }
    return null;
  }

  /** Ghi nhận lệnh vừa áp dụng cục bộ (`undo`: lệnh vừa được hoàn tác nên nội dung gửi là bản `before`). */
  enqueue(command: EditCommand, direction: 'do' | 'undo' | 'redo'): void {
    if (!this.canEdit) return;
    if (isStructural(command)) {
      this.queue.push({ opId: newOpId(), measures: null, structuralXml: this.doc.serialize() });
    } else {
      const measures = command.snapshots.map((s) => ({
        ref: { partIndex: s.partIndex, measureIndex: s.measureIndex },
        afterXml: serializer.serializeToString(direction === 'undo' ? s.before : s.after),
      }));
      // Server nhận tối đa MAX_LOCK_KEYS ô mỗi gói: lệnh chạm nhiều ô hơn (nạp / gỡ hợp âm AI cả bài dài...) chia thành
      // nhiều gói; các ô độc lập nhau nên không cần khóa cả bài như thao tác cấu trúc
      for (const part of chunks(measures, MAX_LOCK_KEYS)) {
        this.queue.push({ opId: newOpId(), measures: part, structuralXml: null });
      }
    }
    this.publishState();
    this.pump();
  }

  /** Vùng chọn hiện tại: các ô cần giữ khóa. */
  setFocus(refs: LiveMeasureRef[]): void {
    this.announceSelection();
    this.desired = refs;
    const now = Date.now();
    refs.forEach((r) => this.lastWanted.set(measureKey(r.partIndex, r.measureIndex), now));
    this.scheduleLockSync();
  }

  save(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    // Không có gì để lưu thì server không phát phiên bản nào: hết hạn chờ thì báo, và không nhận nhầm lần tự lưu sau đó
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      if (!this.stopped && !this.unsaved) this.cb.onNotice('editor.flash.nothingToSave');
    }, SAVE_WAIT_MS);
    this.client.save();
  }

  /**
   * Giữ khóa các ô `refs` cho tới khi gọi lại với danh sách khác (rỗng = thôi giữ), không phụ thuộc vùng chọn. Bản nháp
   * hợp âm AI giữ các ô của mình để người khác không chen vào sửa, nhờ vậy lúc bỏ / bị gỡ bản nháp luôn trả lại được.
   */
  pin(refs: LiveMeasureRef[]): void {
    this.pinned = refs;
    const now = Date.now();
    refs.forEach((r) => this.lastWanted.set(measureKey(r.partIndex, r.measureIndex), now));
    this.scheduleLockSync();
  }

  /** Đợi gửi xong mọi thao tác đang chờ (tối đa `timeoutMs`); false nếu hết giờ hoặc phiên đã dừng. */
  waitSent(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve) => {
      const tick = () => {
        if (this.queue.length === 0 && this.inFlight === null) resolve(true);
        else if (this.stopped || Date.now() > deadline) resolve(false);
        else window.setTimeout(tick, 100);
      };
      tick();
    });
  }

  /**
   * Giữ (true) / nhả việc server tự lưu phiên khi yên: trong lúc giữ, thay đổi chỉ thành phiên bản khi bấm Lưu (hoặc khi
   * người cuối rời phiên). Chưa vào phiên thì gửi lúc vào xong.
   */
  holdAutosave(hold: boolean): void {
    if (this.autosaveHeld === hold) return;
    this.autosaveHeld = hold;
    this.releasePending = false;
    if (this.link !== 'online') return;
    // Thôi giữ ngay sau khi gỡ hợp âm AI: báo sau khi server nhận xong lệnh gỡ, không thì server có thể tự lưu bản nháp
    // trong khoảnh khắc giữa hai tin
    if (!hold && (this.queue.length > 0 || this.inFlight !== null)) this.releasePending = true;
    else this.client.hold(hold);
  }

  /**
   * Báo ngay vùng chọn mới cho người cùng sửa (như con trỏ của người khác trong Google Docs) thay vì đợi nhịp tim 15 giây.
   * Gộp các lần đổi liên tiếp (giữ phím mũi tên, kéo chọn) thành một tin; máy chủ chỉ phát lại khi vùng chọn thực sự đổi.
   */
  private announceSelection(): void {
    if (this.presenceTimer !== null) window.clearTimeout(this.presenceTimer);
    this.presenceTimer = window.setTimeout(() => {
      this.presenceTimer = null;
      if (!this.stopped) this.client.presence();
    }, PRESENCE_DEBOUNCE_MS);
  }

  // ------------------------------------------------------------------ kết nối

  private join(): void {
    if (this.stopped) return;
    this.setLink('connecting');
    this.awaitingJoin = true;
    this.client.join(this.canEdit, this.seq);
  }

  private onJoin(result: LiveJoinResult): void {
    if (result.scoreId !== this.scoreId || !this.awaitingJoin) return;
    this.awaitingJoin = false;
    this.selfSessionId = result.sessionId;
    if (this.inFlight) this.queue.unshift(this.inFlight); // gửi lại gói đang bay lúc mất mạng, server loại trùng theo opId
    this.inFlight = null;
    this.waitingLock = false;
    if (result.xml !== null) {
      this.loadFull(result.xml, result.hashes ?? []);
      this.cb.onDocChanged('all');
    } else {
      const touched = new Set<string>();
      let structural = false;
      for (const op of result.ops) structural = this.applyRemote(op, touched) || structural;
      if (touched.size > 0 || structural) this.cb.onDocChanged(structural ? 'all' : touched);
    }
    this.seq = result.seq;
    this.version = result.baseVersion;
    this.cb.onVersion(result.baseVersion, false);
    this.setLink('online');
    if (this.autosaveHeld) this.client.hold(true);
    this.scheduleLockSync();
    this.pump();
  }

  /** Nạp lại cả bài từ server và dựng lại bản sao xác nhận. */
  private loadFull(xml: string, hashes: string[][]): void {
    this.doc.restore(xml);
    this.loadMirror(xml, hashes);
  }

  /** Dựng lại bản sao xác nhận từ XML của server (không đụng tới tài liệu). */
  private loadMirror(xml: string, hashes: string[][]): void {
    this.hashes = hashes.map((row) => [...row]);
    this.confirmed.clear();
    const parsed = new DOMParser().parseFromString(xml, 'application/xml');
    Array.from(parsed.documentElement.children)
      .filter((c) => c.tagName === 'part')
      .forEach((part, p) => {
        Array.from(part.children)
          .filter((c) => c.tagName === 'measure')
          .forEach((m, i) => this.confirmed.set(measureKey(p, i), serializer.serializeToString(m)));
      });
  }

  // ------------------------------------------------------------------ nhận từ server

  private onPresence(presence: LivePresence): void {
    if (presence.scoreId !== this.scoreId) return;
    this.participants = presence.participants;
    this.publishState();
  }

  private onLocks(locks: LiveLocks): void {
    if (locks.scoreId !== this.scoreId) return;
    this.locks = locks;
    this.publishState();
    if (this.waitingLock) this.pump();
  }

  private onLockResult(result: LiveLockResult): void {
    if (result.scoreId !== this.scoreId || result.sessionId !== this.selfSessionId || result.released) return;
    if (!this.waitingLock) return;
    this.waitingLock = false;
    if (result.granted) {
      this.pump();
      return;
    }
    this.cb.onNotice('live.notice.locked', { name: result.heldByName ?? '' });
    this.revertPending();
  }

  private onOp(op: LiveOp): void {
    if (op.scoreId !== this.scoreId) return;
    if (this.inFlight && op.opId === this.inFlight.opId) {
      this.acknowledge(op);
      return;
    }
    if (op.seq <= this.seq) return; // đã nhận rồi
    if (op.seq !== this.seq + 1) {
      this.join(); // hụt gói: vào lại để nhận phần thiếu
      return;
    }
    const touched = new Set<string>();
    const structural = this.applyRemote(op, touched);
    this.seq = op.seq;
    this.unsaved = true;
    this.cb.onDocChanged(structural ? 'all' : touched);
    this.publishState();
  }

  /** Server xác nhận thao tác của mình: ghi nhận mã băm mới, không áp dụng lại vào tài liệu. */
  private acknowledge(op: LiveOp): void {
    this.record(op);
    this.seq = op.seq;
    this.unsaved = true;
    const wasStructural = this.inFlight?.measures === null;
    this.inFlight = null;
    if (wasStructural) this.client.lock([], true, true);
    this.publishState();
    this.pump();
  }

  private onRejected(rejected: LiveRejected): void {
    if (rejected.scoreId !== this.scoreId || !this.inFlight || rejected.opId !== this.inFlight.opId) return;
    if (rejected.reason === 'CONFLICT' || rejected.reason === 'LOCK_REQUIRED') {
      rejected.measures.forEach((m) => this.remember(m));
      this.cb.onNotice(rejected.reason === 'CONFLICT' ? 'live.notice.conflict' : 'live.notice.lockLost');
      this.revertPending();
      return;
    }
    // STALE / STRUCTURAL_REQUIRED / INVALID: bỏ hàng đợi và nạp lại cả bài từ server
    this.cb.onNotice(rejected.reason === 'INVALID' ? 'live.notice.invalid' : 'live.notice.resync');
    this.dropQueue();
    this.seq = -1;
    this.join();
  }

  private onVersion(version: LiveVersion): void {
    if (version.scoreId !== this.scoreId) return;
    this.unsaved = false;
    const mine = this.saveTimer !== null;
    if (mine) {
      window.clearTimeout(this.saveTimer!);
      this.saveTimer = null;
    }
    if (version.version === this.version && !version.closed) {
      // Thay đổi chỉ đưa bản nhạc về như cũ: server không tạo phiên bản mới, chỉ báo đã hết phần chưa lưu
      if (mine) this.cb.onNotice('editor.flash.nothingToSave');
      this.publishState();
      return;
    }
    this.version = version.version;
    this.cb.onVersion(version.version, mine);
    this.publishState();
  }

  // ------------------------------------------------------------------ áp dụng

  /** Áp một thao tác của người khác vào tài liệu; trả về true nếu là thao tác cấu trúc. */
  private applyRemote(op: LiveOp, touched: Set<string>): boolean {
    if (op.structuralXml !== null) {
      this.loadFull(op.structuralXml, op.structuralHashes ?? []);
      return true;
    }
    for (const m of op.measures) {
      this.doc.replaceMeasure(m.partIndex, m.measureIndex, parseMeasure(m.xml), false);
      this.remember(m);
      touched.add(measureKey(m.partIndex, m.measureIndex));
    }
    this.doc.reindex();
    return false;
  }

  private remember(m: LiveMeasureXml): void {
    this.confirmed.set(measureKey(m.partIndex, m.measureIndex), m.xml);
    if (this.hashes[m.partIndex]) this.hashes[m.partIndex][m.measureIndex] = m.hash;
  }

  private record(op: LiveOp): void {
    if (op.structuralXml !== null) {
      this.loadMirror(op.structuralXml, op.structuralHashes ?? []);
      return;
    }
    op.measures.forEach((m) => this.remember(m));
  }

  /** Trả các ô đang chờ gửi về bản server đã xác nhận rồi bỏ hàng đợi. */
  private revertPending(): void {
    const touched = new Set<string>();
    let structural = false;
    for (const op of [this.inFlight, ...this.queue]) {
      if (!op) continue;
      if (op.measures === null) structural = true;
      else op.measures.forEach((m) => touched.add(measureKey(m.ref.partIndex, m.ref.measureIndex)));
    }
    this.dropQueue();
    if (structural) {
      this.seq = -1;
      this.join();
      return;
    }
    for (const key of touched) {
      const xml = this.confirmed.get(key);
      const [p, i] = key.split(':').map(Number);
      if (xml) this.doc.replaceMeasure(p, i, parseMeasure(xml), false);
    }
    this.doc.reindex();
    this.cb.onDocChanged(touched);
  }

  private dropQueue(): void {
    this.queue = [];
    this.inFlight = null;
    this.waitingLock = false;
    this.publishState();
  }

  // ------------------------------------------------------------------ gửi

  private pump(): void {
    if (this.inFlight || this.queue.length === 0 || this.link !== 'online' || !this.selfSessionId) return;
    const next = this.queue[0];
    if (!this.holdsLocksFor(next)) {
      if (!this.waitingLock) {
        this.waitingLock = true;
        if (next.measures === null) this.client.lock([], true, false);
        else
          this.client.lock(
            next.measures.map((m) => m.ref),
            false,
            false,
          );
      }
      return;
    }
    this.queue.shift();
    this.inFlight = next;
    this.client.ops({
      opId: next.opId,
      baseSeq: this.seq,
      measures: next.measures === null ? null : next.measures.map((m) => this.change(m)),
      structural: next.structuralXml === null ? null : { afterXml: next.structuralXml },
    });
  }

  private change(m: { ref: LiveMeasureRef; afterXml: string }): LiveMeasureChange {
    return {
      ...m.ref,
      beforeHash: this.hashes[m.ref.partIndex]?.[m.ref.measureIndex] ?? '',
      afterXml: m.afterXml,
    };
  }

  private holdsLocksFor(op: QueuedOp): boolean {
    const locks = this.locks;
    if (!locks) return false;
    if (locks.wholeHolder === this.selfSessionId) return true;
    if (op.measures === null) return false;
    return op.measures.every((m) =>
      locks.locks.some(
        (l) =>
          l.sessionId === this.selfSessionId &&
          l.partIndex === m.ref.partIndex &&
          l.measureIndex === m.ref.measureIndex,
      ),
    );
  }

  // ------------------------------------------------------------------ khóa theo vùng chọn

  private scheduleLockSync(): void {
    if (this.lockTimer !== null) window.clearTimeout(this.lockTimer);
    this.lockTimer = window.setTimeout(() => this.syncLocks(), LOCK_DEBOUNCE_MS);
  }

  private syncLocks(): void {
    this.lockTimer = null;
    if (!this.canEdit || this.link !== 'online' || !this.selfSessionId) return;
    const mine = (this.locks?.locks ?? []).filter((l) => l.sessionId === this.selfSessionId);
    const desired = [...this.desired, ...this.pinned];
    const wanted = new Set(desired.map((r) => measureKey(r.partIndex, r.measureIndex)));
    for (const op of [this.inFlight, ...this.queue]) {
      op?.measures?.forEach((m) => wanted.add(measureKey(m.ref.partIndex, m.ref.measureIndex)));
    }
    const missing = desired.filter(
      (r) => !mine.some((l) => l.partIndex === r.partIndex && l.measureIndex === r.measureIndex),
    );
    for (const part of chunks(missing, MAX_LOCK_KEYS)) this.client.lock(part, false, false);
    const now = Date.now();
    const stale = mine.filter(
      (l) =>
        !wanted.has(measureKey(l.partIndex, l.measureIndex)) &&
        now - (this.lastWanted.get(measureKey(l.partIndex, l.measureIndex)) ?? 0) >= RELEASE_IDLE_MS,
    );
    const staleRefs = stale.map((l) => ({ partIndex: l.partIndex, measureIndex: l.measureIndex }));
    for (const part of chunks(staleRefs, MAX_LOCK_KEYS)) this.client.lock(part, false, true);
    if (mine.length > stale.length) this.lockTimer = window.setTimeout(() => this.syncLocks(), RELEASE_IDLE_MS);
  }

  // ------------------------------------------------------------------ trạng thái

  private setLink(link: 'connecting' | 'online' | 'offline'): void {
    this.link = link;
    this.publishState();
  }

  private publishState(): void {
    const pending = this.queue.length + (this.inFlight ? 1 : 0);
    if (this.releasePending && pending === 0 && this.link === 'online') {
      this.releasePending = false;
      this.client.hold(false);
    }
    const status: LiveStatus = this.link === 'online' ? (pending > 0 ? 'syncing' : 'synced') : this.link;
    this.cb.onState({
      status,
      participants: this.participants,
      selfSessionId: this.selfSessionId,
      locks: this.locks,
      pending,
      unsaved: this.unsaved,
    });
  }
}
