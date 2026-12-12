import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { useSearchParams } from 'react-router-dom';
import { useNavigate } from '../../../routes/useTransitionNavigate';
import ComposerDatalist from '../../../components/composers/ComposerDatalist';
import MusicXmlViewer from '../../../components/scores/viewer/MusicXmlViewer';
import { accidentalsLabel, KEY_FIFTHS, keyName } from '../../../components/scores/create/keySignatures';
import { CALIBRATION_CLICKS } from '../../../components/player/engine/latencyCalibration';
import PianoKeys from '../../../components/scores/record/PianoKeys';
import { MidiDevicePicker } from '../../../components/player/studio/MidiDevicePicker';
import { readRawRecording, toJson, toMidiFile } from '../../../components/scores/record/rawRecording';
import type { RawRecording } from '../../../components/scores/record/rawRecording';
import { suggestKey } from '../../../components/scores/record/keyDetect';
import { useComputerKeys } from '../../../components/scores/record/useComputerKeys';
import { usePreviewPlayback } from '../../../components/scores/record/usePreviewPlayback';
import { STEP_SHORTCUTS, useMidiRecorder } from '../../../components/scores/record/useMidiRecorder';
import { useLeaveGuard } from '../../../components/scores/record/useLeaveGuard';
import {
  beatUnits,
  buildMusicXml,
  DEFAULT_SPLIT_MIDI,
  DURATION_TYPES,
  MAX_MEASURES,
  measureUnits,
  SPLIT_CHOICES,
  tripletsAllowed,
} from '../../../components/scores/record/recording';
import type { DurationType, KeyMode, RecordLayout, RecordSettings } from '../../../components/scores/record/recording';
import type { MidiStatus } from '../../../components/player/engine/webMidiInput';
import { Icon } from '../../../components/ui';
import { useDialog } from '../../../components/ui/dialog-context';
import { useDuplicateTitle } from '../../../components/scores/common/useDuplicateTitle';
import { fetchFileBlob, saveBlob, scoreApi, scoreCreateApi } from '../../../services';
import { getErrorMessage, MAX_COMPOSER, MAX_TITLE, toSafeFileName } from '../../../utils/score';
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
/** Phím tắt của từng trường độ (giống MuseScore), để hiện trên nút. */
const SHORTCUT_OF = Object.fromEntries(Object.entries(STEP_SHORTCUTS).map(([key, type]) => [type, key])) as Record<
  DurationType,
  string
>;

const NOTE_LETTERS = ['C', '', 'D', '', 'E', 'F', '', 'G', '', 'A', '', 'B'];
/** Tên phím trắng theo ngôn ngữ, ví dụ "Đô4". */
const keyLabel = (midi: number): string =>
  `${t(`upload.create.notes.${NOTE_LETTERS[midi % 12]}`)}${Math.floor(midi / 12) - 1}`;

/** Chú thích ngắn: biểu tượng "?" — rê chuột hoặc Tab tới để đọc, thay cho dòng chữ nhỏ chiếm chỗ trên trang. */
function Hint({ text, id }: { text: string; id?: string }) {
  return (
    <span id={id} className="sc-record__info" tabIndex={0} role="img" aria-label={text} title={text}>
      <Icon name="helpCircle" size={16} />
    </span>
  );
}

const midiStatusText = (status: MidiStatus | null): string => {
  if (!status) return t('upload.record.midi.searching');
  if (status.state === 'unsupported') return t('upload.record.midi.unsupported');
  if (status.state === 'denied') return t('upload.record.midi.denied');
  if (status.devices.length === 0) return t('upload.record.midi.none');
  return t('upload.record.midi.ready', { devices: status.devices.join(', ') });
};

/** Mã hóa base64 theo từng đoạn (String.fromCharCode có giới hạn số tham số). */
const toBase64 = (bytes: Uint8Array): string => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

/**
 * Trang /scores/record: tạo bản nhạc bằng cách đánh đàn piano thật nối qua cáp MIDI. Hai cách ghi:
 * theo nhịp (đếm vào, gõ nhịp, tự làm tròn trường độ) và từng nốt (chọn trường độ rồi bấm phím). Nốt hiện ngay trên khung
 * xem trước; Lưu thì tạo bản nhạc mới (POST /scores/recorded) và mở trình chỉnh sửa để sửa tiếp. Phần đánh theo nhịp được
 * lưu kèm nguyên bản (.mid): mở lại bằng /scores/record?from=<id> để làm tròn theo lưới khác.
 */
export default function ScoreRecord() {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  // Đang ghi thì phần đã chọn (thiết lập, thiết bị, chế độ...) được thu gọn; bấm nút trên thanh tóm tắt để mở lại khi cần
  const [setupFolded, setSetupFolded] = useState(false);
  const [cutOpen, setCutOpen] = useState(false);
  const [cutRange, setCutRange] = useState<{ start: number; end: number } | null>(null);
  const [cutAnchor, setCutAnchor] = useState<number | null>(null);
  const [composer, setComposer] = useState('');
  const [keyFifths, setKeyFifths] = useState(0);
  const [mode, setMode] = useState<KeyMode>('MAJOR');
  const [beats, setBeats] = useState(4);
  const [beatType, setBeatType] = useState(4);
  const [customTime, setCustomTime] = useState(false);
  const [tempo, setTempo] = useState('90');
  const [layout, setLayout] = useState<RecordLayout>('PIANO');
  const [splitMidi, setSplitMidi] = useState(DEFAULT_SPLIT_MIDI);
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
      splitMidi,
    }),
    [keyFifths, mode, beats, beatType, tempoOk, tempoValue, layout, splitMidi],
  );

  const recorder = useMidiRecorder(settings, (bpm) => setTempo(String(bpm)));
  const { phase, hasContent, tracks, measureCount, settings: scoreSettings } = recorder;
  const { confirm } = useDialog();
  const { checkTitle, removeReplaced, duplicateDialog } = useDuplicateTitle();
  const recording = phase !== 'idle';
  // Theo nhịp: nốt đã ghi tính bằng ms nên đổi tempo / nhịp sẽ làm lệch trường độ; từng nốt thì đổi thoải mái
  const isCustomTime = customTime || !TIMES.some(([n, d]) => n === beats && d === beatType);
  const timingLocked = recording || (recorder.mode === 'realtime' && hasContent);

  const [computerKeys, setComputerKeys] = useState(false);
  const octaveShift = useComputerKeys({
    enabled: computerKeys,
    lettersOnly: recorder.mode === 'step',
    onNoteOn: recorder.noteOn,
    onNoteOff: recorder.noteOff,
  });

  // Không chèn thêm ô trống: OSMD gộp các ô trống liền nhau thành dấu nghỉ nhiều ô, nhìn rối. Đang ghi thì chỉ dựng mấy ô
  // cuối (bộ ghi cập nhật tracks mỗi 500 ms), để bản dài không làm nghẽn trang
  const previewXml = useMemo(
    () =>
      buildMusicXml(
        tracks,
        scoreSettings,
        { title: t('upload.record.untitled') },
        1,
        recording ? PREVIEW_TAIL_MEASURES : undefined,
      ),
    [tracks, scoreSettings, recording],
  );
  const playback = usePreviewPlayback(previewXml);

  const keyGuess = useMemo(
    () => (recording ? null : suggestKey(tracks, { fifths: keyFifths, mode })),
    [recording, tracks, keyFifths, mode],
  );
  /** Con trỏ của một khuông khi nhập riêng: "ô 2, phách 3". */
  const cursorText = (units: number) => {
    const perMeasure = measureUnits(beats, beatType);
    return t('upload.record.separate.cursor', {
      measure: Math.floor(units / perMeasure) + 1,
      beat: Math.floor((units % perMeasure) / beatUnits(beats, beatType)) + 1,
    });
  };

  // Còn phần ghi chưa lưu: hỏi lại khi đóng tab, bấm Back của trình duyệt hoặc nút Quay lại
  const { confirmLeave, allowLeave } = useLeaveGuard(hasContent && !saved);

  const closeCut = () => {
    setCutOpen(false);
    setCutRange(null);
    setCutAnchor(null);
  };
  /** Chọn từ đâu đến đâu: bấm ô bắt đầu, rồi bấm ô kết thúc (Shift+bấm cũng chọn cả khoảng); bấm lần nữa để chọn lại. */
  const pickCutMeasure = (measure: number, extend: boolean) => {
    if (cutAnchor !== null && (extend || cutRange?.start === cutRange?.end)) {
      setCutRange({ start: Math.min(cutAnchor, measure), end: Math.max(cutAnchor, measure) });
      setCutAnchor(null);
    } else {
      setCutAnchor(measure);
      setCutRange({ start: measure, end: measure });
    }
  };

  const statusText =
    phase === 'countin'
      ? t('upload.record.status.countIn', { beat: recorder.countIn })
      : phase === 'recording' && recorder.pulse === 'tap' && recorder.tapCount === 0
        ? t('upload.record.status.waitTap')
        : phase === 'recording'
          ? t('upload.record.status.recording', { measure: recorder.currentMeasure })
          : recorder.limitReached
            ? t('upload.record.status.limit', { max: MAX_MEASURES })
            : hasContent
              ? t('upload.record.status.measures', { count: measureCount })
              : '';
  // Chưa ghi gì: hướng dẫn mở đầu chỉ hiện khi rê chuột vào biểu tượng "?", không chiếm một dòng chữ trên trang
  const idleHint =
    phase === 'idle' && !recorder.limitReached && !hasContent
      ? recorder.mode === 'step'
        ? t('upload.record.status.stepHint')
        : t(recorder.pulse === 'tap' ? 'upload.record.status.tapHint' : 'upload.record.status.realtimeHint')
      : '';

  const titleOk = title.trim().length > 0 && title.length <= MAX_TITLE;
  const canSave = titleOk && tempoOk && composer.length <= MAX_COMPOSER && hasContent && !recording && !busy;

  // ------------------------------------------------------------------------------------------ bản ghi thô
  const hasRaw = recorder.mode === 'realtime' && hasContent;
  const rawRecording = (): RawRecording => ({
    settings: { ...scoreSettings },
    grid: recorder.grid,
    takes: recorder.takes,
  });
  const applyRaw = (raw: RawRecording) => {
    setKeyFifths(raw.settings.keyFifths);
    setMode(raw.settings.mode);
    setBeats(raw.settings.beats);
    setBeatType(raw.settings.beatType);
    setTempo(String(raw.settings.tempoBpm));
    setLayout(raw.settings.layout);
    setSplitMidi(raw.settings.splitMidi);
    recorder.load(raw);
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const openRawFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      applyRaw(readRawRecording(new Uint8Array(await file.arrayBuffer())));
    } catch {
      toast.error(t('upload.record.raw.invalid'));
    }
  };
  const pickRawFile = async () => {
    const replace =
      !hasContent ||
      (await confirm({
        title: t('upload.record.raw.replaceTitle'),
        message: t('upload.record.raw.replaceMessage'),
        confirmLabel: t('upload.record.raw.replaceConfirm'),
        tone: 'danger',
      }));
    if (replace) fileRef.current?.click();
  };
  const downloadRaw = () =>
    saveBlob(
      new Blob([toJson(rawRecording())], { type: 'application/json' }),
      `${toSafeFileName(title, 'ban-ghi')}.json`,
    );

  // /scores/record?from=<id>: mở lại phần đã đánh của một bản nhạc ghi từ đàn
  const [params] = useSearchParams();
  const fromScoreId = params.get('from');
  const applyRawRef = useRef(applyRaw);
  useEffect(() => {
    applyRawRef.current = applyRaw;
  });
  useEffect(() => {
    if (!fromScoreId) return;
    let alive = true;
    (async () => {
      try {
        const [score, files] = await Promise.all([
          scoreApi.detail(fromScoreId),
          scoreApi.files(fromScoreId, 'ORIGINAL_MIDI'),
        ]);
        const file = files.data.result[0];
        if (!file) throw new Error('no raw recording');
        const blob = await fetchFileBlob(file.downloadUrl);
        const raw = readRawRecording(new Uint8Array(await blob.arrayBuffer()));
        if (!alive) return;
        setTitle(score.data.result.title.slice(0, MAX_TITLE));
        setComposer(score.data.result.composer ?? '');
        applyRawRef.current(raw);
      } catch (err) {
        if (alive) toast.error(getErrorMessage(err, t('upload.record.raw.openFailed')));
      }
    })();
    return () => {
      alive = false;
    };
  }, [fromScoreId]);

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    const decision = await checkTitle(title.trim());
    if (!decision) {
      setBusy(false);
      return;
    }
    setTitle(decision.title);
    try {
      const res = await scoreCreateApi.recorded({
        title: decision.title,
        composer: composer.trim() || undefined,
        musicXml: buildMusicXml(tracks, scoreSettings, { title: decision.title, composer: composer.trim() }),
        // Phần đã đánh, chưa làm tròn: lưu kèm để sau này làm tròn lại theo lưới khác
        rawMidi: hasRaw ? toBase64(toMidiFile(rawRecording())) : undefined,
      });
      await removeReplaced(decision.replaceId);
      setSaved(true);
      allowLeave();
      navigate(`/scores/${res.data.result.scoreId}/edit`);
    } catch (err) {
      if (!reportPlanLimit(err)) toast.error(getErrorMessage(err, t('upload.record.failed')));
      setBusy(false);
    }
  };

  const calibrating = recorder.calibration.phase === 'running';
  const signed = (ms: number) => (ms > 0 ? `+${ms}` : String(ms));

  return (
    <div className="sc-page">
      <main
        className={`sc-container sc-record${recording ? ' is-recording' : ''}${setupFolded ? ' is-setup-folded' : ''}`}
      >
        <header className="sc-lib-head">
          <div>
            <h1>{t('upload.record.title')}</h1>
            <p>{t('upload.record.subtitle')}</p>
          </div>
        </header>

        {setupFolded && (
          <div className="sc-record__summary" role="status">
            <strong>{title.trim() || t('upload.record.titlePlaceholder')}</strong>
            <span>
              {t(recording ? 'upload.record.summary' : 'upload.record.summaryIdle', {
                tempo,
                meter: `${beats}/${beatType}`,
              })}
            </span>
            <button
              type="button"
              className="sc-btn sc-btn--sm sc-record__toggle"
              aria-expanded={false}
              title={t('upload.record.showSetup')}
              aria-label={t('upload.record.showSetup')}
              onClick={() => setSetupFolded(false)}
            >
              <Icon name="chevronDown" size={16} />
            </button>
          </div>
        )}

        <div className="sc-record__top">
          <button
            type="button"
            className="sc-record__fold"
            aria-expanded={true}
            title={t('upload.record.hideSetup')}
            aria-label={t('upload.record.hideSetup')}
            onClick={() => setSetupFolded(true)}
          >
            <Icon name="chevronUp" size={16} />
          </button>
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
                      disabled={busy || timingLocked || (recorder.hasTriplets && !tripletsAllowed(n, d))}
                      onClick={() => {
                        setBeats(n);
                        setBeatType(d);
                      }}
                    >
                      {n}/{d}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`sc-btn sc-btn--sm ${isCustomTime ? 'sc-btn--primary' : ''}`}
                    aria-pressed={isCustomTime}
                    disabled={busy || timingLocked}
                    onClick={() => setCustomTime((v) => !v)}
                  >
                    {t('upload.record.customTime')}
                  </button>
                </div>
                {isCustomTime && (
                  <div className="sc-record__custom" role="group" aria-label={t('upload.record.customTime')}>
                    <input
                      className="sc-input"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={12}
                      value={beats}
                      aria-label={t('upload.record.customBeats')}
                      title={t('upload.record.customBeats')}
                      disabled={busy || timingLocked}
                      onChange={(e) => {
                        const n = Math.min(12, Math.max(1, Math.round(Number(e.target.value)) || 1));
                        if (!(recorder.hasTriplets && !tripletsAllowed(n, beatType))) setBeats(n);
                      }}
                    />
                    <span aria-hidden="true">/</span>
                    <select
                      className="sc-input"
                      value={beatType}
                      aria-label={t('upload.record.customBeatType')}
                      title={t('upload.record.customBeatType')}
                      disabled={busy || timingLocked}
                      onChange={(e) => {
                        const d = Number(e.target.value);
                        if (!(recorder.hasTriplets && !tripletsAllowed(beats, d))) setBeatType(d);
                      }}
                    >
                      {[2, 4, 8, 16].map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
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
                {timingLocked && !recording && <Hint id="rec-locked" text={t('upload.record.timingLocked')} />}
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
                      disabled={busy || recording || (recorder.mode === 'step' && hasContent)}
                      onClick={() => {
                        if (l === 'TREBLE') recorder.setSeparate(false);
                        setLayout(l);
                      }}
                    >
                      {t(`upload.record.layouts.${l}`)}
                    </button>
                  ))}
                </div>
                {layout === 'PIANO' ? (
                  <>
                    <div
                      className="sc-record__split"
                      title={t('upload.record.split.hint', { note: keyLabel(splitMidi) })}
                    >
                      <label className="sc-record__inline-label" htmlFor="rec-split">
                        {t('upload.record.split.label')}
                      </label>
                      <select
                        id="rec-split"
                        className="sc-input"
                        value={splitMidi}
                        disabled={busy || recording || (recorder.mode === 'step' && hasContent)}
                        onChange={(e) => setSplitMidi(Number(e.target.value))}
                      >
                        {SPLIT_CHOICES.map((midi) => (
                          <option key={midi} value={midi}>
                            {midi === DEFAULT_SPLIT_MIDI
                              ? t('upload.record.split.middle', { note: keyLabel(midi) })
                              : keyLabel(midi)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                ) : null}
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

            <MidiDevicePicker
              status={recorder.midiStatus}
              value={recorder.deviceId}
              disabled={recording || busy}
              onChange={recorder.setDeviceId}
            />

            <PianoKeys
              held={recorder.held}
              markMidi={layout === 'PIANO' ? splitMidi : DEFAULT_SPLIT_MIDI}
              onNoteOn={recorder.noteOn}
              onNoteOff={recorder.noteOff}
            />
            <div className="sc-record__tools">
              <label className="sc-record__check">
                <input type="checkbox" checked={computerKeys} onChange={(e) => setComputerKeys(e.target.checked)} />
                {t('upload.record.computerKeys.label')}
              </label>
              {computerKeys && (
                <Hint
                  text={t(
                    recorder.mode === 'step'
                      ? 'upload.record.computerKeys.hintStep'
                      : 'upload.record.computerKeys.hintRealtime',
                    { octave: 4 + octaveShift },
                  )}
                />
              )}
            </div>

            <div className="sc-record__modes" role="group" aria-label={t('upload.record.modeLabel')}>
              {(['realtime', 'step'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`sc-record__mode${recorder.mode === m ? ' is-active' : ''}`}
                  title={t(`upload.record.modes.${m}.hint`)}
                  aria-pressed={recorder.mode === m}
                  disabled={recording || busy || (hasContent && recorder.mode !== m)}
                  onClick={() => recorder.setMode(m)}
                >
                  <strong>{t(`upload.record.modes.${m}.name`)}</strong>
                </button>
              ))}
            </div>
            {hasContent && <Hint text={t('upload.record.modeLocked')} />}

            {recorder.mode === 'realtime' ? (
              <div className="sc-record__controls">
                <div
                  className="sc-create-blank__segment sc-record__prefs"
                  role="group"
                  aria-label={t('upload.record.grid')}
                >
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
                <div
                  className="sc-create-blank__segment sc-record__prefs"
                  role="group"
                  aria-label={t('upload.record.pulse.label')}
                >
                  <span className="sc-record__inline-label">{t('upload.record.pulse.label')}</span>
                  {(['click', 'tap'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      className={`sc-btn sc-btn--sm ${recorder.pulse === p ? 'sc-btn--primary' : ''}`}
                      aria-pressed={recorder.pulse === p}
                      disabled={busy || recording || calibrating}
                      onClick={() => recorder.setPulse(p)}
                    >
                      {t(`upload.record.pulse.${p}`)}
                    </button>
                  ))}
                </div>
                {recorder.pulse === 'click' && (
                  <label className="sc-record__check sc-record__prefs">
                    <input
                      type="checkbox"
                      checked={recorder.metronome}
                      onChange={(e) => recorder.setMetronome(e.target.checked)}
                    />
                    {t('upload.record.metronome')}
                  </label>
                )}
                <label className="sc-record__check sc-record__prefs">
                  <input
                    type="checkbox"
                    checked={recorder.pickup}
                    disabled={recording || busy}
                    onChange={(e) => recorder.setPickup(e.target.checked)}
                  />
                  {t('upload.record.pickup')}
                </label>
                {recording && recorder.pulse === 'tap' && (
                  <button
                    type="button"
                    className="sc-btn sc-record__tap"
                    onPointerDown={(e) => recorder.tapBeat(e.timeStamp)}
                  >
                    {t('upload.record.pulse.tapButton')}
                    <kbd className="sc-record__kbd">Space</kbd>
                  </button>
                )}
                {recording ? (
                  <button type="button" className="sc-btn sc-btn--primary sc-record__rec is-on" onClick={recorder.stop}>
                    <span className="sc-record__dot" aria-hidden />
                    {t('upload.record.stop')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="sc-btn sc-btn--primary sc-record__rec"
                    disabled={busy || !tempoOk || calibrating}
                    onClick={() => {
                      setSetupFolded(true); // dừng ghi xong vẫn giữ thu gọn, không tự mở lại
                      void recorder.start();
                    }}
                  >
                    <span className="sc-record__dot" aria-hidden />
                    {hasContent ? t('upload.record.continue') : t('upload.record.start')}
                  </button>
                )}
                {recorder.pulse === 'click' ? (
                  <div className="sc-record__latency sc-record__prefs">
                    <span role="status">
                      {recorder.calibration.phase === 'running'
                        ? t('upload.record.latency.running', {
                            click: recorder.calibration.click,
                            total: CALIBRATION_CLICKS,
                          })
                        : recorder.calibration.phase === 'failed'
                          ? t('upload.record.latency.failed')
                          : recorder.calibration.phase === 'done'
                            ? t('upload.record.latency.done', { ms: signed(recorder.offsetMs) })
                            : t('upload.record.latency.current', { ms: signed(recorder.offsetMs) })}
                    </span>
                    <button
                      type="button"
                      className="sc-btn sc-btn--sm"
                      disabled={recording || busy || calibrating}
                      onClick={() => void recorder.calibrate()}
                    >
                      {t('upload.record.latency.calibrate')}
                    </button>
                    {recorder.offsetMs !== 0 && !calibrating && (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        disabled={recording || busy}
                        onClick={recorder.resetOffset}
                      >
                        {t('upload.record.latency.reset')}
                      </button>
                    )}
                  </div>
                ) : (
                  <Hint text={t('upload.record.pulse.tapHint')} />
                )}
                {recorder.ignoredNotes > 0 && (
                  <p className="sc-record__hint sc-record__hint--full" role="status">
                    {t(recorder.pickup ? 'upload.record.ignoredContinue' : 'upload.record.ignored', {
                      count: recorder.ignoredNotes,
                    })}
                  </p>
                )}
              </div>
            ) : (
              <div className="sc-record__controls">
                {layout === 'PIANO' && (
                  <div className="sc-create-blank__segment" role="group" aria-label={t('upload.record.separate.label')}>
                    <span className="sc-record__inline-label">{t('upload.record.separate.label')}</span>
                    <button
                      type="button"
                      className={`sc-btn sc-btn--sm ${recorder.separate ? '' : 'sc-btn--primary'}`}
                      aria-pressed={!recorder.separate}
                      disabled={busy}
                      onClick={() => recorder.setSeparate(false)}
                    >
                      {t('upload.record.separate.both')}
                    </button>
                    {[0, 1].map((staff) => (
                      <button
                        key={staff}
                        type="button"
                        className={`sc-btn sc-btn--sm ${recorder.separate && recorder.activeStaff === staff ? 'sc-btn--primary' : ''}`}
                        aria-pressed={recorder.separate && recorder.activeStaff === staff}
                        aria-keyshortcuts={staff === 0 ? 'Control+ArrowUp' : 'Control+ArrowDown'}
                        disabled={busy}
                        onClick={() => recorder.selectStaff(staff)}
                      >
                        {t(staff === 0 ? 'upload.record.separate.upper' : 'upload.record.separate.lower')}
                        {recorder.separate && ` (${cursorText(recorder.cursors[staff])})`}
                        <kbd className="sc-record__kbd">Ctrl+{staff === 0 ? '↑' : '↓'}</kbd>
                      </button>
                    ))}
                  </div>
                )}
                {recorder.separate && <Hint text={t('upload.record.separate.hint')} />}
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
                  <button
                    type="button"
                    className={`sc-btn sc-btn--sm ${recorder.triplet ? 'sc-btn--primary' : ''}`}
                    aria-pressed={recorder.triplet}
                    disabled={busy || !recorder.canTriplet}
                    aria-keyshortcuts="Control+3"
                    onClick={recorder.toggleTriplet}
                  >
                    {t('upload.record.triplet')}
                    <kbd className="sc-record__kbd">Ctrl+3</kbd>
                  </button>
                </div>
                <div className="sc-create-blank__segment">
                  <button
                    type="button"
                    className="sc-btn sc-btn--sm"
                    disabled={busy || !recorder.canUndo}
                    aria-keyshortcuts="+"
                    onClick={recorder.addTie}
                  >
                    {t('upload.record.tie')}
                    <kbd className="sc-record__kbd">+</kbd>
                  </button>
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
                    disabled={busy || !recorder.canUndo}
                    aria-keyshortcuts="Backspace"
                    onClick={recorder.undoStep}
                  >
                    {t('upload.record.undoStep')}
                  </button>
                  {settings.layout === 'PIANO' && (
                    <button
                      type="button"
                      className="sc-btn sc-btn--sm"
                      disabled={busy || recorder.moveTarget === null}
                      aria-keyshortcuts="Control+Shift+ArrowUp Control+Shift+ArrowDown"
                      onClick={() => recorder.moveTarget !== null && recorder.moveLastToStaff(recorder.moveTarget)}
                    >
                      {t('upload.record.moveStaff')}
                      <kbd className="sc-record__kbd">Ctrl+Shift+{recorder.moveTarget === 1 ? '↓' : '↑'}</kbd>
                    </button>
                  )}
                </div>
                <Hint text={t('upload.record.shortcutHint')} />
              </div>
            )}

            <p className="sc-record__status" role="status" aria-atomic="true">
              {phase === 'countin' && <span className="sc-record__count">{recorder.countIn}</span>}
              {statusText}
              {idleHint && <Hint text={idleHint} />}
            </p>
          </section>
        </div>

        <section className="sc-create-blank sc-record__preview" aria-label={t('upload.record.preview')}>
          <div className="sc-record__listen">
            {keyGuess && (
              <div className="sc-record__key-hint" role="status">
                <span>
                  {t('upload.record.keyGuess.text', {
                    key: keyName(keyGuess.fifths, keyGuess.mode),
                    accidentals: accidentalsLabel(keyGuess.fifths),
                  })}
                </span>
                <button
                  type="button"
                  className="sc-btn sc-btn--sm"
                  disabled={busy}
                  onClick={() => {
                    setKeyFifths(keyGuess.fifths);
                    setMode(keyGuess.mode);
                  }}
                >
                  {t('upload.record.keyGuess.apply')}
                </button>
              </div>
            )}
            {recorder.canUndoCut && (
              <button
                type="button"
                className="sc-btn sc-btn--sm"
                disabled={recording || busy}
                onClick={recorder.undoCut}
              >
                <Icon name="chevronLeft" size={15} />
                {t('upload.record.cut.undo')}
              </button>
            )}
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              disabled={recording || busy || !hasContent || calibrating}
              aria-pressed={cutOpen}
              onClick={() => (cutOpen ? closeCut() : setCutOpen(true))}
            >
              <Icon name="trash" size={15} />
              {t('upload.record.cut.open')}
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              disabled={recording || busy || !hasContent || calibrating || playback.state === 'loading'}
              onClick={() => (playback.state === 'playing' ? playback.stop() : void playback.play())}
            >
              <Icon name={playback.state === 'playing' ? 'pause' : 'play'} size={15} />
              {t(
                playback.state === 'playing'
                  ? 'upload.record.listen.stop'
                  : playback.state === 'loading'
                    ? 'upload.record.listen.loading'
                    : 'upload.record.listen.play',
              )}
            </button>
          </div>
          {cutOpen && hasContent && (
            <div className="sc-record__cut" role="group" aria-label={t('upload.record.cut.title')}>
              <span className="sc-record__cut-label" title={t('upload.record.cut.hint')}>
                {!cutRange
                  ? t('upload.record.cut.pick')
                  : cutAnchor !== null
                    ? t('upload.record.cut.end', { n: cutRange.start })
                    : cutRange.start === cutRange.end
                      ? t('upload.record.cut.one', { n: cutRange.start })
                      : t('upload.record.cut.many', { from: cutRange.start, to: cutRange.end })}
              </span>
              <button
                type="button"
                className="sc-btn sc-btn--sm sc-btn--danger"
                disabled={recording || busy || !cutRange || cutAnchor !== null}
                onClick={() => {
                  if (!cutRange) return;
                  recorder.deleteMeasures(cutRange.start, Math.min(cutRange.end, measureCount));
                  closeCut();
                }}
              >
                <Icon name="trash" size={15} />
                {t('upload.record.cut.apply')}
              </button>
              <button type="button" className="sc-btn sc-btn--sm" onClick={closeCut}>
                {t('upload.record.cut.cancel')}
              </button>
            </div>
          )}
          <MusicXmlViewer
            xml={previewXml}
            playhead={playback.playhead}
            selectedMeasureRange={cutOpen ? cutRange : null}
            onMeasureClick={cutOpen ? pickCutMeasure : undefined}
          />
        </section>

        <div className="sc-record__actions">
          <div className="sc-record__raw">
            <input
              ref={fileRef}
              type="file"
              accept=".json,.mid,.midi"
              hidden
              onChange={(e) => {
                void openRawFile(e.target.files?.[0]);
                e.target.value = ''; // chọn lại đúng file đó vẫn nhận
              }}
            />
            <button
              type="button"
              className="sc-btn"
              disabled={busy || recording || calibrating}
              onClick={() => void pickRawFile()}
            >
              {t('upload.record.raw.open')}
            </button>
            <button type="button" className="sc-btn" disabled={recording || !hasRaw} onClick={downloadRaw}>
              {t('upload.record.raw.download')}
            </button>
            {import.meta.env.DEV && hasRaw && !recording && (
              <button type="button" className="sc-btn" disabled={busy} onClick={() => void recorder.replay()}>
                {t('upload.record.raw.replay')}
              </button>
            )}
          </div>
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
        {duplicateDialog}
      </main>
    </div>
  );
}
