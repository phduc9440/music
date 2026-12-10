/**
 * Các lệnh sửa MusicXML của trình chỉnh sửa. Mỗi lệnh sửa DOM trong {@link ScoreDocument} và trả về bản sao ô nhịp
 * trước/sau để {@link History} hoàn tác, làm lại. Không phụ thuộc React hay OSMD.
 */
import type { NoteInfo, ScoreDocument } from './ScoreDocument';
import { AccidentalState, accidentalName, inRange, isStep, movePitch, pitchToMidi } from '../notes/pitch';
import type { Pitch, PitchOp } from '../notes/pitch';
import { t } from '../../../i18n/core';

/** Bản sao một ô nhịp trước và sau khi sửa. */
export interface MeasureSnapshot {
  partIndex: number;
  measureIndex: number;
  before: Element;
  after: Element;
}

/** Một thao tác đã áp dụng, đủ dữ liệu để hoàn tác / làm lại. */
export interface EditCommand {
  /** Nhãn của lệnh, ví dụ "Lên nửa cung". */
  label: EditLabel;
  snapshots: MeasureSnapshot[];
  /** Id các nốt bị đổi (kể cả nốt nối kéo theo). */
  changedIds: string[];
  /** Vùng chọn nên đặt sau lệnh (khi id đổi, ví dụ sau khi chèn dấu lặng); không có thì giữ vùng chọn cũ. */
  selectAfter?: string[];
  /** Phần đầu file (tiêu đề, tác giả...) trước và sau khi sửa; chỉ có ở lệnh sửa các chữ đầu bản nhạc. */
  head?: { before: Element[]; after: Element[] };
  /** Toàn bộ các part trước và sau khi sửa; chỉ có ở lệnh làm đổi số ô nhịp (thêm/xóa ô). */
  parts?: { before: Element[]; after: Element[] };
}

/** Lý do một thao tác không thực hiện được. */
export type EditFailure =
  | 'range'
  | 'rest'
  | 'duplicate'
  | 'unison'
  | 'unchanged'
  | 'empty'
  | 'restKept'
  | 'tuplet'
  | 'tupletFit'
  | 'tupletType'
  | 'tupletSelect'
  | 'noTuplet'
  | 'tie'
  | 'noSpace'
  | 'divisions'
  | 'unsupported'
  | 'tieTarget'
  | 'slurTarget'
  | 'lyricTarget'
  | 'badValue'
  | 'badChord'
  | 'hairpinTarget'
  | 'spanTarget'
  | 'arpeggioTarget'
  | 'glissTarget'
  | 'graceTarget'
  | 'noSection'
  | 'barRepeat'
  | 'breakFirst'
  | 'noRepeat'
  | 'noMeasure'
  | 'lastMeasure'
  | 'voiceMain'
  | 'voiceNone'
  | 'hasBass'
  | 'lastStaff'
  | 'noStaff';

export type EditResult = { ok: true; command: EditCommand } | { ok: false; reason: EditFailure };

/** Nhãn lệnh hoàn tác: chuỗi có sẵn, hoặc khóa dịch được đổi sang ngôn ngữ hiện tại lúc hiển thị. */
export type EditLabel = string | { key: string; params?: Record<string, string | number> };

export const resolveLabel = (label: EditLabel): string =>
  typeof label === 'string' ? label : t(label.key, label.params);

/** Thông báo cho từng lý do thất bại, theo ngôn ngữ hiện tại. */
export const editFailureMessage = (reason: EditFailure): string => t(`editor.failure.${reason}`);

/** Thẻ con trực tiếp đầu tiên tên `tag` (thỏa `pred` nếu có). */
export const childOf = (parent: Element, tag: string, pred?: (el: Element) => boolean): Element | undefined =>
  Array.from(parent.children).find((c) => c.tagName === tag && (!pred || pred(c)));

/** Nội dung chữ đã bỏ khoảng trắng hai đầu; chuỗi rỗng nếu không có phần tử. */
export const textOf = (el?: Element): string => el?.textContent?.trim() ?? '';

/** Đọc cao độ của thẻ <note>; null nếu là dấu lặng hoặc dữ liệu thiếu. */
export const readPitch = (note: Element): Pitch | null => {
  const pitch = childOf(note, 'pitch');
  if (!pitch) return null;
  const step = childOf(pitch, 'step')?.textContent?.trim() ?? '';
  const octave = Number(childOf(pitch, 'octave')?.textContent);
  // Giữ vi cung: làm tròn tới bội của 0,5 chứ không tới số nguyên
  const alter = Math.round((Number(childOf(pitch, 'alter')?.textContent ?? 0) || 0) * 2) / 2;
  if (!isStep(step) || !Number.isFinite(octave)) return null;
  return { step, alter, octave };
};

/** Ghi lại <step>, <alter> (chỉ khi khác 0), <octave> theo đúng thứ tự của MusicXML. */
export const writePitch = (note: Element, value: Pitch): void => {
  const pitch = childOf(note, 'pitch');
  if (!pitch) return;
  const owner = pitch.ownerDocument;
  pitch.replaceChildren();
  const add = (tag: string, text: string) => {
    const el = owner.createElement(tag);
    el.textContent = text;
    pitch.appendChild(el);
  };
  add('step', value.step);
  if (value.alter !== 0) add('alter', String(value.alter));
  add('octave', String(value.octave));
};

/** Các phần tử đứng sau <accidental> trong thứ tự của MusicXML. */
const AFTER_ACCIDENTAL = [
  'time-modification',
  'stem',
  'notehead',
  'notehead-text',
  'staff',
  'beam',
  'notations',
  'lyric',
];

/** Đặt (hoặc xóa khi alter = null) thẻ <accidental> của nốt, đúng vị trí theo lược đồ MusicXML. */
const setAccidental = (note: Element, alter: number | null): void => {
  Array.from(note.children)
    .filter((c) => c.tagName === 'accidental')
    .forEach((c) => c.remove());
  if (alter === null) return;
  const el = note.ownerDocument.createElement('accidental');
  el.textContent = accidentalName(alter);
  const children = Array.from(note.children);
  const lastBase = [...children].reverse().find((c) => c.tagName === 'type' || c.tagName === 'dot');
  if (lastBase) {
    lastBase.after(el);
    return;
  }
  const next = children.find((c) => AFTER_ACCIDENTAL.includes(c.tagName));
  if (next) next.before(el);
  else note.appendChild(el);
};

export const hasTie = (note: Element, type: 'start' | 'stop'): boolean =>
  Array.from(note.children).some((c) => c.tagName === 'tie' && c.getAttribute('type') === type);

/** Nốt cùng cao độ, cùng bè nối với nốt đã cho (nối tới trước và sau), không gồm chính nó. */
const tieChain = (doc: ScoreDocument, info: NoteInfo, indexOf: Map<string, number>): NoteInfo[] => {
  const all = doc.notes;
  const start = indexOf.get(info.id) ?? -1;
  if (start < 0) return [];
  const same = (a: NoteInfo, b: NoteInfo) =>
    a.partIndex === b.partIndex && a.staff === b.staff && a.voice === b.voice && a.midi === b.midi;
  const chain: NoteInfo[] = [];
  let current = info;
  let from = start;
  while (hasTie(current.element, 'start')) {
    const next = all.slice(from + 1).find((n) => same(n, current) && hasTie(n.element, 'stop'));
    if (!next) break;
    chain.push(next);
    current = next;
    from = indexOf.get(next.id) ?? all.length;
  }
  current = info;
  from = start;
  while (hasTie(current.element, 'stop')) {
    const prev = all
      .slice(0, from)
      .reverse()
      .find((n) => same(n, current) && hasTie(n.element, 'start'));
    if (!prev) break;
    chain.push(prev);
    current = prev;
    from = indexOf.get(prev.id) ?? 0;
  }
  return chain;
};

/** Tính lại dấu hóa hiển thị của mọi nốt trong một ô nhịp theo trạng thái dấu hóa của từng khuông. */
export const refreshAccidentals = (doc: ScoreDocument, partIndex: number, measureIndex: number): void => {
  const fifths = doc.keyAtPart(partIndex, measureIndex);
  const byStaff = new Map<number, NoteInfo[]>();
  for (const info of doc.notes) {
    if (info.partIndex !== partIndex || info.measureIndex !== measureIndex || info.isRest) continue;
    const list = byStaff.get(info.staff) ?? [];
    list.push(info);
    byStaff.set(info.staff, list);
  }
  for (const list of byStaff.values()) {
    const state = new AccidentalState(fifths);
    // sort ổn định: cùng thời điểm giữ thứ tự trong file
    const ordered = [...list].sort((a, b) => a.onsetKey - b.onsetKey);
    for (const info of ordered) {
      const pitch = readPitch(info.element);
      if (!pitch) continue;
      // Nốt nối (stop) không vẽ lại dấu hóa và cũng không làm đổi trạng thái dấu hóa của ô: nốt cùng cao độ đứng sau
      // (không nối) vẫn phải ghi lại dấu hóa, nếu không sẽ bị đọc thành nốt tự nhiên.
      if (hasTie(info.element, 'stop')) continue;
      setAccidental(info.element, state.visit(pitch));
    }
  }
};

export const chordKey = (n: NoteInfo): string =>
  `${n.partIndex}|${n.measureIndex}|${n.staff}|${n.voice}|${n.entryIndex}`;

/** Ký hiệu áp lên nốt đang chọn. */
export type SymbolOp = 'sharp' | 'flat' | 'natural' | 'rest' | 'delete' | 'tie' | 'slur';

const symbolLabel = (op: SymbolOp): EditLabel => ({ key: `editor.cmd.symbol.${op}` });

export type Touched = Map<string, { partIndex: number; measureIndex: number }>;

export const touch = (touched: Touched, info: NoteInfo): void => {
  touched.set(`${info.partIndex}|${info.measureIndex}`, { partIndex: info.partIndex, measureIndex: info.measureIndex });
};

/**
 * Chụp các ô nhịp bị ảnh hưởng, chạy `apply` để sửa DOM, tính lại id và dấu hóa hiển thị, rồi chụp lại để dựng lệnh.
 */
export function commitEdit(
  doc: ScoreDocument,
  label: EditLabel,
  touched: Touched,
  changedIds: string[],
  apply: () => void,
): EditCommand {
  const snapshots: MeasureSnapshot[] = [...touched.values()].map((t) => ({
    ...t,
    before: doc.getMeasure(t.partIndex, t.measureIndex)?.cloneNode(true) as Element,
    after: null as unknown as Element,
  }));
  apply();
  doc.reindex();
  for (const t of touched.values()) refreshAccidentals(doc, t.partIndex, t.measureIndex);
  for (const s of snapshots) s.after = doc.getMeasure(s.partIndex, s.measureIndex)?.cloneNode(true) as Element;
  return { label, snapshots, changedIds };
}

type Mover = (old: Pitch, info: NoteInfo) => Pitch | 'range';

/**
 * Đổi cao độ từng nốt đã chọn theo `mover`. Dấu lặng bị bỏ qua; nốt có dấu nối kéo theo cả chuỗi nốt nối (nhận cùng
 * cao độ mới). Nếu có nốt vượt A0–C8, làm trùng cao độ trong hợp âm, hoặc không có gì thay đổi thì không sửa gì.
 */
function transformPitches(doc: ScoreDocument, ids: readonly string[], label: EditLabel, mover: Mover): EditResult {
  const selected = ids.map((id) => doc.getInfo(id)).filter((n): n is NoteInfo => n !== undefined);
  const pitched = selected.filter((n) => !n.isRest && readPitch(n.element));
  if (pitched.length === 0) return { ok: false, reason: 'rest' };

  const indexOf = new Map<string, number>();
  doc.notes.forEach((n, i) => indexOf.set(n.id, i));

  // Cao độ mới của từng nốt (nốt chọn trước, rồi nốt nối nhận cùng cao độ với nốt gốc)
  const next = new Map<string, Pitch>();
  for (const info of pitched) {
    const moved = mover(readPitch(info.element) as Pitch, info);
    if (moved === 'range') return { ok: false, reason: 'range' };
    next.set(info.id, moved);
  }
  for (const info of pitched) {
    const moved = next.get(info.id) as Pitch;
    for (const tied of tieChain(doc, info, indexOf)) {
      if (!next.has(tied.id)) next.set(tied.id, moved);
    }
  }

  const unchanged = [...next].every(([id, pitch]) => {
    const old = readPitch((doc.getInfo(id) as NoteInfo).element);
    return old && old.step === pitch.step && old.alter === pitch.alter && old.octave === pitch.octave;
  });
  if (unchanged) return { ok: false, reason: 'unchanged' };

  // Không để hai nốt trong cùng hợp âm trùng cao độ
  const touchedChords = new Set<string>();
  for (const id of next.keys()) touchedChords.add(chordKey(doc.getInfo(id) as NoteInfo));
  const seen = new Map<string, Set<number>>();
  for (const info of doc.notes) {
    if (info.isRest || info.isGrace) continue;
    const key = chordKey(info);
    if (!touchedChords.has(key)) continue;
    const pitch = next.get(info.id) ?? readPitch(info.element);
    if (!pitch) continue;
    const midi = pitchToMidi(pitch);
    const set = seen.get(key) ?? new Set<number>();
    if (set.has(midi)) return { ok: false, reason: 'duplicate' };
    set.add(midi);
    seen.set(key, set);
  }

  const touched: Touched = new Map();
  for (const id of next.keys()) touch(touched, doc.getInfo(id) as NoteInfo);
  const command = commitEdit(doc, label, touched, [...next.keys()], () => {
    for (const [id, pitch] of next) writePitch((doc.getInfo(id) as NoteInfo).element, pitch);
  });
  return { ok: true, command };
}

/**
 * Đổi cao độ cho các nốt đã chọn.
 * @param doc tài liệu đang sửa
 * @param ids id các nốt đang chọn
 * @param op thao tác
 * @param count số lần lặp thao tác (kéo nốt nhiều bậc vẫn là một lệnh)
 * @returns lệnh đã áp dụng (để đưa vào lịch sử) hoặc lý do thất bại; khi thất bại DOM không thay đổi
 */
export function changePitch(doc: ScoreDocument, ids: readonly string[], op: PitchOp, count = 1): EditResult {
  const label: EditLabel =
    count > 1 ? { key: `editor.cmd.pitchMany.${op}`, params: { count } } : { key: `editor.cmd.pitch.${op}` };
  return transformPitches(doc, ids, label, (old, info) => {
    let moved: Pitch = old;
    for (let i = 0; i < count; i++) {
      const step = movePitch(moved, op, doc.keyAtPart(info.partIndex, info.measureIndex));
      if (step === 'range') return 'range';
      moved = step;
    }
    return moved;
  });
}

/**
 * Đặt dấu thăng / giáng / bình cho nốt đã chọn (giữ nguyên bậc và quãng tám). Bấm lại dấu đang có thì trở về
 * nốt tự nhiên (alter 0).
 */
export function setAlteration(
  doc: ScoreDocument,
  ids: readonly string[],
  kind: 'sharp' | 'flat' | 'natural',
): EditResult {
  const target = kind === 'sharp' ? 1 : kind === 'flat' ? -1 : 0;
  return transformPitches(doc, ids, symbolLabel(kind), (old) => {
    const moved = { ...old, alter: old.alter === target ? 0 : target };
    return inRange(pitchToMidi(moved)) ? moved : 'range';
  });
}

/** Biến thẻ <note> thành dấu lặng cùng trường độ: thay <pitch> bằng <rest/>, bỏ dấu hóa, dấu nối, cán và nét nối. */
const convertToRest = (note: Element): void => {
  const owner = note.ownerDocument;
  Array.from(note.children).forEach((c) => {
    if (c.tagName === 'pitch') c.replaceWith(owner.createElement('rest'));
    else if (['accidental', 'tie', 'stem', 'notehead', 'beam', 'chord'].includes(c.tagName)) c.remove();
    else if (c.tagName === 'notations') {
      Array.from(c.children)
        .filter((n) => n.tagName === 'tied' || n.tagName === 'slur')
        .forEach((n) => n.remove());
      if (c.children.length === 0) c.remove();
    }
  });
};

/** Các thẻ <slur> nằm trong <notations> của một nốt. */
export const slursOf = (note: Element): Element[] =>
  Array.from(note.children)
    .filter((c) => c.tagName === 'notations')
    .flatMap((n) => Array.from(n.children))
    .filter((c) => c.tagName === 'slur');

/**
 * Với các nốt sắp bị xóa/đổi thành dấu lặng, tìm đầu kia của dấu luyến dính vào chúng (nằm ở nốt khác) để gỡ nốt,
 * tránh để lại dấu luyến mồ côi.
 */
const slurPartners = (doc: ScoreDocument, removed: ReadonlySet<NoteInfo>) => {
  const out: { info: NoteInfo; type: string; number: string }[] = [];
  doc.notes.forEach((n, index) => {
    if (!removed.has(n)) return;
    for (const slur of slursOf(n.element)) {
      const type = slur.getAttribute('type');
      const number = slur.getAttribute('number') ?? '1';
      const wanted = type === 'start' ? 'stop' : 'start';
      if (type !== 'start' && type !== 'stop') continue;
      const range = type === 'start' ? doc.notes.slice(index + 1) : doc.notes.slice(0, index).reverse();
      const partner = range.find(
        (m) =>
          m.partIndex === n.partIndex &&
          slursOf(m.element).some(
            (x) => x.getAttribute('type') === wanted && (x.getAttribute('number') ?? '1') === number,
          ),
      );
      if (partner && !removed.has(partner)) out.push({ info: partner, type: wanted, number });
    }
  });
  return out;
};

/** Trường độ (<duration>) của một nốt / dấu lặng, 0 nếu không có. */
const durationOf = (note: Element): number => {
  const value = Number(Array.from(note.children).find((c) => c.tagName === 'duration')?.textContent);
  return Number.isFinite(value) && value > 0 ? value : 0;
};

/** Dấu lặng cả ô (<rest measure="yes"/>): chỗ giữ của ô trống, xóa đi thì ô không còn gì để vẽ. */
const isMeasureRest = (note: Element): boolean =>
  Array.from(note.children).some((c) => c.tagName === 'rest' && c.getAttribute('measure') === 'yes');

const inTuplet = (note: Element): boolean => Array.from(note.children).some((c) => c.tagName === 'time-modification');

/**
 * Gỡ hẳn một dấu lặng khỏi ô: các nốt sau nó trong cùng bè dồn lên. Thẻ <backup> kế tiếp (lùi về đầu ô để viết bè sau)
 * phải lùi ít đi đúng bằng trường độ đã bỏ, không thì các bè sau bị kéo lệch theo.
 */
const removeRestElement = (rest: Element): void => {
  const duration = durationOf(rest);
  let next = rest.nextElementSibling;
  while (next && next.tagName !== 'backup') next = next.nextElementSibling;
  rest.remove();
  if (!next || duration === 0) return;
  const durationEl = Array.from(next.children).find((c) => c.tagName === 'duration');
  const left = Number(durationEl?.textContent) - duration;
  if (!durationEl || !Number.isFinite(left)) return;
  if (left > 0) durationEl.textContent = String(left);
  else if (left === 0) next.remove();
  else {
    // Bè sau vốn bắt đầu sau chỗ dấu lặng: giữ nguyên vị trí của nó bằng <forward>
    const forward = next.ownerDocument.createElement('forward');
    const forwardDuration = next.ownerDocument.createElement('duration');
    forwardDuration.textContent = String(-left);
    forward.appendChild(forwardDuration);
    next.replaceWith(forward);
  }
};

/**
 * Đổi nốt đã chọn thành dấu lặng ('rest', cả hợp âm) hoặc xóa nốt ('delete', chỉ các nốt chọn; hợp âm còn nốt khác thì
 * giữ lại, xóa hết thì thành dấu lặng). Trường độ không đổi nên ô nhịp vẫn đủ phách. Nốt nối kéo theo cả chuỗi.
 *
 * Với 'delete', dấu lặng được chọn bị gỡ hẳn: nốt sau dồn lên và ô có thể thiếu phách (Kiểm tra ô nhịp sẽ báo). Nhờ vậy
 * xóa một nốt thừa do nhận dạng sai chỉ cần bấm Delete hai lần (nốt thành dấu lặng, rồi gỡ dấu lặng). Dấu lặng cả ô và
 * dấu lặng trong chùm (liên ba...) giữ lại vì gỡ ra sẽ làm hỏng ô / chùm; khuông nào của ô chỉ còn các dấu lặng đang chọn
 * cũng giữ lại để ô không trống.
 */
export function removeNotes(doc: ScoreDocument, ids: readonly string[], mode: 'rest' | 'delete'): EditResult {
  const infos = ids.map((id) => doc.getInfo(id)).filter((n): n is NoteInfo => n !== undefined);
  const selected = infos.filter((n) => !n.isRest);
  const removable =
    mode === 'delete'
      ? infos.filter((n) => n.isRest && !n.isGrace && !isMeasureRest(n.element) && !inTuplet(n.element))
      : [];
  // Không gỡ hết mọi thứ trên một khuông của ô: ô trống không vẽ được (muốn bỏ cả ô thì xóa ô nhịp)
  const staffKey = (n: NoteInfo) => `${n.partIndex}|${n.measureIndex}|${n.staff}`;
  const removableIds = new Set(removable.map((n) => n.id));
  const emptied = new Set(
    removable
      .map(staffKey)
      .filter((key) => doc.notes.filter((n) => staffKey(n) === key).every((n) => removableIds.has(n.id))),
  );
  const rests = removable.filter((n) => !emptied.has(staffKey(n)));
  if (selected.length === 0 && rests.length === 0) {
    const onlyRests = infos.length > 0 && infos.every((n) => n.isRest);
    return { ok: false, reason: mode === 'delete' && onlyRests ? 'restKept' : 'empty' };
  }

  const indexOf = new Map<string, number>();
  doc.notes.forEach((n, i) => indexOf.set(n.id, i));
  const chosen = new Map<string, NoteInfo>();
  for (const info of selected) {
    chosen.set(info.id, info);
    for (const tied of tieChain(doc, info, indexOf)) chosen.set(tied.id, tied);
  }

  // Gom theo hợp âm (cùng thời điểm, bè, khuông)
  const groups = new Map<string, NoteInfo[]>();
  for (const info of doc.notes) {
    if (info.isRest) continue;
    const key = chordKey(info);
    const list = groups.get(key) ?? [];
    list.push(info);
    groups.set(key, list);
  }

  const touched: Touched = new Map();
  const plan: { members: NoteInfo[]; remove: NoteInfo[] }[] = [];
  for (const members of groups.values()) {
    const picked = members.filter((m) => chosen.has(m.id));
    if (picked.length === 0) continue;
    plan.push({ members, remove: mode === 'rest' ? members : picked });
    touch(touched, members[0]);
  }

  rests.forEach((r) => touch(touched, r));
  // Nốt đổi thành dấu lặng giữ nguyên thẻ <note> nên chọn lại được theo thẻ sau khi id được tính lại
  const keptElements = new Set(plan.map((p) => p.members[0].element));
  const removedSet = new Set(plan.flatMap((p) => p.remove));
  const partners = slurPartners(doc, removedSet);
  partners.forEach((p) => touch(touched, p.info));
  const command = commitEdit(doc, symbolLabel(mode), touched, [...chosen.keys()], () => {
    rests.forEach((r) => removeRestElement(r.element));
    for (const p of partners) {
      slursOf(p.info.element)
        .filter((x) => x.getAttribute('type') === p.type && (x.getAttribute('number') ?? '1') === p.number)
        .forEach((x) => {
          const parent = x.parentElement;
          x.remove();
          if (parent && parent.children.length === 0) parent.remove();
        });
    }
    for (const { members, remove } of plan) {
      const removeSet = new Set(remove);
      const keepers = members.filter((m) => !removeSet.has(m));
      const head = members[0];
      if (keepers.length === 0) {
        if (head.isGrace) members.forEach((m) => m.element.remove());
        else {
          convertToRest(head.element);
          members.slice(1).forEach((m) => m.element.remove());
        }
        continue;
      }
      remove.forEach((m) => m.element.remove());
      // Nếu nốt đầu hợp âm bị xóa thì nốt còn lại đầu tiên trở thành nốt đầu (bỏ <chord/>)
      if (removeSet.has(head)) {
        Array.from(keepers[0].element.children)
          .filter((c) => c.tagName === 'chord')
          .forEach((c) => c.remove());
      }
    }
  });
  // Id theo vị trí trong ô: gỡ dấu lặng làm id các nốt sau đổi, nên chọn lại theo thẻ thay vì giữ id cũ
  if (rests.length > 0) command.selectAfter = doc.notes.filter((n) => keptElements.has(n.element)).map((n) => n.id);
  return { ok: true, command };
}
