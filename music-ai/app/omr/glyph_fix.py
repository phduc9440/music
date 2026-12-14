"""Sửa trường độ một ô theo ký hiệu của PDF vector (bước cuối của khâu chấm ô, sau đọc lại và AI xác minh).

PDF xuất từ phần mềm chép nhạc cho biết chính xác từng đầu nốt (cao độ, thứ tự theo chiều ngang) và chấm dôi gắn vào đầu
nốt nào (:class:`app.omr.glyphs.GlyphPage`), nhưng không cho biết dầm/cờ (là nét vẽ), nên không tự dựng lại trường độ được.
Lỗi hay gặp của model lại nằm đúng ở chỗ PDF biết: đọc thêm chấm dôi rồi bỏ một nốt cho đủ phách (``4.ee 8g 8g`` thay vì
``4ee 8g 8g 8g``), bỏ sót chấm dôi, đọc thừa/thiếu một nốt.

Cách sửa (chỉ ô một bè: một spine, không hợp âm, không tách bè, không nốt hoa mỹ, không 8va):

1. Ghép các nốt kern với đầu nốt PDF theo cao độ (dãy con chung dài nhất, giữ thứ tự).
2. Nốt ghép được: đặt số chấm dôi theo PDF. Nốt kern không có đầu nốt PDF: bỏ. Đầu nốt PDF không có trong kern: thêm nốt
   (cao độ theo khóa và hóa biểu), các nốt thêm cùng một trường độ sao cho ô đủ phách.
3. Chỉ nhận khi ô mới đủ đúng tổng trường độ, khớp PDF hoàn toàn (số đầu nốt, số chấm dôi, cao độ từng nốt) và số chỗ
   phải sửa nhỏ (:data:`MAX_EDITS`). Không thì giữ nguyên ô (vẫn gắn cờ lệch PDF như trước).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from fractions import Fraction
from typing import Optional

from app.omr import merge, review

MAX_EDITS = 3
"""Tối đa bấy nhiêu chỗ sửa (bỏ/thêm nốt, đổi chấm dôi) trong một ô; nhiều hơn thì cách đọc của model sai quá nhiều, để
người dùng sửa."""

_RE_NOTE = re.compile(r"^(?P<pre>[^\d]*)(?P<num>\d+)(?P<dots>\.*)(?P<post>.*)$")
_RE_PITCH = re.compile(r"([a-gA-G])\1*")
_BEAMS = re.compile(r"[LJKk]")
_POWERS = {Fraction(1, 2**n) for n in range(0, 7)}  # nốt tròn .. móc năm


@dataclass
class _Cell:
    token: str
    duration: Fraction
    step: Optional[int]  # None: dấu lặng


@dataclass
class Repair:
    lines: list[str]
    dots_changed: int
    added: int
    removed: int

    def describe(self) -> str:
        parts = []
        if self.dots_changed:
            parts.append(f"đổi chấm dôi {self.dots_changed} nốt")
        if self.added:
            parts.append(f"thêm {self.added} nốt")
        if self.removed:
            parts.append(f"bỏ {self.removed} nốt")
        return ", ".join(parts)


def repair_measure(
    lines: list[str],
    spines: int,
    clef: Optional[str],
    keysig: dict[str, int],
    target: Optional[Fraction],
    evidence: dict,
    ottava: set[int],
) -> Optional[Repair]:
    """Cách sửa ô ``lines`` (dòng kern của ô, gồm cả vạch nhịp) cho khớp ``evidence`` của PDF, hoặc None nếu không sửa
    được an toàn. ``target``: tổng trường độ ô phải có (theo nốt tròn)."""
    if spines != 1 or target is None or 0 in ottava:
        return None
    staves, dotted = evidence.get("staves") or [], evidence.get("dotted")
    if len(staves) != 1 or not dotted or len(dotted[0]) != len(staves[0]) or evidence.get("heads") != len(staves[0]):
        return None
    bottom = review.clef_bottom(clef)
    cells: list[_Cell] = []
    for line in lines:
        if line.startswith("*") or line.startswith("!") or merge.is_barline(line):
            if line.startswith("*") and cells:
                return None  # đổi khóa, tách/gộp bè... giữa ô: không sửa
            if line.startswith("*clef"):
                bottom = review.clef_bottom(line)
                if bottom is None:
                    return None
            continue
        if not merge.is_data_line(line):
            continue
        token = line
        if token == ".":
            continue
        if "\t" in token or " " in token or "q" in token.lower() or "[" in token or "]" in token or "_" in token:
            return None  # hợp âm, nốt hoa mỹ, dấu nối: để nguyên
        duration = merge.token_duration(token)
        if duration is None or _RE_NOTE.match(token) is None:
            return None
        if "r" in token:
            cells.append(_Cell(token, duration, None))
            continue
        pitch = _RE_PITCH.search(token)
        if pitch is None or bottom is None:
            return None
        run = pitch.group(0)
        octave = 3 + len(run) if run[0].islower() else 4 - len(run)
        cells.append(_Cell(token, duration, 7 * octave + "cdefgab".index(run[0].lower()) - bottom))
    if not _changes_needed(cells, staves[0], dotted[0]):
        return None
    notes = [i for i, c in enumerate(cells) if c.step is not None]
    kern_dots = [len(_RE_NOTE.match(cells[i].token).group("dots")) for i in notes]  # type: ignore[union-attr]
    plans = _align([cells[i].step for i in notes], staves[0], kern_dots, dotted[0])
    if plans is None:
        return None
    for plan in plans:
        repair = _build(plan, cells, notes, lines, staves[0], dotted[0], bottom, keysig, target, evidence, ottava, clef)
        if repair is not None:
            return repair
    return None


def _build(
    plan: list[tuple[Optional[int], Optional[int]]],
    cells: list[_Cell],
    notes: list[int],
    lines: list[str],
    steps: list[int],
    dotted: list[int],
    bottom: Optional[int],
    keysig: dict[str, int],
    target: Fraction,
    evidence: dict,
    ottava: set[int],
    clef: Optional[str],
) -> Optional[Repair]:
    """Ô mới theo một cách ghép, hoặc None nếu cách ghép này không cho ô đủ phách khớp PDF."""
    if bottom is None:
        return None
    matched = {notes[k]: j for k, j in plan if k is not None and j is not None}
    removed = {notes[k] for k, j in plan if k is not None and j is None}
    inserts: dict[int, list[int]] = {}  # chèn trước ô thứ i của ``cells`` (len = cuối ô): các chỉ số đầu nốt PDF
    cursor = 0
    for k, j in plan:
        if k is not None:
            cursor = notes[k] + 1
        elif j is not None:
            inserts.setdefault(cursor, []).append(j)
    added = sum(len(v) for v in inserts.values())
    dots_changed = 0
    out: list[Optional[str]] = []
    fixed_total = Fraction(0)
    for index, cell in enumerate(cells):
        out.extend([None] * len(inserts.get(index, [])))
        if index in removed:
            continue
        if index in matched:
            token, changed = _with_dots(cell.token, dotted[matched[index]])
            dots_changed += changed
        else:
            token = cell.token
        out.append(token)
        fixed_total += merge.token_duration(token) or Fraction(0)
    out.extend([None] * len(inserts.get(len(cells), [])))
    edits = dots_changed + added + len(removed)
    if edits == 0 or edits > MAX_EDITS:
        return None
    order = [j for index in sorted(inserts) for j in inserts[index]]
    if added:
        factors = [2 - Fraction(1, 2 ** dotted[j]) for j in order]
        base = (target - fixed_total) / sum(factors)
        if base not in _POWERS:
            return None
        made = iter(_new_note(base, dotted[j], steps[j] + bottom, keysig) for j in order)
        new_tokens = [token if token is not None else next(made) for token in out]
    else:
        new_tokens = [t for t in out if t is not None]
    new_tokens = [_BEAMS.sub("", t) for t in new_tokens]  # dầm cũ không còn đúng sau khi đổi trường độ
    if sum(merge.token_duration(t) or Fraction(0) for t in new_tokens) != target:
        return None
    barline = [line for line in lines if merge.is_barline(line)]
    head = [line for line in lines if line.startswith("*") or line.startswith("!")]
    new_lines = head + new_tokens + barline[-1:]
    findings, confirmed = review.glyph_findings(evidence, new_lines, 1, [clef], ottava)
    if findings or not confirmed:
        return None
    return Repair(new_lines, dots_changed, added, len(removed))


def _changes_needed(cells: list[_Cell], steps: list[int], dotted: list[int]) -> bool:
    """Ô đủ phách nhưng khác PDF (số nốt, cao độ hoặc chấm dôi) vẫn cần sửa."""
    kern_steps = [c.step for c in cells if c.step is not None]
    kern_dots = [len(_RE_NOTE.match(c.token).group("dots")) for c in cells if c.step is not None]  # type: ignore[union-attr]
    return kern_steps != steps or kern_dots != dotted


def _align(
    kern: list[int], pdf: list[int], kern_dots: list[int], pdf_dots: list[int]
) -> Optional[list[list[tuple[Optional[int], Optional[int]]]]]:
    """Các cách ghép nốt kern với đầu nốt PDF theo cao độ (dãy con chung dài nhất, giữ thứ tự), mỗi cách là các cặp
    ``(chỉ số nốt kern, chỉ số đầu nốt PDF)``, None là bỏ/thêm. Xếp theo ít chỗ sửa nhất, rồi chỗ bỏ/thêm sát nốt đổi chấm
    dôi nhất (nốt cùng cao độ liền nhau cho nhiều cách ghép): model thêm chấm dôi thì bỏ nốt kế bên cho đủ phách, mất chấm
    thì thêm nốt kế bên. None nếu quá nhiều cách ghép để xét."""
    n, m = len(kern), len(pdf)
    best = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        for j in range(m - 1, -1, -1):
            best[i][j] = best[i + 1][j + 1] + 1 if kern[i] == pdf[j] else max(best[i + 1][j], best[i][j + 1])
    plans: list[list[tuple[Optional[int], Optional[int]]]] = []

    def walk(i: int, j: int, path: list[tuple[Optional[int], Optional[int]]]) -> bool:
        if len(plans) > _MAX_PLANS:
            return False
        if i == n or j == m:
            plans.append(path + [(k, None) for k in range(i, n)] + [(None, k) for k in range(j, m)])
            return True
        ok = True
        if kern[i] == pdf[j] and best[i][j] == best[i + 1][j + 1] + 1:
            ok &= walk(i + 1, j + 1, path + [(i, j)])
        if best[i + 1][j] == best[i][j]:
            ok &= walk(i + 1, j, path + [(i, None)])
        if best[i][j + 1] == best[i][j]:
            ok &= walk(i, j + 1, path + [(None, j)])
        return ok

    if not walk(0, 0, []):
        return None

    def rank(plan: list[tuple[Optional[int], Optional[int]]]) -> tuple[int, int]:
        changed = [p for p, (k, j) in enumerate(plan) if k is not None and j is not None and kern_dots[k] != pdf_dots[j]]
        gaps = [p for p, (k, j) in enumerate(plan) if k is None or j is None]
        spread = sum(min(abs(g - c) for c in changed) for g in gaps) if changed else 0
        return (len(changed) + len(gaps), spread)

    return sorted(plans, key=rank)


_MAX_PLANS = 200
"""Giới hạn số cách ghép dài như nhau được xét (ô có rất nhiều nốt cùng cao độ thì thôi không sửa)."""


def _with_dots(token: str, dots: int) -> tuple[str, int]:
    match = _RE_NOTE.match(token)
    assert match is not None
    if len(match.group("dots")) == dots:
        return token, 0
    return f"{match.group('pre')}{match.group('num')}{'.' * dots}{match.group('post')}", 1


def _new_note(base: Fraction, dots: int, degree: int, keysig: dict[str, int]) -> str:
    """Token kern của nốt thêm: trường độ ``base`` (nốt tròn = 1) + ``dots`` chấm, bậc diatonic tuyệt đối ``degree``
    (C0 = 0), dấu hóa theo hóa biểu."""
    octave, index = divmod(degree, 7)
    letter = "cdefgab"[index]
    name = letter * (octave - 3) if octave >= 4 else letter.upper() * (4 - octave)
    alter = keysig.get(letter, 0)
    accidental = "#" if alter > 0 else "-" if alter < 0 else ""
    return f"{base.denominator}{'.' * dots}{name}{accidental}"
