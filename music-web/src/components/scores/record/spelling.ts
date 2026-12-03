/**
 * Chọn tên nốt (Đô♯ hay Rê♭) cho các nốt ngoài khóa nhạc của phần đã ghi. Nốt trong khóa và nốt tự nhiên giữ như
 * {@link spellMidi}; còn lại theo thứ tự: âm dẫn của giọng thứ viết nâng, nốt trong hợp âm viết sao cho thành các quãng
 * ba / quãng năm, rồi theo hướng đi tới nốt kế (đi lên dùng ♯, đi xuống dùng ♭).
 */
import { spellMidi, spellMidiRelative, STEPS } from '../../editor/notes/pitch';
import type { Pitch } from '../../editor/notes/pitch';
import { tonicOf } from './keyDetect';
import type { RecordSettings, TimedChord, Tracks } from './recording';

/** Khoảng cách (nửa cung) coi là đi liền bậc. */
const STEPWISE = 2;
/** Số bậc của các quãng thuận: 3 và 4 nửa cung là quãng ba, 5 là quãng bốn, 7 là quãng năm, 8 và 9 là quãng sáu. */
const DEGREES: Record<number, number> = { 3: 2, 4: 2, 5: 3, 7: 4, 8: 5, 9: 5 };

const diatonic = (p: Pitch): number => p.octave * 7 + STEPS.indexOf(p.step);

/** Số quãng viết sai bậc giữa cách viết này và các nốt khác của hợp âm. */
const misspelled = (midi: number, pitch: Pitch, others: { midi: number; pitch: Pitch }[]): number =>
  others.filter((o) => {
    const low = midi < o.midi ? { midi, pitch } : o;
    const high = midi < o.midi ? o : { midi, pitch };
    const expected = DEGREES[(high.midi - low.midi) % 12];
    return expected !== undefined && (diatonic(high.pitch) - diatonic(low.pitch)) % 7 !== expected;
  }).length;

/** Hướng đi của nốt: theo nốt liền bậc ở hợp âm kế, không có thì theo hợp âm trước; nhảy quãng thì coi như đi lên. */
const directionOf = (midi: number, previous: TimedChord | undefined, next: TimedChord | undefined): 1 | -1 => {
  const nearest = (chord: TimedChord | undefined) =>
    chord?.pitches
      .map((p) => p - midi)
      .filter((d) => d !== 0 && Math.abs(d) <= STEPWISE)
      .sort((a, b) => Math.abs(a) - Math.abs(b))[0];
  const ahead = nearest(next);
  if (ahead !== undefined) return ahead > 0 ? 1 : -1;
  const behind = nearest(previous);
  return behind !== undefined && behind > 0 ? -1 : 1;
};

/** Tên các nốt của từng hợp âm, cùng thứ tự với `pitches`. `fromUnits`: chỉ tính các hợp âm còn vang sau mốc này. */
export function spellTracks(
  tracks: Tracks,
  settings: Pick<RecordSettings, 'keyFifths' | 'mode'>,
  fromUnits = 0,
): Map<TimedChord, Pitch[]> {
  const { keyFifths: fifths, mode } = settings;
  const leading = mode === 'MINOR' ? (tonicOf(fifths, mode) + 11) % 12 : -1;
  const out = new Map<TimedChord, Pitch[]>();
  for (const track of tracks) {
    for (const lane of [track.filter((c) => !c.voice), track.filter((c) => c.voice === 2)]) {
      lane.forEach((chord, i) => {
        if (chord.start + chord.length <= fromUnits) return;
        const options = chord.pitches.map((midi) => {
          if (midi % 12 === leading) return [spellMidiRelative(midi, fifths, 1)];
          const sharp = spellMidi(midi, fifths, 1);
          const flat = spellMidi(midi, fifths, -1);
          return sharp.step === flat.step ? [sharp] : [sharp, flat];
        });
        // Nốt chỉ có một cách viết làm mốc cho các nốt còn lại của hợp âm
        const fixed = chord.pitches.flatMap((midi, k) =>
          options[k].length === 1 ? [{ midi, pitch: options[k][0] }] : [],
        );
        out.set(
          chord,
          chord.pitches.map((midi, k) => {
            const [sharp, flat] = options[k];
            if (!flat) return sharp;
            const wrong = misspelled(midi, sharp, fixed) - misspelled(midi, flat, fixed);
            if (wrong !== 0) return wrong < 0 ? sharp : flat;
            return directionOf(midi, lane[i - 1], lane[i + 1]) > 0 ? sharp : flat;
          }),
        );
      });
    }
  }
  return out;
}
