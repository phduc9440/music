import { useEffect, useRef, useState } from 'react';
import type { OpenSheetMusicDisplay, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import { t } from '../../../i18n/core';
import { normalizeNoteSizes } from '../../editor/core/osmdBridge';
import { measureRangeRules } from './measureRange';

interface Props {
  /** Nội dung MusicXML cần vẽ. */
  xml: string;
  /** Ô nhịp đầu cần vẽ (bắt đầu từ 1); bỏ trống thì vẽ từ đầu bản nhạc. */
  firstMeasure?: number | null;
  /** Ô nhịp cuối cần vẽ; bỏ trống thì vẽ đến hết bản nhạc. */
  lastMeasure?: number | null;
  /** Vị trí đang chơi: ô nhịp (từ 1) và độ lệch tính theo phách (nốt đen) từ đầu ô nhịp; null thì ẩn con trỏ. */
  playhead?: { measure: number; beatOffset: number } | null;
  /** Khoảng ô nhịp đang được chọn khi thiết lập đoạn tập. */
  selectedMeasureRange?: { start: number; end: number } | null;
  /** Gọi khi người dùng nhấp vào một nốt trong ô nhịp. Shift-click dùng để mở rộng đoạn. */
  onMeasureClick?: (measure: number, extendRange: boolean) => void;
  /**
   * Đang chơi theo bản nhạc: vừa sang dòng nào thì đưa dòng đó lên đầu khung, để dòng kế hiện sẵn bên dưới suốt lúc chơi
   * mà dòng đang chơi không bị cuộn khuất. Mặc định chỉ cuộn khi nốt đang chơi ra khỏi khung.
   */
  followLine?: boolean;
}

type ViewState = 'loading' | 'ready' | 'error';

/** Màu nốt đang chơi. */
const LIT_COLOR = 'var(--ui-note-lit)';

/** Thời gian chờ sau lần đổi kích thước cuối cùng trước khi vẽ lại (ms). */
const RESIZE_DEBOUNCE_MS = 250;

/**
 * Vẽ bản nhạc từ MusicXML bằng OpenSheetMusicDisplay (SVG).
 * Thư viện được nạp theo yêu cầu (lazy) để không làm nặng các trang khác; tự vẽ lại khi đổi độ rộng khung.
 */
export default function MusicXmlViewer({
  xml,
  firstMeasure,
  lastMeasure,
  playhead,
  selectedMeasureRange,
  onMeasureClick,
  followLine = false,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const litRef = useRef<SVGElement[]>([]);
  const litGroupsRef = useRef<SVGGElement[]>([]);
  /** Dòng nhạc đã đưa lên đầu khung; chỉ cuộn lại khi sang dòng khác, nên người dùng tự cuộn xem trước vẫn được. */
  const followedLineRef = useRef<object | null>(null);
  const onMeasureClickRef = useRef(onMeasureClick);
  const selectedMeasureRangeRef = useRef(selectedMeasureRange);
  const [state, setState] = useState<ViewState>('loading');

  useEffect(() => {
    onMeasureClickRef.current = onMeasureClick;
    const host = hostRef.current;
    if (!host) return;
    for (const noteGroup of host.querySelectorAll<SVGGElement>('[data-studio-measure]')) {
      noteGroup.classList.toggle('is-measure-selectable', Boolean(onMeasureClick));
    }
  }, [onMeasureClick]);

  const selectedStart = selectedMeasureRange?.start;
  const selectedEnd = selectedMeasureRange?.end;
  useEffect(() => {
    selectedMeasureRangeRef.current =
      selectedStart != null && selectedEnd != null ? { start: selectedStart, end: selectedEnd } : null;
    const host = hostRef.current;
    if (!host) return;
    for (const noteGroup of host.querySelectorAll<SVGGElement>('[data-studio-measure]')) {
      const measure = Number(noteGroup.dataset.studioMeasure);
      noteGroup.classList.toggle(
        'is-measure-selected',
        Boolean(selectedStart != null && selectedEnd != null && measure >= selectedStart && measure <= selectedEnd),
      );
    }
  }, [selectedStart, selectedEnd, state]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let osmd: OpenSheetMusicDisplay | null = null;
    let observer: ResizeObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const markMeasureNotes = (instance: OpenSheetMusicDisplay) => {
      const sourceMeasures = instance.Sheet.SourceMeasures;
      for (const staffMeasures of instance.GraphicSheet.MeasureList) {
        for (const measure of staffMeasures) {
          const measureNumber = sourceMeasures.indexOf(measure.parentSourceMeasure) + 1;
          if (measureNumber < 1) continue;
          for (const staffEntry of measure.staffEntries) {
            for (const voiceEntry of staffEntry.graphicalVoiceEntries) {
              for (const note of voiceEntry.notes) {
                const noteGroup = (note as VexFlowGraphicalNote).getSVGGElement?.();
                if (!noteGroup) continue;
                noteGroup.dataset.studioMeasure = String(measureNumber);
                noteGroup.classList.toggle('is-measure-selectable', Boolean(onMeasureClickRef.current));
                const range = selectedMeasureRangeRef.current;
                noteGroup.classList.toggle(
                  'is-measure-selected',
                  Boolean(range && measureNumber >= range.start && measureNumber <= range.end),
                );
              }
            }
          }
        }
      }
    };

    const handleScoreClick = (event: MouseEvent) => {
      if (!onMeasureClickRef.current || !(event.target instanceof Element)) return;
      const noteGroup = event.target.closest<SVGGElement>('[data-studio-measure]');
      if (!noteGroup || !host.contains(noteGroup)) return;
      const measure = Number(noteGroup.dataset.studioMeasure);
      if (Number.isInteger(measure) && measure > 0) {
        onMeasureClickRef.current(measure, event.shiftKey);
      }
    };

    host.addEventListener('click', handleScoreClick);
    (async () => {
      try {
        const { OpenSheetMusicDisplay: Osmd } = await import('opensheetmusicdisplay');
        if (cancelled) return;
        const instance = new Osmd(host, {
          autoResize: false, // tự xử lý bằng ResizeObserver để dọn được khi gỡ component
          backend: 'svg',
          drawTitle: false,
          drawSubtitle: false,
          drawComposer: false,
          drawLyricist: false,
          drawPartNames: false,
        });
        osmd = instance;
        osmdRef.current = instance;
        await instance.load(xml);
        if (cancelled) return;
        // "Ô n" đếm từ 1 kể cả ô lấy đà; OSMD đánh số ô lấy đà là 0 nên phải đổi trước khi vẽ (xem measureRange.ts)
        const pickup = Boolean(instance.Sheet?.SourceMeasures?.[0]?.ImplicitMeasure);
        Object.assign(instance.EngravingRules, measureRangeRules(firstMeasure, lastMeasure, pickup));
        normalizeNoteSizes(instance);
        instance.zoom = 0.8;
        instance.render();
        markMeasureNotes(instance);
        const cursorOptions = instance.cursorsOptions?.[0];
        if (cursorOptions) {
          cursorOptions.alpha = 0; // không vẽ thanh con trỏ: chỉ tô sáng chính các nốt đang chơi
        }
        setState('ready');

        let lastWidth = host.clientWidth;
        observer = new ResizeObserver(() => {
          if (host.clientWidth === lastWidth) return; // chỉ vẽ lại khi độ rộng đổi
          lastWidth = host.clientWidth;
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (cancelled) return;
            instance.render();
            markMeasureNotes(instance);
          }, RESIZE_DEBOUNCE_MS);
        });
        observer.observe(host);
      } catch {
        if (!cancelled) setState('error');
      }
    })();

    return () => {
      cancelled = true;
      osmdRef.current = null;
      clearTimeout(timer);
      host.removeEventListener('click', handleScoreClick);
      observer?.disconnect();
      try {
        osmd?.clear();
      } catch {
        // bỏ qua: khung vẽ đang được gỡ
      }
      host.replaceChildren();
    };
  }, [xml, firstMeasure, lastMeasure]);

  const playMeasure = playhead?.measure ?? null;
  const playOffset = playhead?.beatOffset ?? 0;

  const clearLit = () => {
    for (const el of litRef.current) {
      el.style.fill = '';
      el.style.stroke = '';
    }
    for (const group of litGroupsRef.current) group.classList.remove('is-currently-playing');
    litRef.current = [];
    litGroupsRef.current = [];
  };

  // nốt sáng chạy theo nốt đang chơi: đưa con trỏ OSMD tới mục có mốc thời gian đầu tiên >= mốc đích
  useEffect(() => {
    const osmd = osmdRef.current;
    if (state !== 'ready' || !osmd) return;
    /** Đưa dòng chứa nốt lên đầu khung. Trả về false khi không làm được (dòng cao hơn khung) để cuộn theo nốt. */
    const followCurrentLine = (note: VexFlowGraphicalNote) => {
      const viewport = hostRef.current?.parentElement;
      const sheet = hostRef.current?.querySelector('svg');
      const line = note.parentVoiceEntry?.parentStaffEntry?.parentMeasure?.ParentMusicSystem;
      if (!viewport || !sheet || !line) return false;
      const box = line.PositionAndShape;
      const unit = 10 * osmd.zoom; // một đơn vị của OSMD là 10px ở zoom 1
      if ((box.BorderMarginBottom - box.BorderMarginTop) * unit > viewport.clientHeight) return false;
      if (followedLineRef.current === line) return true;
      followedLineRef.current = line;
      const sheetTop = sheet.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
      viewport.scrollTo({
        top: sheetTop + (box.AbsolutePosition.y + box.BorderMarginTop) * unit - 8,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
      return true;
    };
    const revealCurrentNote = (noteGroup: SVGGElement) => {
      const viewport = hostRef.current?.parentElement;
      if (!viewport) return;
      const noteBounds = noteGroup.getBoundingClientRect();
      const viewportBounds = viewport.getBoundingClientRect();
      const margin = 12;
      if (noteBounds.top < viewportBounds.top + margin) {
        viewport.scrollTo({
          top: viewport.scrollTop + noteBounds.top - viewportBounds.top - margin,
          behavior: 'smooth',
        });
      } else if (noteBounds.bottom > viewportBounds.bottom - margin) {
        viewport.scrollTo({
          top: viewport.scrollTop + noteBounds.bottom - viewportBounds.bottom + margin,
          behavior: 'smooth',
        });
      }
    };
    try {
      const cursor = osmd.cursor;
      if (playMeasure == null) {
        clearLit();
        followedLineRef.current = null;
        cursor.hide();
        return;
      }
      const sourceMeasure = osmd.Sheet.SourceMeasures[playMeasure - 1];
      if (!sourceMeasure) return;
      const target = sourceMeasure.AbsoluteTimestamp.RealValue + playOffset / 4;
      const eps = 1e-6;
      cursor.show();
      if (cursor.Iterator.currentTimeStamp.RealValue > target + eps) cursor.reset();
      let guard = 0;
      while (
        !cursor.Iterator.EndReached &&
        cursor.Iterator.currentTimeStamp.RealValue < target - eps &&
        guard++ < 20000
      ) {
        cursor.next();
      }
      cursor.update();
      clearLit();
      let revealedCurrentNote = false;
      for (const note of cursor.GNotesUnderCursor()) {
        // Backend mặc định của OSMD là VexFlow nên nốt thực chất là VexFlowGraphicalNote (có getSVGGElement)
        const group = (note as VexFlowGraphicalNote).getSVGGElement?.();
        if (!group) continue;
        group.classList.add('is-currently-playing');
        litGroupsRef.current.push(group);
        if (!revealedCurrentNote) {
          if (!followLine || !followCurrentLine(note as VexFlowGraphicalNote)) revealCurrentNote(group);
          revealedCurrentNote = true;
        }
        for (const el of group.querySelectorAll<SVGElement>('path, rect, ellipse')) {
          el.style.fill = LIT_COLOR;
          el.style.stroke = LIT_COLOR;
          litRef.current.push(el);
        }
      }
    } catch {
      // bỏ qua: con trỏ chỉ là phần trang trí, không được làm hỏng bản nhạc
    }
  }, [state, playMeasure, playOffset, followLine]);

  return (
    <div className="sr-score">
      {state === 'loading' && <p className="sr-empty">{t('viewer.canvas.drawing')}</p>}
      {state === 'error' && <div className="sc-error">{t('viewer.canvas.drawFailed')}</div>}
      {/* Không dùng hidden: khung bị ẩn có độ rộng 0 nên OSMD sẽ xếp mỗi dòng một ô khi vẽ lần đầu */}
      <div
        ref={hostRef}
        className="sr-score__host"
        style={state === 'ready' ? undefined : { height: 0, overflow: 'hidden' }}
      />
    </div>
  );
}
