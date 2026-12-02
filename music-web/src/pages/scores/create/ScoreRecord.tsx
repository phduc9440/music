import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { useNavigate } from '../../../routes/useTransitionNavigate';
import ComposerDatalist from '../../../components/composers/ComposerDatalist';
import MusicXmlViewer from '../../../components/scores/viewer/MusicXmlViewer';
import { accidentalsLabel, KEY_FIFTHS, keyName } from '../../../components/scores/create/keySignatures';
import { STEP_SHORTCUTS, useMidiRecorder } from '../../../components/scores/record/useMidiRecorder';
import { useLeaveGuard } from '../../../components/scores/record/useLeaveGuard';
import {
  buildMusicXml,
  DEFAULT_SPLIT_MIDI,
  DURATION_TYPES,
  MAX_MEASURES,
  measureUnits,
  unitMs,
} from '../../../components/scores/record/recording';
import type { DurationType, KeyMode, RecordLayout, RecordSettings } from '../../../components/scores/record/recording';
import type { MidiStatus } from '../../../components/player/engine/webMidiInput';
import { scoreCreateApi } from '../../../services';
import { getErrorMessage, MAX_COMPOSER, MAX_TITLE } from '../../../utils/score';
import { reportPlanLimit } from '../../../utils/planLimit';
import { t } from '../../../i18n/core';
import '../../../components/scores/scores.css';
import '../../../components/scores/create/blank-score.css';
import './score-record.css';

const MIN_TEMPO = 20;
const MAX_TEMPO = 300;
const TIMES: [number, number][] = [
  [2, 4],
  [3, 4],
  [4, 4],
  [6, 8],
];
/** Đang ghi thì chỉ vẽ mấy ô cuối cho nhẹ. */
const PREVIEW_TAIL_MEASURES = 6;
/** Vẽ lại khung xem trước không dày hơn mức này khi đang ghi (ms). */
const PREVIEW_THROTTLE_MS = 500;
/** Dải phím hiển thị: C2–C7. */
const KEYS_FROM = 36;
const KEYS_TO = 96;
const BLACK = new Set([1, 3, 6, 8, 10]);

/** Phím tắt của từng trường độ (giống MuseScore), để hiện trên nút. */
const SHORTCUT_OF = Object.fromEntries(Object.entries(STEP_SHORTCUTS).map(([key, type]) => [type, key])) as Record<
  DurationType,
  string
>;

const midiStatusText = (status: MidiStatus | null): string => {
  if (!status) return t('upload.record.midi.searching');
  if (status.state === 'unsupported') return t('upload.record.midi.unsupported');
  if (status.state === 'denied') return t('upload.record.midi.denied');
  if (status.devices.length === 0) return t('upload.record.midi.none');
  return t('upload.record.midi.ready', { devices: status.devices.join(', ') });
};

/** Dải phím piano C2–C7, phím đang giữ sáng lên (chỉ để nhìn, không bấm). */
function KeyStrip({ held }: { held: readonly number[] }) {
  const lit = new Set(held);
  const whites: number[] = [];
  for (let m = KEYS_FROM; m <= KEYS_TO; m++) if (!BLACK.has(m % 12)) whites.push(m);
  return (
    <div className="sc-record-keys" aria-hidden>
      {whites.map((m) => (
        <span key={m} className={`sc-record-key${lit.has(m) ? ' is-lit' : ''}${m === 60 ? ' is-c4' : ''}`}>
          {BLACK.has((m + 1) % 12) && m + 1 <= KEYS_TO && (
            <span className={`sc-record-key sc-record-key--black${lit.has(m + 1) ? ' is-lit' : ''}`} />
          )}
        </span>
      ))}
    </div>
  );
}

/**
 * Trang /scores/record: tạo bản nhạc bằng cách đánh đàn piano thật nối qua cáp MIDI. Hai cách ghi:
 * theo nhịp (đếm vào, gõ nhịp, tự làm tròn trường độ) và từng nốt (chọn trường độ rồi bấm phím). Nốt hiện ngay trên khung
 * xem trước; Lưu thì tạo bản nhạc mới (POST /scores/recorded) và mở trình chỉnh sửa để sửa tiếp.
 */
export default function ScoreRecord() {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [composer, setComposer] = useState('');
  const [keyFifths, setKeyFifths] = useState(0);
  const [mode, setMode] = useState<KeyMode>('MAJOR');
  const [beats, setBeats] = useState(4);
  const [beatType, setBeatType] = useState(4);
  const [tempo, setTempo] = useState('90');
  const [layout, setLayout] = useState<RecordLayout>('PIANO');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const tempoValue = Number(tempo);
  const tempoOk = Number.isInteger(tempoValue) && tempoValue >= MIN_TEMPO && tempoValue <= MAX_TEMPO;
  const settings: RecordSettings = useMemo(
    () => ({
      keyFifths,
      mode,
      beats,
      beatType,
      tempoBpm: tempoOk ? tempoValue : 90,
      layout,
      splitMidi: DEFAULT_SPLIT_MIDI,
    }),
    [keyFifths, mode, beats, beatType, tempoOk, tempoValue, layout],
  );

  const recorder = useMidiRecorder(settings);
  const { phase, hasContent, tracks, measureCount } = recorder;
  const recording = phase !== 'idle';
  // Theo nhịp: nốt đã ghi tính bằng ms nên đổi tempo / nhịp sẽ làm lệch trường độ; từng nốt thì đổi thoải mái
  const timingLocked = recording || (recorder.mode === 'realtime' && hasContent);

  // Khung xem trước: vẽ lại ngay khi dừng, còn lúc đang ghi thì thưa lại để không giật
  const xml = useMemo(
    // Không chèn thêm ô trống: OSMD gộp các ô trống liền nhau thành dấu nghỉ nhiều ô, nhìn rối
    () => buildMusicXml(tracks, settings, { title: title || t('upload.record.untitled') }),
    [tracks, settings, title],
  );
  // Đang ghi: cứ PREVIEW_THROTTLE_MS vẽ lại một lần theo bản mới nhất (dữ liệu đổi mỗi 100 ms nên không chờ nó ngừng đổi)
  const latestXmlRef = useRef(xml);
  useEffect(() => {
    latestXmlRef.current = xml;
  });
  const [throttledXml, setThrottledXml] = useState(xml);
  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setThrottledXml(latestXmlRef.current), PREVIEW_THROTTLE_MS);
    return () => window.clearInterval(timer);
  }, [recording]);
  const previewXml = recording ? throttledXml : xml;

  // Còn phần ghi chưa lưu: hỏi lại khi đóng tab, bấm Back của trình duyệt hoặc nút Quay lại
  const { confirmLeave, allowLeave } = useLeaveGuard(hasContent && !saved);

  const currentMeasure =
    phase === 'recording'
      ? Math.floor(recorder.nowMs / (measureUnits(beats, beatType) * unitMs(settings.tempoBpm))) + 1
      : null;
  const statusText =
    phase === 'countin'
      ? t('upload.record.status.countIn', { beat: recorder.countIn })
      : phase === 'recording'
        ? t('upload.record.status.recording', { measure: currentMeasure ?? 1 })
        : recorder.limitReached
          ? t('upload.record.status.limit', { max: MAX_MEASURES })
          : hasContent
            ? t('upload.record.status.measures', { count: measureCount })
            : recorder.mode === 'step'
              ? t('upload.record.status.stepHint')
              : t('upload.record.status.realtimeHint');

  const titleOk = title.trim().length > 0 && title.length <= MAX_TITLE;
  const canSave = titleOk && tempoOk && composer.length <= MAX_COMPOSER && hasContent && !recording && !busy;

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    try {
      const res = await scoreCreateApi.recorded({
        title: title.trim(),
        composer: composer.trim() || undefined,
        musicXml: buildMusicXml(tracks, settings, { title: title.trim(), composer: composer.trim() }),
      });
      setSaved(true);
      allowLeave();
      navigate(`/scores/${res.data.result.scoreId}/edit`);
    } catch (err) {
      if (!reportPlanLimit(err)) toast.error(getErrorMessage(err, t('upload.record.failed')));
      setBusy(false);
    }
  };

  const viewRange =
    recording && measureCount > PREVIEW_TAIL_MEASURES
      ? { first: measureCount - PREVIEW_TAIL_MEASURES + 1, last: measureCount }
      : null;

  return (
    <div className="sc-page">
      <main className="sc-container sc-record">
        <header className="sc-lib-head">
          <div>
            <h1>{t('upload.record.title')}</h1>
            <p>{t('upload.record.subtitle')}</p>
          </div>
        </header>

        <section className="sc-create-blank sc-record__setup" aria-labelledby="rec-setup">
          <h2 id="rec-setup">{t('upload.record.setup')}</h2>
          <div className="sc-create-blank__grid">
            <div>
              <label className="sc-label" htmlFor="rec-title">
                {t('upload.fieldTitle')}
                <span className="sc-counter">
                  {title.length}/{MAX_TITLE}
                </span>
              </label>
              <input
                id="rec-title"
                className="sc-input"
                value={title}
                maxLength={MAX_TITLE}
                disabled={busy}
                placeholder={t('upload.record.titlePlaceholder')}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div>
              <label className="sc-label" htmlFor="rec-composer">
                {t('upload.fieldComposer')}{' '}
                <span className="sc-upload__optional">({t('scores.request.optional')})</span>
              </label>
              <input
                id="rec-composer"
                className="sc-input"
                list="rec-composer-list"
                value={composer}
                maxLength={MAX_COMPOSER}
                disabled={busy}
                onChange={(e) => setComposer(e.target.value)}
              />
              <ComposerDatalist id="rec-composer-list" />
            </div>

            <div>
              <label className="sc-label" htmlFor="rec-key">
                {t('upload.create.blank.key')}
              </label>
              <select
                id="rec-key"
                className="sc-input"
                value={keyFifths}
                disabled={busy}
                onChange={(e) => setKeyFifths(Number(e.target.value))}
              >
                {KEY_FIFTHS.map((f) => (
                  <option key={f} value={f}>
                    {keyName(f, mode)} ({accidentalsLabel(f)})
                  </option>
                ))}
              </select>
              <div className="sc-create-blank__segment" role="group" aria-label={t('upload.create.blank.mode')}>
                {(['MAJOR', 'MINOR'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`sc-btn sc-btn--sm ${mode === m ? 'sc-btn--primary' : ''}`}
                    aria-pressed={mode === m}
                    disabled={busy}
                    onClick={() => setMode(m)}
                  >
                    {t(m === 'MAJOR' ? 'upload.create.major' : 'upload.create.minor')}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="sc-label" id="rec-time">
                {t('upload.create.blank.time')}
              </span>
              <div className="sc-create-blank__segment" role="group" aria-labelledby="rec-time">
                {TIMES.map(([n, d]) => (
                  <button
                    key={`${n}/${d}`}
                    type="button"
                    className={`sc-btn sc-btn--sm ${beats === n && beatType === d ? 'sc-btn--primary' : ''}`}
                    aria-pressed={beats === n && beatType === d}
                    disabled={busy || timingLocked}
                    onClick={() => {
                      setBeats(n);
                      setBeatType(d);
                    }}
                  >
                    {n}/{d}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="sc-label" htmlFor="rec-tempo">
                {t('upload.create.blank.tempo')}
              </label>
              <input
                id="rec-tempo"
                className="sc-input"
                type="number"
                inputMode="numeric"
                min={MIN_TEMPO}
                max={MAX_TEMPO}
                value={tempo}
                disabled={busy || timingLocked}
                aria-invalid={!tempoOk}
                aria-describedby={timingLocked ? 'rec-locked' : undefined}
                onChange={(e) => setTempo(e.target.value)}
              />
              {!tempoOk && (
                <p className="sc-create-blank__error">
                  {t('upload.create.blank.range', { min: MIN_TEMPO, max: MAX_TEMPO })}
                </p>
              )}
              {timingLocked && !recording && (
                <p id="rec-locked" className="sc-record__hint">
                  {t('upload.record.timingLocked')}
                </p>
              )}
            </div>

            <div>
              <span className="sc-label" id="rec-layout">
                {t('upload.record.layout')}
              </span>
              <div className="sc-create-blank__segment" role="group" aria-labelledby="rec-layout">
                {(['PIANO', 'TREBLE'] as const).map((l) => (
                  <button
                    key={l}
                    type="button"
                    className={`sc-btn sc-btn--sm ${layout === l ? 'sc-btn--primary' : ''}`}
                    aria-pressed={layout === l}
                    disabled={busy || recording}
                    onClick={() => setLayout(l)}
                  >
                    {t(`upload.record.layouts.${l}`)}
                  </button>
                ))}
              </div>
              <p className="sc-record__hint">{t(`upload.record.layoutHints.${layout}`)}</p>
            </div>
          </div>
        </section>

        <section className="sc-create-blank sc-record__panel" aria-labelledby="rec-input">
          <div className="sc-record__device">
            <h2 id="rec-input">{t('upload.record.input')}</h2>
            <p
              className={`sc-record__midi${recorder.midiStatus?.state === 'ready' && recorder.midiStatus.devices.length > 0 ? ' is-ready' : ''}`}
            >
              {midiStatusText(recorder.midiStatus)}
            </p>
          </div>

          <KeyStrip held={recorder.held} />

          <div className="sc-record__modes" role="group" aria-label={t('upload.record.modeLabel')}>
            {(['realtime', 'step'] as const).map((m) => (
              <button
                key={m}
                type="button"
                className={`sc-record__mode${recorder.mode === m ? ' is-active' : ''}`}
                aria-pressed={recorder.mode === m}
                disabled={recording || busy || (hasContent && recorder.mode !== m)}
                onClick={() => recorder.setMode(m)}
              >
                <strong>{t(`upload.record.modes.${m}.name`)}</strong>
                <span>{t(`upload.record.modes.${m}.hint`)}</span>
              </button>
            ))}
          </div>
          {/* Luôn chừa chỗ cho dòng này: hiện ra lúc đang ghi mà đẩy nút Dừng xuống thì dễ bấm trượt */}
          <p
            className="sc-record__hint"
            aria-hidden={!hasContent}
            style={{ visibility: hasContent ? 'visible' : 'hidden' }}
          >
            {t('upload.record.modeLocked')}
          </p>

          {recorder.mode === 'realtime' ? (
            <div className="sc-record__controls">
              <div className="sc-create-blank__segment" role="group" aria-label={t('upload.record.grid')}>
                <span className="sc-record__inline-label">{t('upload.record.grid')}</span>
                {(['eighth', 'sixteenth', 'triplet'] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={`sc-btn sc-btn--sm ${recorder.grid === g ? 'sc-btn--primary' : ''}`}
                    aria-pressed={recorder.grid === g}
                    disabled={busy}
                    onClick={() => recorder.setGrid(g)}
                  >
                    {t(`upload.record.grids.${g}`)}
                  </button>
                ))}
              </div>
              <label className="sc-record__check">
                <input
                  type="checkbox"
                  checked={recorder.metronome}
                  onChange={(e) => recorder.setMetronome(e.target.checked)}
                />
                {t('upload.record.metronome')}
              </label>
              {recording ? (
                <button type="button" className="sc-btn sc-btn--primary sc-record__rec is-on" onClick={recorder.stop}>
                  <span className="sc-record__dot" aria-hidden />
                  {t('upload.record.stop')}
                </button>
              ) : (
                <button
                  type="button"
                  className="sc-btn sc-btn--primary sc-record__rec"
                  disabled={busy || !tempoOk}
                  onClick={() => void recorder.start()}
                >
                  <span className="sc-record__dot" aria-hidden />
                  {hasContent ? t('upload.record.continue') : t('upload.record.start')}
                </button>
              )}
            </div>
          ) : (
            <div className="sc-record__controls">
              <div className="sc-create-blank__segment" role="group" aria-label={t('upload.record.duration')}>
                <span className="sc-record__inline-label">{t('upload.record.duration')}</span>
                {DURATION_TYPES.map((type) => (
                  <button
                    key={type}
                    type="button"
                    className={`sc-btn sc-btn--sm ${recorder.stepChoice.type === type ? 'sc-btn--primary' : ''}`}
                    aria-pressed={recorder.stepChoice.type === type}
                    disabled={busy}
                    aria-keyshortcuts={SHORTCUT_OF[type]}
                    onClick={() => recorder.setStepChoice({ ...recorder.stepChoice, type })}
                  >
                    {t(`upload.record.durations.${type}`)}
                    <kbd className="sc-record__kbd">{SHORTCUT_OF[type]}</kbd>
                  </button>
                ))}
                <button
                  type="button"
                  className={`sc-btn sc-btn--sm ${recorder.stepChoice.dotted ? 'sc-btn--primary' : ''}`}
                  aria-pressed={recorder.stepChoice.dotted}
                  disabled={busy || recorder.stepChoice.type === '32nd'}
                  aria-keyshortcuts="."
                  onClick={() =>
                    recorder.setStepChoice({ ...recorder.stepChoice, dotted: !recorder.stepChoice.dotted })
                  }
                >
                  {t('upload.record.dotted')}
                  <kbd className="sc-record__kbd">.</kbd>
                </button>
              </div>
              <div className="sc-create-blank__segment">
                <button
                  type="button"
                  className="sc-btn sc-btn--sm"
                  disabled={busy}
                  aria-keyshortcuts="0"
                  onClick={recorder.addRest}
                >
                  {t('upload.record.rest')}
                  <kbd className="sc-record__kbd">0</kbd>
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn--sm"
                  disabled={busy || !hasContent}
                  aria-keyshortcuts="Backspace"
                  onClick={recorder.undoStep}
                >
                  {t('upload.record.undoStep')}
                </button>
              </div>
              <p className="sc-record__hint sc-record__hint--full">{t('upload.record.shortcutHint')}</p>
            </div>
          )}

          <p className="sc-record__status" role="status" aria-atomic="true">
            {phase === 'countin' && <span className="sc-record__count">{recorder.countIn}</span>}
            {statusText}
          </p>
        </section>

        <section className="sc-create-blank sc-record__preview" aria-label={t('upload.record.preview')}>
          <MusicXmlViewer
            xml={previewXml}
            firstMeasure={viewRange?.first ?? null}
            lastMeasure={viewRange?.last ?? null}
          />
        </section>

        <div className="sc-record__actions">
          <button
            type="button"
            className="sc-btn"
            disabled={busy || recording}
            onClick={async () => {
              if (await confirmLeave()) navigate('/scores/upload');
            }}
          >
            {t('upload.create.blank.back')}
          </button>
          <button type="button" className="sc-btn" disabled={busy || recording || !hasContent} onClick={recorder.clear}>
            {t('upload.record.clear')}
          </button>
          <button type="button" className="sc-btn sc-btn--primary" disabled={!canSave} onClick={() => void save()}>
            {busy ? t('upload.record.saving') : t('upload.record.save')}
          </button>
        </div>
        {!titleOk && hasContent && (
          <p className="sc-record__hint sc-record__hint--end">{t('upload.record.needTitle')}</p>
        )}
      </main>
    </div>
  );
}
