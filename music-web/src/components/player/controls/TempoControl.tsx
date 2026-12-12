import { PlayerPopover } from './PlayerPopover';
import {
  bpmOfPercent,
  DEFAULT_TEMPO_PERCENT,
  MAX_TEMPO_PERCENT,
  MIN_TEMPO_PERCENT,
  percentForBpm,
} from '../state/settings';
import { t } from '../../../i18n/core';

const PRESETS = [50, 75, 100];

interface Props {
  /** Tempo hiện tại (% so với tempo gốc). */
  percent: number;
  /** Tempo gốc của bản nhạc (nốt đen mỗi phút): người dùng xem và chọn tốc độ theo BPM. */
  baseBpm: number;
  onChange: (percent: number) => void;
  disabled?: boolean;
  /** Chỉ vẽ nội dung, dùng trong bottom sheet trên điện thoại. */
  inline?: boolean;
}

/**
 * Điều khiển tốc độ theo BPM, trong khoảng 20–200% tempo gốc: thanh trượt từng BPM, ba mức nhanh (nửa, ba phần tư, tempo
 * gốc), nhấp đúp thanh trượt để về tempo gốc.
 */
export function TempoControl({ percent, baseBpm, onChange, disabled, inline }: Props) {
  const bpm = bpmOfPercent(percent, baseBpm);
  const minBpm = bpmOfPercent(MIN_TEMPO_PERCENT, baseBpm);
  const maxBpm = bpmOfPercent(MAX_TEMPO_PERCENT, baseBpm);
  const changed = percent !== DEFAULT_TEMPO_PERCENT;
  return (
    <PlayerPopover
      inline={inline}
      label={t('player.tempo.label', { bpm })}
      title={t('player.tempo.title')}
      disabled={disabled}
      buttonClassName={changed ? 'pl-chip--on' : undefined}
      trigger={
        <span className="pl-tempo__value">
          <strong>{bpm}</strong>
          <span className="pl-tempo__bpm">BPM</span>
        </span>
      }
    >
      <div className="pl-tempo">
        <div className="pl-tempo__head">
          <span>{t('player.tempo.head')}</span>
          <output className="pl-tempo__out" aria-live="off">
            {bpm} BPM
          </output>
        </div>
        <input
          type="range"
          className="pl-range"
          min={minBpm}
          max={maxBpm}
          step={1}
          value={bpm}
          aria-label={t('player.tempo.slider')}
          aria-valuetext={`${bpm} BPM`}
          onChange={(e) => onChange(percentForBpm(Number(e.target.value), baseBpm, percent))}
          onDoubleClick={() => onChange(DEFAULT_TEMPO_PERCENT)}
        />
        <div className="pl-tempo__scale" aria-hidden="true">
          <span>{minBpm}</span>
          <span>{maxBpm}</span>
        </div>
        <div className="pl-tempo__presets" role="group" aria-label={t('player.tempo.presets')}>
          {PRESETS.map((value) => (
            <button
              key={value}
              type="button"
              className={`pl-preset${percent === value ? ' pl-preset--active' : ''}`}
              aria-pressed={percent === value}
              onClick={() => onChange(value)}
            >
              {bpmOfPercent(value, baseBpm)}
            </button>
          ))}
        </div>
      </div>
    </PlayerPopover>
  );
}
