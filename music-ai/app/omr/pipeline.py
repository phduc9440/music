"""Pipeline OMR của music-ai (đặc tả mục 2.2, 2.3, 6.3).

Mỗi bước báo tiến độ về Java qua callback:

    SPLIT_PDF   (5-10%)   tách PDF thành ảnh từng trang / đọc các ảnh đầu vào
    PREPROCESS  (10-30%)  tiền xử lý từng trang -> lưu ``pages/page-NNN.png`` -> callback ``files`` -> báo tiến độ
    INFERENCE   (30-85%)  Transcoda nhận diện từng trang -> lưu ``kern/page-NNN.krn`` (tiến độ 30 + 55 * xong / tổng)
                (85%)     trang có số spine khác số khuông, hoặc số ô nhịp lệch số vạch nhịp trên ảnh (bố cục
                          ``layout/page-NNN.json``) được nhận diện lại theo từng hệ trong thời gian còn dư của job
                          (``app/omr/routing.py``)
    MERGE       (85-90%)  làm sạch, ghép kern, kiểm tra -> lưu ``kern/merged.krn`` -> callback ``files`` (KERN)
    EXPORT      (90-98%)  kern -> ``musicxml/v{n}.musicxml`` -> ``midi/v{n}.mid`` -> callback ``files`` (MUSICXML, MIDI)

Sau EXPORT job kết thúc bằng callback ``complete`` (mặc định ``omr.stop-after=EXPORT``). ``stopAfter=PREPROCESS`` và
``stopAfter=MERGE`` vẫn được hỗ trợ để chạy riêng từng phần (PREPROCESS không cần model).

Quy tắc dừng job:
  * Java hủy (``DELETE /omr/jobs/{id}``) -> dừng ở lần kiểm tra kế tiếp (giữa các trang, giữa các bước nhỏ và giữa các
    token khi suy luận), không gọi callback (Java đã ghi CANCELLED).
  * Quá 10 phút cho cả job, quá 90 giây cho tiền xử lý hoặc suy luận một trang -> FAILED ``TASK_TIMEOUT``.
"""

from __future__ import annotations

import logging
import os
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

import cv2
import numpy as np

from app import storage
from app.callback import JavaCallback, TaskGone
from app.config import Settings, get_settings
from app.convert.errors import ConversionError
from app.convert.kern import kern_file_to_musicxml_file
from app.convert.midi import musicxml_file_to_midi_file
from app.convert.musicxml import DEFAULT_TEMPO_BPM
from app.omr import (
    arbiter,
    extra_engines,
    kern_check,
    llm_check,
    measure_map,
    merge,
    messages,
    ottava,
    pitch_check,
    review,
    rhythm_fix,
    routing,
    stability,
    glyph_fix,
    glyphs,
    shape_page,
    textstrip,
    vector_pdf,
    vector_score,
)
from app.omr.layout import PageLayout, analyze_layout
from app.omr.pdf import iter_pdf_pages_with_text
from app.omr.preprocess import PreprocessOptions, UnreadablePage, load_image_gray, process_page
from app.omr.transcoda import Recognizer, RecognizerNotReady, get_recognizer
from app.schemas import JobRequest

log = logging.getLogger(__name__)

STEP_SPLIT_PDF = "SPLIT_PDF"
STEP_PREPROCESS = "PREPROCESS"
STEP_INFERENCE = "INFERENCE"
STEP_MERGE = "MERGE"
STEP_EXPORT = "EXPORT"
# Giá trị stopAfter chấp nhận; INFERENCE không đứng riêng nên được hiểu là chạy tới MERGE
STOP_AFTER_VALUES = (STEP_PREPROCESS, STEP_INFERENCE, STEP_MERGE, STEP_EXPORT)

PAGE_COUNT_RECOGNITION_MESSAGE = "không nhận diện được nốt nào ở cả {n} trang"


class JobCancelled(Exception):
    """Java đã yêu cầu hủy job."""


class JobTimeout(Exception):
    """Quá thời gian cho cả job hoặc cho một trang."""

    def __init__(self, scope: str, page_number: Optional[int] = None) -> None:
        super().__init__(scope)
        self.scope = scope
        self.page_number = page_number


class Budget:
    """Theo dõi hủy và hạn thời gian. Gọi :meth:`check` giữa các bước nhỏ để job dừng được kịp thời.

    Python không ngắt được một lệnh OpenCV đang chạy, nên "dừng" nghĩa là dừng ở lần ``check`` kế tiếp. Mỗi bước nhỏ
    của một trang chỉ kéo dài vài trăm mili giây nên độ trễ chấp nhận được.
    """

    def __init__(
        self,
        cancel: threading.Event,
        task_timeout_s: float,
        page_timeout_s: float,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._cancel = cancel
        self._clock = clock
        self._page_timeout = page_timeout_s
        self._started = clock()
        self.task_budget_s = task_timeout_s
        self._task_deadline = self._started + task_timeout_s
        self._page_deadline: Optional[float] = None
        self.current_page: Optional[int] = None

    def start_page(self, page_number: int, timeout_s: Optional[float] = None) -> None:
        """Bắt đầu tính hạn cho một trang; ``timeout_s`` thay cho hạn mặc định (suy luận có hạn riêng)."""
        self.current_page = page_number
        self._page_deadline = self._clock() + (timeout_s if timeout_s is not None else self._page_timeout)

    def set_task_budget(self, task_timeout_s: float) -> None:
        """Đặt lại ngân sách cả job (tính từ lúc bắt đầu job), dùng khi đã biết số trang."""
        self.task_budget_s = task_timeout_s
        self._task_deadline = self._started + task_timeout_s

    def end_page(self) -> None:
        self._page_deadline = None
        self.current_page = None

    def remaining_s(self) -> float:
        """Số giây còn lại trước hạn của cả job."""
        return self._task_deadline - self._clock()

    def check(self) -> None:
        if self._cancel.is_set():
            raise JobCancelled()
        now = self._clock()
        if now > self._task_deadline:
            raise JobTimeout("task")
        if self._page_deadline is not None and now > self._page_deadline:
            raise JobTimeout("page", self.current_page)


class ProgressHeartbeat:
    """Bọc callback: ghi nhớ tiến độ mới nhất và gửi lại nếu quá ``interval_s`` giây chưa có tiến độ mới.

    Một trang khó có thể nhận diện vài phút; watchdog của Java đánh TASK_TIMEOUT khi task đứng yên 10 phút, nên job vẫn
    chạy phải báo "còn sống" đều đặn. Các lời gọi khác (file, complete, fail) chuyển thẳng cho callback gốc.
    """

    def __init__(self, callback: JavaCallback, interval_s: float, clock: Callable[[], float] = time.monotonic) -> None:
        self._callback = callback
        self._interval = interval_s
        self._clock = clock
        self._lock = threading.Lock()
        self._last: Optional[tuple[int, str]] = None
        self._last_at = clock()
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def __getattr__(self, name: str):
        return getattr(self._callback, name)

    def progress(self, progress: int, step: str) -> bool:
        with self._lock:
            self._last = (progress, step)
            self._last_at = self._clock()
        return self._callback.progress(progress, step)

    def start(self) -> None:
        if self._interval <= 0:
            return
        self._thread = threading.Thread(target=self._run, name="omr-heartbeat", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=2)

    def beat(self) -> bool:
        """Gửi lại tiến độ cũ nếu đã quá hạn; trả True nếu đã gửi."""
        with self._lock:
            last, due = self._last, self._clock() - self._last_at >= self._interval
            if last is None or not due:
                return False
            self._last_at = self._clock()
        try:
            self._callback.progress(*last)
        except Exception:  # noqa: BLE001 - nhịp tim lỗi không được làm hỏng job
            log.debug("Không gửi được nhịp tim tiến độ", exc_info=True)
        return True

    def _run(self) -> None:
        while not self._stop.wait(min(30.0, self._interval)):
            self.beat()


@dataclass
class JobContext:
    job: JobRequest
    callback: JavaCallback
    budget: Budget
    settings: Settings
    warnings: list[str]
    recognizer: Optional[Recognizer] = None
    page_kern_paths: list[str] = field(default_factory=list)
    inference_ms: list[int] = field(default_factory=list)
    page_measures: list[dict] = field(default_factory=list)
    """Ô nhịp đầu/cuối của từng trang theo bản kern ghép (bước MERGE tính, bước EXPORT hiệu chỉnh và báo về Java)."""
    kern_measure_count: int = 0
    layouts: dict[int, PageLayout] = field(default_factory=dict)
    """Bố cục từng trang (theo số trang đầu ra), tính ở bước PREPROCESS."""
    routing: list[dict] = field(default_factory=list)
    """Trang nào được nhận diện lại theo hệ và chọn ứng viên nào (``result_data.routing.pages``)."""
    staff_roles: Optional[list[str]] = None
    """Vai trò khuông từ trên xuống của cả bản (từ bố cục), đã ghi vào kern ghép bằng ``*Ivox``/``*Ipiano``."""
    system_counts: dict[int, list[Optional[int]]] = field(default_factory=dict)
    """Số ô từng hệ của các trang được nhận diện lại theo hệ (để lập bản đồ ô nhịp)."""
    fixes: list[str] = field(default_factory=list)
    """Những chỗ máy đã tự sửa (sửa trường độ, quãng tám, đọc lại hệ, AI), tách khỏi cảnh báo (OMR-14)."""
    fixed_measures: set[int] = field(default_factory=set)
    """Số ô bước sửa trường độ đã đụng tới; được gắn cờ AUTO_FIXED trong measureMap để người dùng kiểm lại."""
    text_above_pages: list[int] = field(default_factory=list)
    """Trang có chữ phía trên khuông (tên hợp âm, nhịp độ...) mà OMR không đọc (OMR-13)."""
    page_text: dict = field(default_factory=dict)
    """Tên bài, tác giả, nhịp độ đọc từ lớp chữ của PDF xuất từ phần mềm (:mod:`app.omr.vector_pdf`); rỗng nếu không có."""
    vector_pdf: Optional[dict] = None
    """PDF vector: ``{"pages": số trang nhạc vector, "erasedText": số mảng chữ đã xóa theo lớp chữ}``; None nếu không phải."""
    chord_pages: set[int] = field(default_factory=set)
    """Trang gốc của PDF vector có in tên hợp âm (chữ đã bị xóa khỏi ảnh nên không dò trên ảnh được nữa)."""
    vector_pages: dict[int, tuple["vector_pdf.PageText", tuple[int, ...]]] = field(default_factory=dict)
    """Trang gốc của PDF vector -> (lớp chữ, kích thước ảnh vẽ từ trang) để đặt ký hiệu nhạc lên ảnh trang."""
    scanned_pages: set[int] = field(default_factory=set)
    timed_out_pages: set[int] = field(default_factory=set)
    """Trang đọc cả trang quá ``inference_page_timeout_s`` ở lượt chính: được nhận diện lại theo từng hệ thay vì làm
    hỏng cả job (trang dày đặc như hợp xướng 4 khuông trên máy chỉ có CPU)."""
    """Trang gốc của PDF là ảnh scan (một ảnh phủ kín trang, không có font nhạc)."""
    score_frames: dict[int, "vector_score.PageFrame"] = field(default_factory=dict)
    """Trang gốc của PDF vector -> trang để đọc thẳng cả bản (:mod:`app.omr.vector_score`)."""
    glyph_pages: dict[int, glyphs.GlyphPage] = field(default_factory=dict)
    """Ký hiệu nhạc của PDF vector đã gán vào bố cục, theo số trang đầu ra (:mod:`app.omr.glyphs`)."""
    glyph_counts: dict[str, int] = field(default_factory=dict)
    """Tổng số ký hiệu đọc được từ PDF theo loại (đầu nốt, chấm dôi...), ghi vào ``vectorPdf.glyphs``."""

    @property
    def task_id(self) -> str:
        return str(self.job.taskId)


# ====================================================================== điểm vào


def run_omr_job(
    job: JobRequest,
    cancel: threading.Event,
    callback: JavaCallback,
    settings: Optional[Settings] = None,
    recognizer: Optional[Recognizer] = None,
) -> None:
    """Chạy một job OMR từ đầu tới cuối. Không ném lỗi ra ngoài: mọi kết cục đều được báo về Java (trừ khi bị hủy).

    ``recognizer`` mặc định là Transcoda dùng chung của dịch vụ; test truyền bản giả.
    """
    settings = settings or get_settings()
    # Chưa biết số trang: tạm tính như bài một trang, đặt lại sau bước tách trang
    budget = Budget(cancel, settings.task_budget_s(1), settings.page_timeout_s)
    heartbeat = ProgressHeartbeat(callback, settings.progress_heartbeat_s)
    ctx = JobContext(job=job, callback=heartbeat, budget=budget, settings=settings, warnings=[], recognizer=recognizer)
    heartbeat.start()
    try:
        _run(ctx)
    except JobCancelled:
        log.info("Job %s đã bị hủy, dừng xử lý", ctx.task_id)
    except TaskGone:
        log.warning("Task %s không còn ở phía Java, bỏ job", ctx.task_id)
    except JobTimeout as exc:
        if exc.scope == "page":
            _safe_fail(ctx, "TASK_TIMEOUT", f"trang {exc.page_number} quá {settings.page_timeout_s} giây")
        else:
            _safe_fail(ctx, "TASK_TIMEOUT", f"quá {round(budget.task_budget_s)} giây")
    except RecognizerNotReady as exc:
        log.error("Job %s: model chưa dùng được: %s", ctx.task_id, exc)
        _safe_fail(ctx, "MODEL_NOT_LOADED", str(exc)[:300])
    except merge.MergeSpineMismatch as exc:
        _safe_fail(ctx, "MERGE_SPINE_MISMATCH", f"trang {exc.page_number}")
    except UnreadablePage as exc:
        where = f"trang {exc.page_number}" if exc.page_number else "trang 1"
        log.warning("Job %s: %s không đọc được: %s", ctx.task_id, where, exc)
        _safe_fail(ctx, "PAGE_UNREADABLE", where)
    except Exception as exc:  # noqa: BLE001 - lỗi không lường trước vẫn phải báo về Java
        log.exception("Job %s gặp lỗi không mong đợi", ctx.task_id)
        _safe_fail(ctx, "INTERNAL_ERROR", type(exc).__name__)
    finally:
        heartbeat.stop()


def _safe_fail(ctx: JobContext, code: str, message: Optional[str]) -> None:
    try:
        ctx.callback.fail(code, message)
    except TaskGone:
        pass


# ====================================================================== các bước


def _run(ctx: JobContext) -> None:
    options = ctx.job.options
    requested = options.stopAfter.strip().upper()
    if requested not in STOP_AFTER_VALUES:
        ctx.warnings.append(f"Bước dừng {requested!r} không hợp lệ, chạy tới bước {STEP_EXPORT}")
        stop_after = STEP_EXPORT
    elif requested in (STEP_PREPROCESS, STEP_EXPORT):
        stop_after = requested
    else:  # INFERENCE không đứng riêng (ghép kern ngay sau khi nhận diện) nên chạy tới MERGE
        stop_after = STEP_MERGE

    ctx.budget.check()
    ctx.callback.progress(5, STEP_SPLIT_PDF)
    pages = _split_pages(ctx)
    # Bài nhiều trang được nhiều thời gian hơn (OMR-T03); bài treo vẫn bị dừng ở trần TASK_TIMEOUT_S
    ctx.budget.set_task_budget(ctx.settings.task_budget_s(len(pages)))

    ctx.callback.progress(10, STEP_PREPROCESS)
    kept_pages = _preprocess_pages(ctx, pages)
    # Trang dày (hợp xướng 4 khuông + piano) tốn lượt model gấp đôi trang piano: ngân sách tính theo số khuông
    ctx.budget.set_task_budget(ctx.settings.task_budget_s(_page_units(ctx, len(pages))))

    ctx.budget.check()
    if options.preprocess and not kept_pages:
        # Có tiền xử lý mà không còn trang nào có khuông nhạc thì không còn gì để nhận diện
        ctx.callback.fail("NO_STAFF_DETECTED", None)
        return

    extra: dict = {}
    score_metadata: dict = {}
    if stop_after != STEP_PREPROCESS:
        merged = _read_vector_score(ctx)
        if merged is None:
            recognized = _recognize_pages(ctx, kept_pages)
            if recognized is None:  # RECOGNITION_EMPTY đã được báo
                return
            merged = _merge_pages(ctx, recognized)
        if merged is None:  # KERN_PARSE_ERROR đã được báo
            return
        extra, score_metadata = merged
        if stop_after == STEP_EXPORT:
            exported = _export(ctx, extra, score_metadata)
            if exported is None:  # EXPORT_ERROR đã được báo
                return
            extra, score_metadata = exported
    _finish(
        ctx,
        total_pages=len(pages),
        kept_pages=len(kept_pages),
        stop_after=stop_after,
        extra=extra,
        score_metadata=score_metadata,
    )


def _split_pages(ctx: JobContext) -> list[Optional[tuple[int, np.ndarray]]]:
    """Bước SPLIT_PDF (5-10%): trả danh sách ``(số_trang_gốc, ảnh_xám)``."""
    budget, callback = ctx.budget, ctx.callback
    inputs = ctx.job.inputs
    pages: list[Optional[tuple[int, np.ndarray]]] = []

    if inputs[0].kind == "PDF":
        path = storage.resolve_existing_file(inputs[0].path)
        total, iterator = iter_pdf_pages_with_text(path)
        texts: list[Optional[vector_pdf.PageText]] = []
        for index in range(total):
            budget.start_page(index + 1)
            budget.check()
            try:
                page_number, gray, text = next(iterator)
            except UnreadablePage as exc:
                exc.page_number = exc.page_number or index + 1
                raise
            pages.append((page_number, gray))
            texts.append(text)
            budget.end_page()
            callback.progress(5 + round(5 * (index + 1) / total), STEP_SPLIT_PDF)
        _clean_vector_pages(ctx, pages, texts)
        return pages

    # Nhiều ảnh: sắp theo số trang Java gửi (không có thì theo thứ tự nhận)
    ordered = sorted(enumerate(inputs), key=lambda item: (item[1].page or item[0] + 1, item[0]))
    total = len(ordered)
    for position, (original_index, item) in enumerate(ordered):
        page_number = item.page or original_index + 1
        budget.start_page(page_number)
        budget.check()
        try:
            gray = load_image_gray(storage.resolve_existing_file(item.path))
        except UnreadablePage as exc:
            exc.page_number = page_number
            raise
        pages.append((page_number, gray))
        budget.end_page()
        callback.progress(5 + round(5 * (position + 1) / total), STEP_SPLIT_PDF)
    return pages


def _reader_text(text: "vector_pdf.PageText") -> "vector_pdf.PageText":
    """Lớp chữ đưa cho bộ đọc cả bản: font nhạc nhận theo hình dạng thì chuẩn hóa về ký tự SMuFL và nét vẽ
    (:mod:`app.omr.shape_page`); lỗi hay không có thì giữ nguyên."""
    if not text.shape_geometry:
        return text
    try:
        return shape_page.normalise(text) or text
    except Exception:  # noqa: BLE001 - đường tắt: lỗi thì để model đọc
        log.exception("Không chuẩn hóa được trang PDF font hình dạng")
        return text


def _clean_vector_pages(
    ctx: JobContext, pages: list[Optional[tuple[int, np.ndarray]]], texts: list[Optional["vector_pdf.PageText"]]
) -> None:
    """PDF xuất từ phần mềm chép nhạc: xóa chữ thường (lời ca, hợp âm, tên bài) theo lớp chữ của PDF và lấy tên bài,
    tác giả, nhịp độ từ trang 1 (:mod:`app.omr.vector_pdf`). PDF scan (không có font nhạc) thì giữ nguyên. Lỗi ở đây chỉ
    làm mất phần xóa chữ chính xác (bước xóa chữ bằng ảnh vẫn chạy), không làm hỏng job."""
    for entry, text in zip(pages, texts):
        if entry is not None and text is not None and vector_pdf.is_scanned(text):
            ctx.scanned_pages.add(entry[0])
    known = [t for t in texts if t is not None]
    if not known or not vector_pdf.is_music_pdf(known):
        return
    erased = music_pages = 0
    for index, (entry, text) in enumerate(zip(pages, texts)):
        if entry is None or text is None or not text.is_music:
            continue
        try:
            cleaned, count = vector_pdf.clean_page(entry[1], text)
        except Exception:  # noqa: BLE001
            log.exception("Job %s: không xóa được chữ theo lớp chữ PDF trang %s", ctx.task_id, entry[0])
            continue
        pages[index] = (entry[0], cleaned)
        if text.glyphs:
            ctx.vector_pages[entry[0]] = (text, cleaned.shape)
            ctx.score_frames[entry[0]] = vector_score.PageFrame(_reader_text(text), cleaned.shape)
        erased += count
        music_pages += 1
        if vector_pdf.chord_names(text) >= 2:
            ctx.chord_pages.add(entry[0])
    first = texts[0]
    if first is not None:
        try:
            ctx.page_text = vector_pdf.page_text(first)
        except Exception:  # noqa: BLE001
            log.exception("Job %s: không đọc được tên bài từ lớp chữ PDF", ctx.task_id)
    ctx.vector_pdf = {"pages": music_pages, "erasedText": erased}


def _preprocess_pages(ctx: JobContext, pages: list[Optional[tuple[int, np.ndarray]]]) -> list[tuple[int, str]]:
    """Bước PREPROCESS (10-30%): xử lý từng trang, lưu PNG, callback ``files``.

    Trả danh sách ``(số_trang_đầu_ra, đường_dẫn_PNG_tương_đối)`` của các trang giữ lại.
    """
    budget, callback = ctx.budget, ctx.callback
    options = ctx.job.options
    popts = PreprocessOptions(
        preprocess=options.preprocess, binarize=options.binarize, source_type=options.sourceType
    )
    score_id = ctx.job.scoreId
    _clear_dir(score_id, "layout", (".json",))
    _clear_dir(score_id, "engine-input", (".png",))
    ctx.layouts = {}

    total = len(pages)
    kept = 0
    kept_pages: list[tuple[int, str]] = []
    for index in range(total):
        page_number, gray = pages[index]  # type: ignore[misc]
        pages[index] = None  # giải phóng bộ nhớ ngay khi xử lý xong trang
        source_gray = gray if ctx.settings.extra_engines else None
        budget.start_page(page_number)
        budget.check()
        page_options = popts
        if page_number in ctx.scanned_pages and options.sourceType == "PDF_NATIVE":
            # Người dùng (hoặc web tự đoán) chọn "PDF gốc" nhưng trang này là ảnh scan nhúng trong PDF: khử nhiễu như scan
            page_options = PreprocessOptions(preprocess=options.preprocess, binarize=options.binarize, source_type="SCAN")
            ctx.warnings.append(messages.scanned_page_message(page_number))
        try:
            result = process_page(gray, page_options, page_number, budget.check)
        except (JobCancelled, JobTimeout, TaskGone):
            raise
        except UnreadablePage as exc:
            exc.page_number = exc.page_number or page_number
            raise
        except Exception as exc:  # noqa: BLE001 - lỗi OpenCV/numpy trên một trang = trang không xử lý được
            log.exception("Lỗi khi tiền xử lý trang %s của job %s", page_number, ctx.task_id)
            raise UnreadablePage(str(exc), page_number) from exc

        ctx.warnings.extend(result.warnings)
        if not result.skipped and result.image is not None:
            kept += 1
            # Đánh số theo thứ tự đầu ra (liền mạch 1..N kể cả khi có trang bị bỏ); trang gốc nằm trong meta.sourcePage
            relative, size = _save_page_png(score_id, kept, result.image)
            kept_pages.append((kept, relative))
            if source_gray is not None:  # engine thêm đọc ảnh trang ở độ phân giải gốc (detector train ở ~300 dpi)
                _save_png(f"scores/{score_id}/engine-input/page-{kept:03d}.png", source_gray)
            _analyze_page_layout(ctx, kept, result.image)
            frame = ctx.score_frames.get(page_number)
            if frame is not None:
                frame.number, frame.transform = kept, result.transform
            if page_number in ctx.vector_pages:
                _read_glyphs(ctx, kept, page_number, result)
            if page_number in ctx.chord_pages and kept not in ctx.text_above_pages:
                ctx.text_above_pages.append(kept)  # PDF vector: tên hợp âm đã bị xóa theo lớp chữ trước bước này
            callback.file(
                file_type="PNG",
                storage_path=relative,
                page_number=kept,
                content_type="image/png",
                size_bytes=size,
                meta=result.meta,
            )
        budget.end_page()
        callback.progress(10 + round(20 * (index + 1) / total), STEP_PREPROCESS)
    # Ảnh trang lần trước được ghi đè dần; chỉ khi xử lý xong mọi trang mới xóa trang thừa
    # (lần chạy lỗi giữa chừng thì ảnh cũ vẫn còn nguyên để xem lại)
    _clear_extra_pages(score_id, kept)
    return kept_pages


def _recognize_pages(ctx: JobContext, kept_pages: list[tuple[int, str]]) -> Optional[list[merge.PageKern]]:
    """Bước INFERENCE (30-85%): Transcoda nhận diện từng trang, lưu ``kern/page-NNN.krn``, làm sạch.

    Trả danh sách trang kern dùng được (theo thứ tự trang). Trang rỗng hoặc không có ``**kern`` bị bỏ kèm cảnh báo; không
    còn trang nào thì báo FAILED ``RECOGNITION_EMPTY`` và trả None.
    """
    budget, callback, settings = ctx.budget, ctx.callback, ctx.settings
    recognizer = ctx.recognizer or get_recognizer()
    score_id = ctx.job.scoreId

    # Model có thể còn đang nạp (khởi động chưa lâu): chờ tối đa model_wait_s, vẫn hủy/hết hạn được trong lúc chờ
    callback.progress(30, STEP_INFERENCE)
    recognizer.wait_ready(budget.check, settings.model_wait_s)
    _clear_old_kern_pages(score_id)

    total = len(kept_pages)
    ctx.page_kern_paths = []
    ctx.inference_ms = []
    ctx.routing = []
    primary: dict[int, Optional[merge.PageKern]] = {}
    page_warnings: dict[int, list[str]] = {}
    meter: Optional[str] = None  # số chỉ nhịp đã thấy ở trang trước (trang sau thường không in lại)
    for done, (page_number, png_relative) in enumerate(kept_pages, start=1):
        budget.start_page(page_number, settings.inference_page_timeout_s)
        budget.check()
        expected = routing.expected_measures(ctx.layouts.get(page_number)) if settings.routing_bars else None
        limit = routing.page_measure_limit(expected)
        extra = {"max_measures": limit} if limit else {}
        try:
            result = recognizer.recognize(storage.resolve(png_relative), budget.check, **extra)
        except JobTimeout as exc:
            if exc.scope != "page":
                raise
            # Một trang chậm không được làm hỏng cả bài: để trống, bước định tuyến đọc lại trang này theo từng hệ
            budget.end_page()
            log.warning(
                "Job %s: trang %s đọc cả trang quá %s giây", ctx.task_id, page_number, settings.inference_page_timeout_s
            )
            ctx.timed_out_pages.add(page_number)
            ctx.inference_ms.append(settings.inference_page_timeout_s * 1000)
            ctx.page_kern_paths.append(_save_text(f"scores/{score_id}/kern/page-{page_number:03d}.krn", ""))
            primary[page_number] = None
            page_warnings[page_number] = [
                messages.page_timeout_message(page_number, settings.inference_page_timeout_s)
            ]
            callback.progress(30 + round(55 * done / total), STEP_INFERENCE)
            continue
        budget.end_page()
        ctx.inference_ms.append(result.millis)

        # Lưu kern thô đã chuẩn hóa xuống dòng để có thể mở ra đối chiếu khi cần gỡ lỗi
        relative = _save_text(f"scores/{score_id}/kern/page-{page_number:03d}.krn", merge.normalize_text(result.text))
        ctx.page_kern_paths.append(relative)

        text, shifted = ottava.fix_text(result.text, settings.ottava, _page_roles(ctx.layouts.get(page_number)))
        page, warnings = merge.clean_page(
            page_number, text, max_repeat=settings.max_repeat_lines, truncated=result.truncated, meter=meter
        )
        meter = routing.page_meter(page) or meter
        if shifted:
            warnings.append(_ottava_message(page_number, shifted))
        if result.stopped_early:
            warnings = [w for w in warnings if "giới hạn độ dài" not in w] + [
                f"Trang {page_number}: model đọc lặp, đã dừng khi vượt {limit} ô nhịp (ảnh có {expected} ô)"
            ]
        primary[page_number] = page
        page_warnings[page_number] = warnings
        callback.progress(30 + round(55 * done / total), STEP_INFERENCE)

    _route_pages(ctx, recognizer, kept_pages, primary, page_warnings)

    usable: list[merge.PageKern] = []
    for page_number, _ in kept_pages:
        ctx.warnings.extend(page_warnings[page_number])
        if primary[page_number] is not None:
            usable.append(primary[page_number])
    if not usable:
        callback.fail("RECOGNITION_EMPTY", PAGE_COUNT_RECOGNITION_MESSAGE.format(n=total))
        return None
    return usable


class _RoutingAbort(Exception):
    """Dừng nhận diện lại một trang (không đủ thời gian, một hệ quá hạn). Job vẫn chạy tiếp với kết quả cả trang."""


def _route_pages(
    ctx: JobContext,
    recognizer: Recognizer,
    kept_pages: list[tuple[int, str]],
    primary: dict[int, Optional[merge.PageKern]],
    page_warnings: dict[int, list[str]],
) -> None:
    """Kiểm tra số spine và số ô nhịp từng trang theo bố cục; trang sai thì nhận diện lại theo hệ (``app/omr/routing.py``).

    Chạy SAU khi mọi trang đã có kết quả lượt chính, nên tiến độ không bị chặn bởi trang khó; chỉ dùng thời gian còn lại
    của job trừ ``routing_reserve_s`` cho bước ghép/xuất. Không đủ thời gian, một hệ quá hạn hay kết quả theo hệ không
    tốt hơn thì giữ kết quả cả trang kèm cảnh báo: bước này không bao giờ làm job FAILED. Hủy job vẫn dừng ngay.

    Sửa trực tiếp ``primary`` (kern được chọn), ``page_warnings``, ``ctx.page_kern_paths`` và ``ctx.routing``.
    """
    budget, callback, settings = ctx.budget, ctx.callback, ctx.settings
    mode = settings.omr_routing
    score_id = ctx.job.scoreId
    _clear_dir(score_id, "routing", (".png", ".krn"))
    paths = dict(kept_pages)
    positions = {page_number: index for index, (page_number, _) in enumerate(kept_pages)}
    todo = [
        pn
        for pn, _ in kept_pages
        if routing.needs_fallback(
            mode, ctx.layouts.get(pn), primary[pn], settings.routing_measures, settings.routing_bars
        )
        or _timed_out_readable(ctx, pn, primary[pn])
    ]

    # Trang sai số khuông/số ô nhưng không nhận diện lại được (tắt định tuyến) thì ít nhất phải cảnh báo
    for page_number, _ in kept_pages:
        expected = routing.expected_staves(ctx.layouts.get(page_number))
        page = primary[page_number]
        if page_number not in todo and expected is not None and page is not None and page.spines != expected:
            page_warnings[page_number].append(_mismatch_message(page_number, page.spines, expected))
        found, wanted = routing.page_measures(page), routing.expected_measures(ctx.layouts.get(page_number))
        if page_number not in todo and routing.measures_off(found, wanted):
            page_warnings[page_number].append(_measure_message(page_number, found or 0, wanted or 0))
        if measure_map.layout_unchecked(ctx.layouts.get(page_number)):
            page_warnings[page_number].append(_layout_message(page_number, ctx.layouts[page_number]))
    if not todo:
        return

    callback.progress(85, STEP_INFERENCE)
    page_seconds = (sum(ctx.inference_ms) / len(ctx.inference_ms) / 1000.0) if ctx.inference_ms else 30.0
    for page_number in todo:
        budget.check()
        layout = ctx.layouts[page_number]
        expected = routing.expected_staves(layout) or 0
        expected_bars = routing.expected_measures(layout) if settings.routing_bars else None
        before = primary[page_number]
        report = routing.PageRouting(
            page=page_number,
            expected=expected,
            primary_spines=before.spines if before is not None else None,
            expected_measures=expected_bars,
            primary_measures=routing.page_measures(before),
        )
        report.chosen_measures = report.primary_measures
        ctx.routing.append(report.to_dict())  # thay bằng bản đầy đủ ở cuối vòng lặp
        started = time.monotonic()
        if budget.remaining_s() - settings.routing_reserve_s < max(10.0, 1.2 * page_seconds):
            report.skipped = "không đủ thời gian"
            _finish_routing(ctx, report, before, page_warnings, started, primary)
            continue

        gray = cv2.imread(str(storage.resolve(paths[page_number])), cv2.IMREAD_GRAYSCALE)
        if gray is None:
            report.skipped = "không đọc lại được ảnh trang"
            _finish_routing(ctx, report, before, page_warnings, started, primary)
            continue
        last_seconds = [page_seconds / max(1, len(layout.systems))]

        def recognize_system(
            image: np.ndarray, index: int, beams: Optional[int], tag: Optional[str] = None, pn: int = page_number
        ) -> tuple[str, bool]:
            limit = min(float(settings.inference_page_timeout_s), budget.remaining_s() - settings.routing_reserve_s)
            if limit < 5.0:
                raise _RoutingAbort("không đủ thời gian")
            suffix = f"-b{beams}" if beams else ""
            name = f"scores/{score_id}/routing/page-{pn:03d}-s{index + 1:02d}" + (f"-{tag}" if tag else "")
            png_relative, _ = _save_png(f"{name}.png", image)
            begin = time.monotonic()
            budget.start_page(pn, limit)
            try:
                kwargs: dict = {"num_beams": beams} if beams else {}
                bars = routing.system_measure_limit(layout, index) if settings.routing_bars else None
                if bars:
                    kwargs["max_measures"] = bars
                result = recognizer.recognize(storage.resolve(png_relative), budget.check, **kwargs)
            except JobTimeout as exc:
                if exc.scope == "page":
                    raise _RoutingAbort(f"hệ {index + 1} quá {int(limit)} giây") from exc
                raise
            finally:
                budget.end_page()
            last_seconds[0] = time.monotonic() - begin
            _save_text(f"{name}{suffix}.krn", merge.normalize_text(result.text))
            # Ảnh cả hệ: vai trò từng khuông theo bố cục; ảnh một nhóm khuông (tag): suy theo số spine
            roles = layout.systems[index].roles if tag is None and index < len(layout.systems) else None
            text, _shifted = ottava.fix_text(result.text, settings.ottava, roles)
            return text, result.truncated

        def can_retry() -> bool:
            # Thử lại bằng beam search chậm hơn ~3 lần một lần greedy
            return budget.remaining_s() - settings.routing_reserve_s > 3.5 * last_seconds[0] + 5.0

        try:
            candidate, systems, warnings = routing.recognize_by_systems(
                page_number,
                gray,
                layout,
                recognize_system,
                settings.routing_retry_beams,
                can_retry,
                max_repeat=settings.max_repeat_lines,
                meter=next((m for m in map(routing.page_meter, primary.values()) if m), None),
                use_bars=settings.routing_bars,
                whole=before,
                roles_first=settings.routing_roles_first,
            )
        except _RoutingAbort as exc:
            report.skipped = str(exc)
            _finish_routing(ctx, report, before, page_warnings, started, primary)
            continue

        report.systems = len(systems)
        report.systems_ok = sum(
            1 for r, sy in zip(systems, layout.systems) if r.page is not None and r.page.spines == len(sy.staves)
        )
        report.retries = sum(max(0, r.attempts - 1) for r in systems)
        report.role_split = sum(1 for r in systems if r.method == "roles")
        complete = all(r.page is not None for r in systems)
        source, chosen, primary_score, systems_score = routing.choose(
            before,
            candidate if complete or before is None else None,
            expected,
            report.systems_ok / report.systems if report.systems else 0.0,
            expected_bars,
            routing.page_voice_columns(layout),
        )
        report.chosen, report.primary_score, report.systems_score = source, primary_score, systems_score
        if source == routing.SOURCE_SYSTEMS and chosen is not None:
            relative = _save_text(
                f"scores/{score_id}/routing/page-{page_number:03d}-systems.krn", _page_text(chosen)
            )
            report.kern_path = relative
            ctx.page_kern_paths[positions[page_number]] = relative
            primary[page_number] = chosen
            ctx.system_counts[page_number] = [routing.page_measures(r.page) for r in systems]
            report.chosen_measures = routing.page_measures(chosen)
            # Cảnh báo của lượt chính (sinh lặp, chạm giới hạn...) không còn đúng với kết quả mới
            if before is None:
                what = "kết quả cả trang không dùng được"
            elif before.spines != expected:
                what = f"kết quả cả trang có {before.spines} khuông trong khi ảnh có {expected} khuông mỗi hệ"
            elif routing.measures_off(report.primary_measures, expected_bars):
                what = (
                    f"kết quả cả trang có {report.primary_measures} ô nhịp trong khi ảnh có {expected_bars} ô "
                    "(model đọc lặp hoặc đọc lại hệ trước)"
                )
            else:
                what = "kết quả cả trang có ô nhịp lệch trường độ"
            page_warnings[page_number] = [
                f"Trang {page_number}: {what}, đã nhận diện lại theo từng hệ ({report.systems} hệ)"
            ] + warnings
        _finish_routing(ctx, report, before, page_warnings, started, primary)


def _timed_out_readable(ctx: JobContext, page_number: int, page: Optional[merge.PageKern]) -> bool:
    """Trang quá hạn ở lượt chính (chưa có kết quả) mà bố cục có hệ để đọc lại từng hệ, kể cả khi bố cục chưa đủ tin để
    kiểm số khuông/số ô (đọc theo hệ vẫn tốt hơn bỏ cả trang)."""
    if page is not None or page_number not in ctx.timed_out_pages or ctx.settings.omr_routing == routing.MODE_OFF:
        return False
    layout = ctx.layouts.get(page_number)
    return layout is not None and bool(layout.systems)


def _finish_routing(
    ctx: JobContext,
    report: routing.PageRouting,
    before: Optional[merge.PageKern],
    page_warnings: dict[int, list[str]],
    started: float,
    primary: Optional[dict[int, Optional[merge.PageKern]]] = None,
) -> None:
    """Ghi báo cáo định tuyến của một trang; giữ kết quả cả trang mà vẫn sai số khuông/số ô thì cảnh báo kèm lý do.

    Giữ kết quả cả trang mà vẫn thừa ô (nhận diện lại bị bỏ qua hoặc không tốt hơn) thì trước đó thử bỏ khối ô lặp
    giống hệt (:func:`routing.trim_loops`) trên chính kết quả đó."""
    report.millis = int((time.monotonic() - started) * 1000)
    if report.chosen == routing.SOURCE_PAGE and before is not None:
        reason = report.skipped or "nhận diện lại theo hệ không cho kết quả tốt hơn"
        if before.spines != report.expected:
            page_warnings[report.page].append(
                _mismatch_message(report.page, before.spines, report.expected) + f"; chưa sửa được ({reason})"
            )
        elif primary is not None:
            trimmed, notes = routing.trim_loops(before, report.expected_measures, f"Trang {report.page}")
            if notes:
                primary[report.page] = trimmed
                page_warnings[report.page].extend(notes)
                report.chosen_measures = routing.page_measures(trimmed)
        if before.spines == report.expected and routing.measures_off(report.chosen_measures, report.expected_measures):
            page_warnings[report.page].append(
                _measure_message(report.page, report.chosen_measures or 0, report.expected_measures or 0)
                + f"; chưa sửa được ({reason})"
            )
    ctx.routing[-1] = report.to_dict()


def _page_roles(layout: Optional[PageLayout]) -> Optional[list[str]]:
    """Vai trò khuông (từ trên xuống) của trang nếu bố cục tin cậy và mọi hệ cùng cấu trúc."""
    if layout is None or not layout.confident:
        return None
    return layout.roles


def _ottava_message(page_number: int, shifted: int) -> str:
    return (
        f"Trang {page_number}: model thêm dấu 8va không có trên ảnh ở khuông giọng hát/khuông đơn, "
        f"đã đưa {shifted} nốt về đúng quãng tám in trên ảnh (OMR_OTTAVA)"
    )


def _mismatch_message(page_number: int, found: int, expected: int) -> str:
    return (
        f"Trang {page_number}: đọc được {found} khuông trong khi ảnh có {expected} khuông mỗi hệ "
        "(có thể thiếu một khuông, ví dụ giọng hát)"
    )


def _layout_message(page_number: int, layout: PageLayout) -> str:
    counts = ", ".join(str(c) for c in layout.staff_counts)
    return (
        f"Trang {page_number}: bố cục không rõ (số khuông từng hệ {counts}), chưa kiểm được số khuông và số ô trên ảnh; "
        "hãy đối chiếu cả trang với ảnh gốc"
    )


def _measure_message(page_number: int, found: int, expected: int) -> str:
    more = "thừa" if found > expected else "thiếu"
    return (
        f"Trang {page_number}: đọc được {found} ô nhịp trong khi ảnh có {expected} ô "
        f"({more} {abs(found - expected)} ô, model có thể đã đọc lặp hoặc bỏ sót một đoạn)"
    )


def _page_text(page: merge.PageKern) -> str:
    return "\n".join([page.header, *page.body, "\t".join(["*-"] * page.spines)]) + "\n"


def _analyze_page_layout(ctx: JobContext, page_number: int, image: np.ndarray) -> None:
    """Bố cục trang (vài chục ms): lưu ``layout/page-NNN.json`` và giữ trong ``ctx.layouts``. Lỗi thì bỏ qua."""
    try:
        layout = analyze_layout(image)
    except Exception:  # noqa: BLE001 - bố cục chỉ là thông tin phụ, không được làm hỏng job
        log.exception("Không phân tích được bố cục trang %s của job %s", page_number, ctx.task_id)
        return
    ctx.layouts[page_number] = layout
    try:
        _save_text(f"scores/{ctx.job.scoreId}/layout/page-{page_number:03d}.json", layout.to_json())
    except OSError as exc:
        log.warning("Không ghi được bố cục trang %s: %s", page_number, exc)
    # Transcoda không đọc tên hợp âm, nhịp độ in trên khuông: phát hiện để báo người dùng thay vì im lặng bỏ mất (OMR-13)
    try:
        if textstrip.has_text_above_staves(image, layout):
            ctx.text_above_pages.append(page_number)
    except Exception:  # noqa: BLE001 - chỉ để cảnh báo
        log.exception("Không dò được chữ phía trên khuông ở trang %s của job %s", page_number, ctx.task_id)


def _read_glyphs(ctx: JobContext, page_number: int, source_page: int, result) -> None:
    """PDF vector: đặt ký hiệu nhạc của trang gốc lên ảnh trang đã tiền xử lý và gán vào bố cục (:mod:`app.omr.glyphs`).
    Ký hiệu không khớp ảnh thì bỏ (các bước sau dò ảnh như cũ). Lỗi ở đây không làm hỏng job."""
    text, shape = ctx.vector_pages.pop(source_page)
    layout = ctx.layouts.get(page_number)
    if layout is None or result.transform is None:
        return
    try:
        marks = glyphs.classify(text)
        for kind, count in glyphs.summary(marks).items():
            ctx.glyph_counts[kind] = ctx.glyph_counts.get(kind, 0) + count
        page = glyphs.build_page(glyphs.to_image(marks, text, shape, result.transform), layout, result.image)
    except Exception:  # noqa: BLE001 - chỉ là bằng chứng thêm
        log.exception("Job %s: không đọc được ký hiệu nhạc từ PDF trang %s", ctx.task_id, source_page)
        return
    if page is not None:
        ctx.glyph_pages[page_number] = page


def _page_units(ctx: JobContext, total_pages: int) -> float:
    """Số trang quy đổi để tính ngân sách thời gian: mỗi trang có bố cục tính ``số khuông mỗi hệ / 2`` (ít nhất 1, nên bản
    piano, bản một khuông, bản giọng + piano giữ như cũ hoặc nhiều hơn chút), không ít hơn số trang thật."""
    units = 0.0
    for layout in ctx.layouts.values():
        staves = layout.max_staves if layout.systems else None
        units += max(1.0, (staves or 2) / 2.0)
    return max(float(total_pages), units)


def _extra_top_staves(ctx: JobContext) -> dict[int, int]:
    """``{số trang: số khuông}`` của các trang có bố cục tin cậy mà mọi hệ có thêm khuông ở TRÊN so với cấu trúc phổ biến
    nhất của bài (vai trò các khuông dưới cùng giống hệt), vd. đoạn có bè descant trong bản hợp xướng. Rỗng nếu không có."""
    shapes: dict[tuple[str, ...], int] = {}
    for layout in ctx.layouts.values():
        if layout.confident and layout.roles is not None:
            shapes[tuple(layout.roles)] = shapes.get(tuple(layout.roles), 0) + 1
    if len(shapes) < 2:
        return {}
    common = max(shapes, key=lambda key: (shapes[key], len(key)))
    extra: dict[int, int] = {}
    for page_number, layout in ctx.layouts.items():
        roles = tuple(layout.roles) if layout.confident and layout.roles is not None else None
        if roles and len(roles) > len(common) and roles[-len(common):] == common:
            extra[page_number] = len(roles)
    return extra


def _job_roles(ctx: JobContext, spines: int) -> Optional[list[str]]:
    """Vai trò khuông phổ biến nhất trong các trang có bố cục tin cậy và đúng ``spines`` khuông mỗi hệ."""
    counts: dict[tuple[str, ...], int] = {}
    for layout in ctx.layouts.values():
        roles = layout.roles
        if layout.confident and roles is not None and len(roles) == spines:
            counts[tuple(roles)] = counts.get(tuple(roles), 0) + 1
    if not counts:
        return None
    return list(max(counts, key=lambda key: counts[key]))


def _adjust_system_counts(
    system_counts: dict[int, list[Optional[int]]], ranges: list[dict], split_ordinals: list[int]
) -> None:
    """Cộng số vạch nhịp đã chèn (:func:`merge.split_merged_measures_at`) vào số ô của hệ chứa ô được tách, để bản đồ ô
    nhịp vẫn chia được ô cho từng hệ. Trang có hệ không đọc được (None) thì giữ nguyên."""
    first = {r["page"]: r["firstMeasure"] for r in ranges}
    for page, counts in system_counts.items():
        if page not in first or any(c is None for c in counts):
            continue
        start = first[page]
        for index, count in enumerate(counts):
            end = start + int(count)  # type: ignore[arg-type]
            extra = sum(1 for o in split_ordinals if start <= o < end)
            counts[index] = int(count) + extra  # type: ignore[arg-type]
            start = end


def _review_measures(
    ctx: JobContext, merged: merge.MergeResult, pages: list[merge.PageKern]
) -> tuple[list[dict], Optional[dict], merge.MergeResult]:
    """Bản đồ ô nhịp + chấm tin cậy từng ô (:mod:`app.omr.review`), đọc lại hệ có ô nghi ngờ để bỏ phiếu
    (:mod:`app.omr.stability`) và AI xác minh nếu bật (:mod:`app.omr.llm_check`).

    Trả ``(measureMap, measureCheck, kern_đã_ghép)``; kern có thể đã thay vài ô khi các lần đọc lại/AI đủ chắc. Mọi lỗi ở
    đây chỉ làm mất phần chấm điểm, không làm hỏng job (trừ hủy/hết hạn).
    """
    try:
        estimated = _estimate_system_counts(ctx, merged, pages)
        measures, check = measure_map.build(merged, pages, ctx.layouts, {**estimated, **ctx.system_counts})
        check["pagesRerouted"] = sum(1 for r in ctx.routing if r.get("chosen") == routing.SOURCE_SYSTEMS)
        if estimated:
            check["pagesAlignedByNotes"] = sorted(estimated)
        if ctx.glyph_pages:
            check["pdfMeasures"] = glyphs.attach(measures, ctx.glyph_pages, ctx.layouts)
    except Exception:  # noqa: BLE001 - bản đồ ô chỉ để hiển thị, không được làm hỏng job
        log.exception("Job %s: không lập được bản đồ ô nhịp", ctx.task_id)
        return [], None, merged

    settings = ctx.settings
    roles = ctx.staff_roles
    try:
        review.annotate(measures, merged, roles)
        if settings.extra_engines:
            merged, engines_report = _consult_engines(ctx, merged, measures, pages)
            check["engines"] = engines_report.to_dict()
            ctx.fixes.extend(engines_report.notes)
            review.annotate(measures, merged, roles)
        images = _review_images(ctx, measures)
        merged, reread = _reread_systems(ctx, merged, measures, images)
        review.annotate(measures, merged, roles)
        ai_report: Optional[llm_check.LlmReport] = None
        if settings.llm_mode != "off":
            if not settings.llm_api_key:
                ctx.warnings.append("OMR_LLM đang bật nhưng thiếu ANTHROPIC_API_KEY, bỏ qua bước AI xác minh ô nhịp")
            else:
                merged, ai_report = _ask_ai(ctx, merged, measures, images)
                review.annotate(measures, merged, roles)
        ctx.fixes.extend(reread.notes)
        if ai_report is not None:
            ctx.fixes.extend(ai_report.notes)
        if ctx.glyph_pages:
            merged, repaired = _repair_by_glyphs(ctx, merged, measures)
            if repaired:
                check["pdfRepaired"] = repaired
                review.annotate(measures, merged, roles)
        _mark_auto_fixed(measures, ctx.fixed_measures)
        review_data = {**review.summary(measures), "reread": reread.to_dict()}
        if ai_report is not None:
            review_data["ai"] = ai_report.to_dict()
        check["review"] = review_data
    except (JobCancelled, JobTimeout, TaskGone):
        raise
    except Exception:  # noqa: BLE001 - chấm điểm chỉ là thông tin thêm
        log.exception("Job %s: lỗi khi chấm tin cậy ô nhịp", ctx.task_id)
    return review.public_entries(measures), check, merged


def _repair_by_glyphs(
    ctx: JobContext, merged: merge.MergeResult, measures: list[dict]
) -> tuple[merge.MergeResult, list[int]]:
    """Bước cuối: ô một bè vẫn lệch ký hiệu của PDF vector (số nốt, chấm dôi) thì sửa theo PDF nếu cách sửa nhỏ, đủ phách
    và khớp PDF hoàn toàn (:mod:`app.omr.glyph_fix`). Trả ``(kern, các ô đã sửa)``; ô đã sửa được gắn cờ tự sửa."""
    repaired: list[int] = []
    ottava = review.ottava_spines(merged)
    for entry in measures:
        evidence = entry.get("_glyph")
        if evidence is None:
            continue
        piece = next((p for p in review.slice_measures(merged) if p.ordinal == entry["measure"]), None)
        if piece is None or not piece.regular or piece.role is not None:
            continue  # ô lấy đà, ô cuối, ô chia đôi: không biết chắc độ dài đúng của ô
        target = piece.meter
        fix = glyph_fix.repair_measure(
            piece.lines(merged), merged.spines, piece.clefs[0] if piece.clefs else None,
            piece.keysigs[0] if piece.keysigs else {}, target, evidence, ottava,
        )
        if fix is None:
            continue
        merged = review.replace_measure(merged, piece, fix.lines)
        repaired.append(entry["measure"])
        ctx.fixed_measures.add(entry["measure"])
        entry.setdefault("_notes", []).append(f"Đã sửa theo ký hiệu của PDF gốc: {fix.describe()}")
        ctx.fixes.append(f"Ô {entry['measure']}: sửa theo ký hiệu của PDF gốc ({fix.describe()})")
    return merged, repaired


FLAG_AUTO_FIXED = "AUTO_FIXED"
_AUTO_FIXED_REASON = "Máy đã tự sửa ô này, hãy đối chiếu với ảnh gốc"


def _mark_auto_fixed(measures: list[dict], fixed: set[int]) -> None:
    """Ô máy đã tự sửa (sửa trường độ, đọc lại hệ, AI chọn cách đọc khác) cũng vào danh sách cần kiểm tra (OMR-14):
    sửa tự động có thể sai, người dùng cần biết đó là chỗ nào. Gọi sau lần :func:`review.annotate` cuối cùng."""
    for entry in measures:
        ai = entry.get("_ai") or {}
        if entry["measure"] in fixed or entry.get("_replaced") or ai.get("verdict") == "replaced":
            flags = entry.setdefault("flags", [])
            if FLAG_AUTO_FIXED not in flags:
                flags.append(FLAG_AUTO_FIXED)
                entry.setdefault("reasons", []).append(_AUTO_FIXED_REASON)


def _estimate_system_counts(
    ctx: JobContext, merged: merge.MergeResult, pages: list[merge.PageKern]
) -> dict[int, list[Optional[int]]]:
    """Trang đọc cả trang mà số ô kern khác số ô trên ảnh: căn từng ô theo số đầu nốt để biết ô nào thuộc hệ nào
    (:func:`measure_map.estimate_system_counts`), nhờ vậy chỉ hệ có chỗ thừa/thiếu ô bị đánh dấu và đọc lại. Lỗi thì bỏ qua."""
    out: dict[int, list[Optional[int]]] = {}
    ranges = {r["page"]: r for r in merge.page_measure_ranges(merged)}
    for page in pages:
        number = page.number
        layout = ctx.layouts.get(number)
        span = ranges.get(number)
        if number in ctx.system_counts or layout is None or span is None or not layout.bars_confident:
            continue
        if layout.measure_count == span["lastMeasure"] - span["firstMeasure"] + 1:
            continue
        try:
            glyph_page = ctx.glyph_pages.get(number)
            if glyph_page is not None:  # PDF vector: đầu nốt chính xác từ ký hiệu của PDF
                heads = [(h.system, h.x) for h in glyph_page.heads]
            else:
                path = storage.resolve(f"scores/{ctx.job.scoreId}/pages/page-{number:03d}.png")
                gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE) if path.is_file() else None
                if gray is None:
                    continue
                heads = [(h.system, h.x) for h in pitch_check.find_heads(gray, layout)]
            image = measure_map.image_measure_heads(layout, heads)
            kern = measure_map.kern_note_counts(merged, number)
            counts = measure_map.estimate_system_counts(kern, image, len(layout.systems)) if image else None
        except Exception:  # noqa: BLE001 - chỉ để khoanh vùng ô cần kiểm tra
            log.exception("Job %s: không căn được ô nhịp trang %s theo đầu nốt", ctx.task_id, number)
            continue
        if counts is not None:
            out[number] = list(counts)
    return out


def _check_pitch(ctx: JobContext, merged: merge.MergeResult) -> merge.MergeResult:
    """Sửa quãng tám theo đầu nốt trên ảnh (:mod:`app.omr.pitch_check`). Lỗi ở đây không làm hỏng job."""
    if not ctx.settings.pitch_check or not ctx.layouts:
        return merged
    try:
        images: dict[int, np.ndarray] = {}
        for page_number in sorted(set(merged.line_pages)):
            path = storage.resolve(f"scores/{ctx.job.scoreId}/pages/page-{page_number:03d}.png")
            gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE) if path.is_file() else None
            if gray is not None:
                images[page_number] = gray
        page_heads = {number: page.heads for number, page in ctx.glyph_pages.items()}
        merged, report = pitch_check.apply(merged, ctx.layouts, images, page_heads)
        ctx.fixes.extend(report.notes)
        ctx.fixed_measures.update(report.measures)  # ô đổi dấu nối thành dấu luyến: người dùng cần đối chiếu
        log.info("Job %s: pitch_check %s", ctx.task_id, report.to_dict())
    except (JobCancelled, JobTimeout, TaskGone):
        raise
    except Exception:  # noqa: BLE001 - chỉ là bước sửa thêm
        log.exception("Job %s: lỗi khi kiểm tra cao độ theo ảnh", ctx.task_id)
    return merged


def _fix_rhythm(ctx: JobContext, merged: merge.MergeResult) -> merge.MergeResult:
    """Sửa nhịp ba đọc nhầm và nốt thừa trong hợp âm (:mod:`app.omr.rhythm_fix`). Lỗi ở đây không làm hỏng job."""
    if not ctx.settings.rhythm_fix:
        return merged
    try:
        merged, report = rhythm_fix.apply(merged)
        ctx.fixes.extend(report.notes)
        ctx.fixed_measures.update(report.measures)
    except Exception:  # noqa: BLE001 - chỉ là bước sửa thêm
        log.exception("Job %s: lỗi khi sửa trường độ", ctx.task_id)
    return merged


def _review_images(ctx: JobContext, measures: list[dict]) -> dict[int, np.ndarray]:
    """Ảnh trang (đã tiền xử lý) của các trang có ô nghi ngờ."""
    wanted = {m["page"] for m in measures if m.get("confidence", 1.0) < review.REVIEW_THRESHOLD}
    images: dict[int, np.ndarray] = {}
    for page_number in sorted(wanted):
        path = storage.resolve(f"scores/{ctx.job.scoreId}/pages/page-{page_number:03d}.png")
        gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE) if path.is_file() else None
        if gray is not None:
            images[page_number] = gray
    return images


def _reread_systems(
    ctx: JobContext, merged: merge.MergeResult, measures: list[dict], images: dict[int, np.ndarray]
) -> tuple[merge.MergeResult, stability.StabilityReport]:
    """Đọc lại (ảnh dịch ``±OMR_TTA_SHIFT_PX``) các hệ có ô nghi ngờ trong thời gian còn lại của job."""
    budget, settings = ctx.budget, ctx.settings
    if settings.tta_reads <= 0 or not images:
        report = stability.StabilityReport()
        report.skipped = "tắt" if settings.tta_reads <= 0 else "không có ô nghi ngờ đặt được vào hệ"
        return merged, report
    recognizer = ctx.recognizer or get_recognizer()
    score_id = ctx.job.scoreId
    page_seconds = (sum(ctx.inference_ms) / len(ctx.inference_ms) / 1000.0) if ctx.inference_ms else 30.0
    last_seconds = [page_seconds / 3]
    shifts = [settings.tta_shift_px * (1 + i // 2) * (1 if i % 2 == 0 else -1) for i in range(settings.tta_reads)]

    piece_meter = next(
        (token for line in merged.lines if line.startswith("*") for token in line.split(merge.TAB) if token.startswith("*M")),
        None,
    )

    def has_time() -> bool:
        return budget.remaining_s() - settings.routing_reserve_s > max(10.0, 1.5 * last_seconds[0])

    def read_system(image: np.ndarray, page_number: int, index: int, tag: str) -> Optional[merge.PageKern]:
        limit = min(float(settings.inference_page_timeout_s), budget.remaining_s() - settings.routing_reserve_s)
        if limit < 5.0:
            raise _RoutingAbort("không đủ thời gian")
        name = f"scores/{score_id}/routing/page-{page_number:03d}-s{index + 1:02d}-{tag}"
        png_relative, _ = _save_png(f"{name}.png", image)
        begin = time.monotonic()
        budget.start_page(page_number, limit)
        try:
            result = recognizer.recognize(storage.resolve(png_relative), budget.check)
        except JobTimeout as exc:
            if exc.scope == "page":
                raise _RoutingAbort(f"đọc lại hệ {index + 1} quá {int(limit)} giây") from exc
            raise
        finally:
            budget.end_page()
        last_seconds[0] = time.monotonic() - begin
        _save_text(f"{name}.krn", merge.normalize_text(result.text))
        layout = ctx.layouts.get(page_number)
        roles = layout.systems[index].roles if layout is not None and index < len(layout.systems) else None
        text, _shifted = ottava.fix_text(result.text, settings.ottava, roles)
        page, _warnings = merge.clean_page(
            page_number, text, max_repeat=settings.max_repeat_lines, truncated=result.truncated, meter=piece_meter
        )
        return page

    ctx.callback.progress(86, STEP_MERGE)
    return stability.verify(
        merged,
        measures,
        ctx.layouts,
        images,
        read_system,
        shifts,
        settings.tta_max_systems,
        has_time,
        roles_top_down=ctx.staff_roles,
        abort=(_RoutingAbort,),
    )


def _consult_engines(
    ctx: JobContext, merged: merge.MergeResult, measures: list[dict], pages: list[merge.PageKern]
) -> tuple[merge.MergeResult, arbiter.ArbiterReport]:
    """Chạy các engine thêm (``OMR_EXTRA_ENGINES``) trên ảnh gốc từng trang rồi so theo từng ô với kết quả hiện tại
    (:mod:`app.omr.arbiter`). Engine lỗi chỉ được ghi vào báo cáo; hủy/hết hạn job vẫn dừng ngay."""
    budget, settings = ctx.budget, ctx.settings
    runs: list[extra_engines.EngineRun] = []
    engines = extra_engines.configured(settings.extra_engines)
    for page in pages:
        path = storage.resolve(f"scores/{ctx.job.scoreId}/engine-input/page-{page.number:03d}.png")
        if not path.is_file():
            continue
        for name, command, cwd in engines:
            if budget.remaining_s() - settings.routing_reserve_s < 30:
                ctx.warnings.append(f"Không đủ thời gian chạy engine {name} cho trang {page.number}")
                continue
            limit = min(float(settings.extra_engine_timeout_s), budget.remaining_s() - settings.routing_reserve_s)
            run = extra_engines.run_page(name, command, cwd, path, page.number, budget.check, limit)
            if run.error:
                log.warning("Job %s: engine %s trang %s: %s", ctx.task_id, name, page.number, run.error)
            runs.append(run)
    merged, report = arbiter.consult(merged, measures, runs)
    log.info("Job %s: so engine %s", ctx.task_id, report.to_dict())
    return merged, report


def _ask_ai(
    ctx: JobContext, merged: merge.MergeResult, measures: list[dict], images: dict[int, np.ndarray]
) -> tuple[merge.MergeResult, llm_check.LlmReport]:
    """Gửi ảnh cắt các ô tin cậy thấp nhất cho AI xác minh (``OMR_LLM``), có trần số ô và cache."""
    budget, settings = ctx.budget, ctx.settings
    client = llm_check.anthropic_client(settings.llm_model, settings.llm_api_key, settings.llm_timeout_s)

    def has_time() -> bool:
        budget.check()
        return budget.remaining_s() - settings.routing_reserve_s > settings.llm_timeout_s + 5

    ctx.callback.progress(87, STEP_MERGE)
    return llm_check.verify(
        merged,
        measures,
        images,
        client,
        settings.llm_model,
        settings.llm_max_measures,
        storage.resolve("cache/llm"),
        has_time,
        roles_top_down=ctx.staff_roles,
    )


def _after_split(ordinals: list[int], split_ordinals: list[int]) -> set[int]:
    """Đổi số thứ tự ô (đánh số trước :func:`merge.split_merged_measures_at`) sang cách đánh số sau khi tách: mỗi lần tách một
    ô đứng trước làm số tăng một; ô bị tách thành nhiều ô thì lấy mọi phần."""
    out: set[int] = set()
    for ordinal in ordinals:
        before = sum(1 for split in split_ordinals if split < ordinal)
        own = sum(1 for split in split_ordinals if split == ordinal)
        out.update(range(ordinal + before, ordinal + before + own + 1))
    return out


def _merge_pages(ctx: JobContext, pages: list[merge.PageKern]) -> Optional[tuple[dict, dict]]:
    """Bước MERGE (85-90%): ghép kern, kiểm tra, lưu ``kern/merged.krn`` và báo file KERN.

    Trả ``(result_data_bổ_sung, scoreMetadata)``. Trả None nếu đã báo FAILED ``KERN_PARSE_ERROR`` (file kern vẫn được
    lưu và đăng ký để gỡ lỗi). Số spine không khớp thì :class:`merge.MergeSpineMismatch` được ném và xử lý ở
    :func:`run_omr_job`.
    """
    budget, callback, settings = ctx.budget, ctx.callback, ctx.settings
    score_id = ctx.job.scoreId
    budget.check()
    callback.progress(85, STEP_MERGE)

    merged = merge.merge_pages(pages, lenient=settings.lenient_spines, extra_staves=_extra_top_staves(ctx))
    before_ranges = merge.page_measure_ranges(merged)
    dropped = merged.dropped_measures
    merged, split_ordinals = merge.split_merged_measures_at(merged)
    if split_ordinals:
        _adjust_system_counts(ctx.system_counts, before_ranges, split_ordinals)
    ctx.fixed_measures.update(_after_split(dropped, split_ordinals))  # ô bị cắt cột thừa (mất nốt): người dùng kiểm lại
    ctx.staff_roles = _job_roles(ctx, merged.spines)
    if ctx.staff_roles is not None:
        merged = merge.annotate_roles(merged, ctx.staff_roles)
    ctx.warnings.extend(merged.warnings)
    merged = _check_pitch(ctx, merged)
    merged = _fix_rhythm(ctx, merged)
    measures, check, merged = _review_measures(ctx, merged, pages)
    ctx.warnings.extend(merge.check_measures(merged))
    if ctx.staff_roles is None and merged.spines not in (2, 3):  # 2 = piano, 3 = giọng + piano
        ctx.warnings.append(
            f"Bản kern có {merged.spines} spine (thường là 2 cho piano hoặc 3 cho giọng và piano), "
            "các nút Tắt/Solo từng tay có thể không dùng được"
        )

    relative = _save_text(f"scores/{score_id}/kern/merged.krn", merged.text)
    callback.file(
        file_type="KERN",
        storage_path=relative,
        page_number=None,
        content_type="text/plain",
        size_bytes=storage.resolve(relative).stat().st_size,
        meta={"pages": ctx.page_kern_paths, "spines": merged.spines},
    )
    budget.check()
    callback.progress(88, STEP_MERGE)

    status, detail = kern_check.parse_check(storage.resolve(relative))
    if status == "error":
        message = f"music21 không đọc được kern: {detail}"
        if settings.kern_parse_mode == "warn":
            ctx.warnings.append(message)
        else:
            callback.fail("KERN_PARSE_ERROR", detail[:300])
            return None
    elif status == "unavailable":
        ctx.warnings.append(f"Chưa kiểm tra cú pháp kern bằng music21: {detail}")

    meta = merge.extract_metadata(merged)
    ctx.page_measures = merge.page_measure_ranges(merged)
    ctx.kern_measure_count = meta.measure_count
    callback.progress(90, STEP_MERGE)

    extra = {
        "kernPath": relative,
        "kernPages": ctx.page_kern_paths,
        "spines": merged.spines,
        "model": settings.model_id,
        "numBeams": settings.num_beams,
        "inferenceMs": ctx.inference_ms,
    }
    if ctx.staff_roles is not None:
        extra["staffRoles"] = ctx.staff_roles
    if ctx.routing or settings.omr_routing != routing.MODE_OFF:
        extra["routing"] = {"mode": settings.omr_routing, "pages": ctx.routing}
    if check is not None:
        extra["measureMap"] = measures
        extra["measureCheck"] = check
    score_metadata: dict = {"measureCount": meta.measure_count, "staffCount": meta.staff_count}
    if meta.key_signature:
        score_metadata["keySignature"] = meta.key_signature
    if meta.time_signature:
        score_metadata["timeSignature"] = meta.time_signature
    if meta.tempo_bpm:
        score_metadata["tempoBpm"] = meta.tempo_bpm
    elif ctx.page_text.get("tempoBpm"):
        score_metadata["tempoBpm"] = ctx.page_text["tempoBpm"]  # "♩ = 60" in trên PDF, model không đọc được chữ
    if ctx.page_text:
        extra["pageText"] = ctx.page_text
    if ctx.vector_pdf is not None:
        extra["vectorPdf"] = {**ctx.vector_pdf, "glyphPages": sorted(ctx.glyph_pages), "glyphs": ctx.glyph_counts}
    return extra, score_metadata


def _read_vector_score(ctx: JobContext) -> Optional[tuple[dict, dict]]:
    """PDF vector đọc thẳng được cả bản (:mod:`app.omr.vector_score`): thay cho INFERENCE và MERGE, không gọi model.
    Trả như :func:`_merge_pages`; None nếu không dùng được (khi đó pipeline nhận diện như thường)."""
    if not ctx.settings.vector_score or not ctx.score_frames or ctx.scanned_pages:
        return None
    score_id = ctx.job.scoreId
    ctx.budget.check()
    try:
        reading = vector_score.read(ctx.score_frames, ctx.page_text.get("tempoBpm"))
        if reading is None:
            return None
        result = reading.result
        roles = _job_roles(ctx, result.spines)
        if roles is not None:
            result = merge.annotate_roles(result, roles)
            reading.result = result
        _clear_old_kern_pages(score_id)
        relative = _save_text(f"scores/{score_id}/kern/merged.krn", reading.text)
        status, detail = kern_check.parse_check(storage.resolve(relative))
        if status == "error":
            log.warning("Job %s: kern đọc từ PDF vector không qua kiểm tra: %s", ctx.task_id, detail)
            return None
        # thử xuất trước khi nhận: lỗi ở đây thì còn đường model, lỗi ở bước EXPORT thì hỏng job
        with tempfile.TemporaryDirectory(prefix="music-ai-") as workdir:
            trial = kern_file_to_musicxml_file(storage.resolve(relative), Path(workdir) / "trial.musicxml", None)
        if trial.measure_count != len(reading.measures):
            log.warning(
                "Job %s: bản đọc từ PDF vector có %s ô, MusicXML %s ô: bỏ", ctx.task_id,
                len(reading.measures), trial.measure_count,
            )
            return None
    except (JobCancelled, JobTimeout, TaskGone):
        raise
    except Exception:  # noqa: BLE001 - đường tắt lỗi thì vẫn còn đường model
        log.exception("Job %s: lỗi khi đọc thẳng PDF vector", ctx.task_id)
        return None

    ctx.staff_roles = roles
    ctx.page_kern_paths = []
    ctx.inference_ms = []
    meta = merge.extract_metadata(result)
    ctx.page_measures = merge.page_measure_ranges(result)
    ctx.kern_measure_count = meta.measure_count
    ctx.callback.file(
        file_type="KERN",
        storage_path=relative,
        page_number=None,
        content_type="text/plain",
        size_bytes=storage.resolve(relative).stat().st_size,
        meta={"pages": [], "spines": result.spines},
    )
    ctx.callback.progress(90, STEP_MERGE)
    log.info("Job %s: đọc thẳng PDF vector, %s ô nhịp", ctx.task_id, meta.measure_count)

    extra = {
        "kernPath": relative,
        "kernPages": [],
        "spines": result.spines,
        "model": "vector-pdf",
        "inferenceMs": [],
        "measureMap": reading.measures,
        "measureCheck": reading.check,
        "vectorPdf": {**(ctx.vector_pdf or {}), "score": True},
    }
    if roles is not None:
        extra["staffRoles"] = roles
    if ctx.page_text:
        extra["pageText"] = ctx.page_text
    score_metadata: dict = {"measureCount": meta.measure_count, "staffCount": meta.staff_count}
    if meta.key_signature:
        score_metadata["keySignature"] = meta.key_signature
    if meta.time_signature:
        score_metadata["timeSignature"] = meta.time_signature
    if meta.tempo_bpm:
        score_metadata["tempoBpm"] = meta.tempo_bpm
    return extra, score_metadata


def _export(ctx: JobContext, extra: dict, score_metadata: dict) -> Optional[tuple[dict, dict]]:
    """Bước EXPORT (90-98%): kern -> ``musicxml/v{n}.musicxml`` -> ``midi/v{n}.mid``, báo hai file về Java.

    ``n`` là ``options.musicXmlVersion`` (Java tính) nên nhận diện lại không ghi đè bản cũ. Hai file chỉ được đăng ký
    (callback ``files``) sau khi cả hai đã ghi xong, để task lỗi giữa chừng không làm MusicXML cũ mất vị trí hiện hành.
    Trả ``(result_data_bổ_sung, scoreMetadata_đã_cập_nhật)``; trả None nếu đã báo FAILED ``EXPORT_ERROR``.
    """
    budget, callback = ctx.budget, ctx.callback
    score_id = ctx.job.scoreId
    version = ctx.job.options.musicXmlVersion
    budget.check()
    callback.progress(90, STEP_EXPORT)

    xml_relative = f"scores/{score_id}/musicxml/v{version}.musicxml"
    midi_relative = f"scores/{score_id}/midi/v{version}.mid"
    try:
        normalized = kern_file_to_musicxml_file(
            storage.resolve(extra["kernPath"]),
            storage.resolve(xml_relative),
            score_metadata.get("tempoBpm"),
            title=ctx.job.options.title,
            composer=ctx.job.options.composer,
        )
        budget.check()
        callback.progress(95, STEP_EXPORT)
        midi = musicxml_file_to_midi_file(
            storage.resolve(xml_relative), storage.resolve(midi_relative), normalized.tempo_bpm
        )
    except ConversionError as exc:
        log.warning("Job %s: xuất MusicXML/MIDI lỗi: %s", ctx.task_id, exc)
        callback.fail("EXPORT_ERROR", str(exc)[:300])
        return None
    except (JobCancelled, JobTimeout, TaskGone):
        raise
    except Exception as exc:  # noqa: BLE001 - music21 có thể ném đủ loại lỗi trên kern lạ
        log.exception("Job %s: lỗi không mong đợi khi xuất MusicXML/MIDI", ctx.task_id)
        callback.fail("EXPORT_ERROR", f"{type(exc).__name__}: {exc}"[:300])
        return None

    ctx.warnings.extend(normalized.warnings)
    # Kern không có *MM: MusicXML dùng nhịp độ mặc định. Báo để người dùng sửa ở trang kết quả (OMR-13)
    tempo_defaulted = score_metadata.get("tempoBpm") is None and normalized.tempo_bpm == DEFAULT_TEMPO_BPM
    if tempo_defaulted:
        ctx.warnings.append(messages.tempo_default_message(DEFAULT_TEMPO_BPM))
    if ctx.kern_measure_count and ctx.kern_measure_count != normalized.measure_count:
        ctx.warnings.append(
            f"Số ô nhịp trong kern ({ctx.kern_measure_count}) khác MusicXML ({normalized.measure_count}), "
            "ảnh trang và bản nhạc đặt cạnh nhau có thể lệch"
        )
    if normalized.staff_count != 2 and len(normalized.parts) <= 1 and not any("spine" in w for w in ctx.warnings):
        ctx.warnings.append(
            f"Bản nhạc có {normalized.staff_count} khuông (piano thường có 2), "
            "các nút Tắt/Solo từng tay có thể không dùng được"
        )

    budget.check()
    callback.progress(98, STEP_EXPORT)
    callback.file(
        file_type="MUSICXML",
        storage_path=xml_relative,
        page_number=None,
        content_type="application/vnd.recordare.musicxml+xml",
        size_bytes=storage.resolve(xml_relative).stat().st_size,
        meta={
            "staffCount": normalized.staff_count,
            "measureCount": normalized.measure_count,
            "parts": normalized.parts,
        },
        version=version,
    )
    callback.file(
        file_type="MIDI",
        storage_path=midi_relative,
        page_number=None,
        content_type="audio/midi",
        size_bytes=storage.resolve(midi_relative).stat().st_size,
        meta={"sourceVersion": version, "tracks": midi.tracks, "notes": midi.notes, "seconds": midi.seconds},
        version=version,
    )

    count = normalized.measure_count
    page_measures = [
        {
            "page": r["page"],
            "firstMeasure": min(r["firstMeasure"], count),
            "lastMeasure": min(r["lastMeasure"], count),
        }
        for r in ctx.page_measures
    ]
    if "measureMap" in extra:  # như pageMeasures: chỉ giữ ô có trong MusicXML
        extra = {**extra, "measureMap": [m for m in extra["measureMap"] if m["measure"] <= count]}
    result_extra = {
        **extra,
        "musicXmlPath": xml_relative,
        "midiPath": midi_relative,
        "musicXmlVersion": version,
        "pageMeasures": page_measures,
        "tempoDefaulted": tempo_defaulted,
    }
    # MusicXML là nguồn đúng nhất cho metadata (đặc tả mục 2.4): ghi đè các giá trị rút tạm từ kern
    metadata = {
        **score_metadata,
        "measureCount": normalized.measure_count,
        "staffCount": normalized.staff_count,
        "tempoBpm": normalized.tempo_bpm,
    }
    if normalized.key_signature:
        metadata["keySignature"] = normalized.key_signature
    if normalized.time_signature:
        metadata["timeSignature"] = normalized.time_signature
    return result_extra, metadata


def _finish(
    ctx: JobContext,
    total_pages: int,
    kept_pages: int,
    stop_after: str,
    extra: dict,
    score_metadata: dict,
) -> None:
    options = ctx.job.options
    for page in ctx.text_above_pages:
        ctx.warnings.append(messages.text_above_message(page))
    # Câu "đã tự sửa" sinh ở bước nhận diện từng trang (8va) cũng chuyển sang danh sách tự sửa (OMR-14)
    fixes = [*ctx.fixes, *(w for w in ctx.warnings if messages.fix_item(w)["code"] is not None)]
    warnings = [w for w in ctx.warnings if messages.fix_item(w)["code"] is None]
    result_data = {
        "pageCount": kept_pages,
        "sourcePageCount": total_pages,
        "warnings": warnings,
        "warningItems": messages.warning_items(warnings),
        "autoFixes": messages.fix_items(fixes),
        "textAbove": [{"page": p} for p in ctx.text_above_pages],
        "preprocess": options.preprocess,
        "binarize": options.binarize,
        **extra,
    }
    if stop_after != STEP_EXPORT:  # chạy đủ pipeline thì không phải "dừng sớm"; web dựa vào khóa này để báo
        result_data["stoppedAfter"] = stop_after
    ctx.callback.complete(result_data, {"pageCount": kept_pages, **score_metadata})


# ====================================================================== ghi file


def _clear_extra_pages(score_id: str, keep: int) -> None:
    """Xóa ``page-NNN.png`` có số lớn hơn ``keep`` (trang thừa của lần chạy trước khi lần này ít trang hơn)."""
    pages_dir = storage.resolve(f"scores/{score_id}/pages")
    if not pages_dir.is_dir():
        return
    for entry in pages_dir.iterdir():
        if not (entry.is_file() and entry.name.startswith("page-") and entry.suffix == ".png"):
            continue
        digits = entry.stem[len("page-"):]
        if digits.isdigit() and int(digits) > keep:
            try:
                entry.unlink()
            except OSError as exc:
                log.warning("Không xóa được %s: %s", entry, exc)


def _clear_dir(score_id: str, name: str, suffixes: tuple[str, ...]) -> None:
    """Xóa file (đúng đuôi) do lần chạy trước để lại trong ``scores/{scoreId}/{name}/``."""
    folder = storage.resolve(f"scores/{score_id}/{name}")
    if not folder.is_dir():
        return
    for entry in folder.iterdir():
        if entry.is_file() and entry.suffix in suffixes:
            try:
                entry.unlink()
            except OSError as exc:
                log.warning("Không xóa được %s: %s", entry, exc)


def _clear_old_kern_pages(score_id: str) -> None:
    """Xóa các ``kern/page-*.krn`` của lần chạy trước; ``merged.krn`` cũ giữ lại tới khi bản mới được ghi đè."""
    kern_dir = storage.resolve(f"scores/{score_id}/kern")
    if not kern_dir.is_dir():
        return
    for entry in kern_dir.iterdir():
        if entry.is_file() and entry.name.startswith("page-") and entry.suffix == ".krn":
            try:
                entry.unlink()
            except OSError as exc:
                log.warning("Không xóa được %s: %s", entry, exc)


def _save_text(relative: str, text: str) -> str:
    """Ghi file văn bản UTF-8 vào storage (ghi file tạm rồi đổi tên) và trả đường dẫn tương đối."""
    target = storage.resolve(relative)
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name(target.name + ".tmp")
    temp.write_text(text, encoding="utf-8")
    os.replace(temp, target)
    return relative


def _save_png(relative: str, image: np.ndarray) -> tuple[str, int]:
    """Ghi ảnh xám 8-bit ra PNG trong storage (ghi file tạm rồi đổi tên), trả ``(đường_dẫn_tương_đối, byte)``."""
    target = storage.resolve(relative)
    target.parent.mkdir(parents=True, exist_ok=True)
    ok, encoded = cv2.imencode(".png", image, [cv2.IMWRITE_PNG_COMPRESSION, 6])
    if not ok:
        raise RuntimeError("Không mã hóa được PNG")
    temp = target.with_suffix(".png.tmp")
    temp.write_bytes(encoded.tobytes())
    os.replace(temp, target)
    return relative, target.stat().st_size


def _save_page_png(score_id: str, number: int, image: np.ndarray) -> tuple[str, int]:
    """Ghi ảnh trang (xám 8-bit) vào ``scores/{scoreId}/pages/page-NNN.png`` và trả ``(đường_dẫn_tương_đối, byte)``.

    Ghi ra file tạm rồi đổi tên để Java không bao giờ đọc phải file ghi dở. PNG xám 8-bit là đủ: model tự chuyển sang
    RGB khi tiền xử lý.
    """
    return _save_png(f"scores/{score_id}/pages/page-{number:03d}.png", image)
