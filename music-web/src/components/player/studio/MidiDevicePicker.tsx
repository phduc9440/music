import { useId } from 'react';
import { t } from '../../../i18n/core';
import type { MidiStatus } from '../engine/webMidiInput';

interface Props {
  status: MidiStatus | null;
  /** Cổng đã chọn; null là nghe mọi đàn. */
  value: string | null;
  disabled?: boolean;
  onChange: (deviceId: string | null) => void;
}

/** Chọn đàn MIDI để nghe; chỉ hiện khi có từ hai cổng trở lên (một đàn thì không có gì để chọn). */
export function MidiDevicePicker({ status, value, disabled, onChange }: Props) {
  const id = useId();
  if (status?.state !== 'ready' || status.available.length < 2) return null;
  // Đàn đã chọn đang không cắm: đang nghe mọi đàn, nên hiện đúng như vậy
  const current = status.available.some((d) => d.id === value) ? value : null;
  return (
    <div className="midi-device-picker">
      <label className="sc-label" htmlFor={id}>
        {t('studioPlayer.setup.midi.device')}
      </label>
      <select
        id={id}
        className="sc-input"
        value={current ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value || null)}
      >
        <option value="">{t('studioPlayer.setup.midi.allDevices')}</option>
        {status.available.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}
          </option>
        ))}
      </select>
    </div>
  );
}
