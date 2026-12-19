/** Phát đúng theo ký hiệu: các trường hợp từng phát sai (dấu lặng ẩn <forward>, nốt hoa mỹ, láy, tremolo, <sound dynamics>). */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildPlayback } from '../../src/components/editor/audio/playback.ts';
import { ScoreDocument } from '../../src/components/editor/core/ScoreDocument.ts';
import { note, score } from './support/score.mjs';

const plan = (measures, opts) => buildPlayback(ScoreDocument.parse(score(measures, opts)), 60);
const sounding = (p) => p.notes.filter((n) => !n.silent);
const withNotations = (xml, notations) => xml.replace('</note>', `<notations>${notations}</notations></note>`);
const whole = (pitch, opts = {}) => note(pitch, { dur: 4, type: 'whole', ...opts });
const ornamentMidis = (p) => sounding(p).filter((n) => n.ornament).map((n) => n.midi);

test('dấu lặng ẩn bằng <forward> cuối ô: ô vẫn đủ phách, ô sau không bị dời lên', () => {
  const p = plan([note('C4') + '<forward><duration>3</duration></forward>', whole('D4')]);
  assert.equal(p.measures[0].lengthBeats, 4);
  assert.equal(sounding(p).find((n) => n.midi === 62).beat, 4);
});

test('nốt hoa mỹ SAU (ghi sau nốt cuối ô): lấy thời gian ở cuối nốt trước, không dời nốt đầu ô sau', () => {
  // như ô 6 bài Hang Belem: La đen luyến sang hai nốt hoa mỹ Đô–La nhỏ trước vạch nhịp
  const p = plan([note('A4', { dur: 3, type: 'half', dots: 1 }) + note('A4') + note('C5', { grace: true, type: '16th' }) +
    note('A4', { grace: true, type: '16th' }), whole('G4')]);
  const s = sounding(p);
  const graces = s.filter((n) => n.beat > 3 && n.beat < 4);
  assert.deepEqual(graces.map((n) => n.midi), [72, 69]);
  assert.equal(graces[1].beatEnd, 4);
  const main = s.find((n) => n.midi === 69 && n.beat === 3);
  assert.equal(main.beatEnd, 3.75, 'nốt La thứ hai nhường 1/4 phách cuối cho hai nốt hoa mỹ');
  assert.equal(s.find((n) => n.midi === 67).beat, 4);
});

test('nốt hoa mỹ cuối bè 1 không bị gán cho bè 2 sau <backup>', () => {
  const p = plan([
    whole('C5', { voice: 1 }) + note('A4', { grace: true, type: 'eighth', voice: 1 }) +
      '<backup><duration>4</duration></backup>' + whole('C4', { voice: 2 }),
    whole('G4', { voice: 1 }),
  ]);
  const s = sounding(p);
  assert.equal(s.find((n) => n.midi === 69).beatEnd, 4);
  assert.equal(s.find((n) => n.midi === 60).beat, 0);
  assert.equal(s.find((n) => n.midi === 60).beatEnd, 4, 'bè 2 không bị cắt');
});

test('nốt hoa mỹ trước dấu lặng và ở cuối bài vẫn được phát', () => {
  const rest = plan([note('A4', { grace: true, type: 'eighth' }) + note(null) + note('C4', { dur: 3, type: 'half', dots: 1 })]);
  assert.equal(sounding(rest).find((n) => n.midi === 69).beat, 0);
  const end = plan([whole('C4') + note('B4', { grace: true, type: 'eighth' })]);
  assert.ok(sounding(end).some((n) => n.midi === 71));
});

test('láy: nốt kề theo dấu hóa đã có trong ô; dấu hóa dưới láy áp cho nốt kề dưới', () => {
  const sharpF = '<note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch><duration>2</duration><type>half</type><accidental>sharp</accidental></note>';
  const trill = plan([sharpF + withNotations(note('E4', { dur: 2, type: 'half' }), '<ornaments><trill-mark/></ornaments>')]);
  assert.deepEqual([...new Set(ornamentMidis(trill))].sort(), [64, 66]);
  const mordent = plan([withNotations(whole('D4'), '<ornaments><mordent/><accidental-mark placement="below">sharp</accidental-mark></ornaments>')]);
  assert.deepEqual(ornamentMidis(mordent), [62, 61, 62]);
  const above = plan([withNotations(whole('D4'), '<ornaments><inverted-mordent/><accidental-mark>flat</accidental-mark></ornaments>')]);
  assert.deepEqual(ornamentMidis(above), [62, 63, 62]);
});

test('láy vòng ngược và láy vòng trễ được phát', () => {
  const inverted = plan([withNotations(whole('D4'), '<ornaments><inverted-turn/></ornaments>')]);
  assert.deepEqual(ornamentMidis(inverted), [60, 62, 64, 62]);
  const delayed = sounding(plan([withNotations(whole('D4'), '<ornaments><delayed-turn/></ornaments>')])).filter((n) => n.ornament);
  assert.deepEqual(delayed.map((n) => n.midi), [62, 64, 62, 60, 62]);
  assert.ok(delayed[1].time > 2, 'hình láy nằm ở cuối nốt');
});

test('tremolo một nốt: đánh lặp theo số gạch', () => {
  const p = plan([withNotations(note('C4', { dur: 2, type: 'half' }), '<ornaments><tremolo type="single">2</tremolo></ornaments>') + note('D4', { dur: 2, type: 'half' })]);
  const repeats = sounding(p).filter((n) => n.midi === 60);
  assert.equal(repeats.length, 8); // nốt trắng, 2 gạch = 8 móc kép
  assert.ok(repeats.every((n) => n.time < 2));
});

test('<sound dynamics> là phần trăm của forte (90): f của MuseScore nghe như f', () => {
  const dyn = (name, sound = '') => `<direction><direction-type><dynamics><${name}/></dynamics></direction-type>${sound}</direction>`;
  const sound = sounding(plan([dyn('f', '<sound dynamics="106.67"/>') + whole('C4'), dyn('p', '<sound dynamics="60"/>') + whole('C4')]));
  const named = sounding(plan([dyn('f') + whole('C4'), dyn('p') + whole('C4')]));
  assert.ok(Math.abs(sound[0].gain - named[0].gain) < 0.02, `${sound[0].gain} vs ${named[0].gain}`);
  assert.ok(Math.abs(sound[1].gain - named[1].gain) < 0.02, `${sound[1].gain} vs ${named[1].gain}`);
});
