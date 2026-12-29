"""Document reading and OCR helpers for CampusLens AI.

Uses PyMuPDF for native PDF text extraction and falls back to Tesseract
OCR (via pytesseract) for scanned PDF pages and image notices.
Designed to stay lightweight on 8 GB RAM laptops and handle missing
Tesseract installations gracefully without crashing.
"""

from __future__ import annotations

import io
import os
import re
import shutil
import threading
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

import pymupdf
import pytesseract
from PIL import Image, ImageOps, UnidentifiedImageError

from backend.config import env_int, load_project_env

# Load .env safely (override=False) so standalone CLI runs also see TESSERACT_CMD, OCR_LANG, etc.
load_project_env()

SUPPORTED_PDF_EXTENSIONS = {".pdf"}
SUPPORTED_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}
SUPPORTED_EXTENSIONS = SUPPORTED_PDF_EXTENSIONS | SUPPORTED_IMAGE_EXTENSIONS

DEFAULT_OCR_LANG = os.getenv("OCR_LANG", "eng").strip() or "eng"
MAX_ALLOWED_PDF_PAGES = 25
DEFAULT_MAX_PDF_PAGES = env_int("MAX_PDF_PAGES", 10, 1, MAX_ALLOWED_PDF_PAGES)
MAX_OCR_IMAGE_DIMENSION = env_int("MAX_OCR_IMAGE_DIMENSION", 1800, 800, 3200)
MAX_IMAGE_PIXELS = env_int("MAX_IMAGE_PIXELS", 25_000_000, 1_000_000, 80_000_000)
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
MIN_NATIVE_TEXT_CHARS = 25

COMMON_WINDOWS_TESSERACT_PATHS = [
    r"C:\Program Files\Tesseract-OCR\tesseract.exe",
    r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
]


def _sanitize_exception(exc: Exception) -> str:
    """Strip local Windows/POSIX paths from exception text before returning to clients."""
    text = str(exc or "").strip()
    text = re.sub(r"[A-Za-z]:\\[^\s'\")]+", "[file]", text)
    text = re.sub(r"(?:/[\w.\-]+){2,}", "[file]", text)
    return text[:180] or type(exc).__name__


@dataclass
class PageExtraction:
    """Extraction details for a single PDF page or image."""

    page_number: int
    method: str  # "pymupdf", "ocr", "none"
    char_count: int
    text: str


@dataclass
class ExtractionResult:
    """Structured output returned by document text extraction."""

    filename: str
    file_type: str  # "pdf" or "image"
    text: str
    page_count: int
    processed_pages: int
    ocr_pages: int
    native_text_pages: int
    ocr_used: bool
    truncated: bool = False
    warnings: List[str] = field(default_factory=list)
    pages: List[PageExtraction] = field(default_factory=list)
    error_code: Optional[str] = None
    error_message: Optional[str] = None

    def to_dict(self) -> Dict:
        return asdict(self)


def _candidate_tesseract_paths() -> List[str]:
    """Return candidate Tesseract executable paths in priority order."""
    candidates: List[str] = []

    env_path = os.getenv("TESSERACT_CMD", "").strip().strip('"')
    if env_path:
        candidates.append(env_path)

    which_path = shutil.which("tesseract")
    if which_path:
        candidates.append(which_path)

    local_app_data = os.getenv("LOCALAPPDATA", "")
    if local_app_data:
        candidates.append(os.path.join(local_app_data, "Programs", "Tesseract-OCR", "tesseract.exe"))
        candidates.append(os.path.join(local_app_data, "Tesseract-OCR", "tesseract.exe"))

    candidates.extend(COMMON_WINDOWS_TESSERACT_PATHS)

    # Deduplicate while preserving order
    unique: List[str] = []
    seen = set()
    for path in candidates:
        normalized = os.path.normcase(os.path.abspath(path)) if path else ""
        if path and normalized not in seen:
            seen.add(normalized)
            unique.append(path)
    return unique


def _configure_tesseract() -> Optional[str]:
    """Locate and configure pytesseract.pytesseract.tesseract_cmd if available."""
    for candidate in _candidate_tesseract_paths():
        if os.path.isfile(candidate):
            pytesseract.pytesseract.tesseract_cmd = candidate
            return candidate
    return None


def get_tesseract_setup_steps() -> List[str]:
    """Return concise Windows setup instructions for Tesseract OCR."""
    return [
        "Download the Tesseract Windows installer (UB Mannheim build) from https://github.com/UB-Mannheim/tesseract/wiki",
        "Run the installer and keep the default path: C:\\Program Files\\Tesseract-OCR\\tesseract.exe",
        "Optionally check 'Additional language data' if you also want Hindi OCR (hin).",
        "Either add C:\\Program Files\\Tesseract-OCR to your Windows PATH or set TESSERACT_CMD in your .env file.",
        "Restart your terminal and CampusLens AI after installation.",
    ]


def check_tesseract_status() -> Dict:
    """Check whether Tesseract OCR is installed and callable without crashing."""
    env_override = os.getenv("TESSERACT_CMD", "").strip().strip('"')
    executable = _configure_tesseract()

    if not executable:
        extra = ""
        if env_override:
            extra = f" Configured TESSERACT_CMD path was not found: {env_override}."
        return {
            "available": False,
            "executable": None,
            "version": None,
            "languages": [],
            "default_lang": DEFAULT_OCR_LANG,
            "message": (
                "Tesseract OCR is not installed or could not be found on this computer."
                f"{extra} Text-based PDFs still work, but scanned PDFs and image notices require Tesseract OCR."
            ),
            "setup_steps": get_tesseract_setup_steps(),
        }

    try:
        version = str(pytesseract.get_tesseract_version())
        try:
            languages = sorted(pytesseract.get_languages(config=""))
        except Exception:
            languages = []

        return {
            "available": True,
            "executable": executable,
            "version": version,
            "languages": languages,
            "default_lang": DEFAULT_OCR_LANG,
            "message": f"Tesseract OCR {version} is ready.",
            "setup_steps": [],
        }
    except Exception as exc:
        return {
            "available": False,
            "executable": executable,
            "version": None,
            "languages": [],
            "default_lang": DEFAULT_OCR_LANG,
            "message": f"Tesseract executable was found, but failed to run: {_sanitize_exception(exc)}",
            "setup_steps": get_tesseract_setup_steps(),
        }


def _resolve_ocr_lang(requested_lang: Optional[str], status: Dict) -> Tuple[str, Optional[str]]:
    """Choose a usable OCR language code and return an optional warning."""
    lang = (requested_lang or DEFAULT_OCR_LANG or "eng").strip()
    available_langs = status.get("languages") or []
    if not available_langs:
        return lang, None

    requested_parts = [part.strip() for part in lang.split("+") if part.strip()]
    usable_parts = [part for part in requested_parts if part in available_langs]
    if usable_parts:
        if len(usable_parts) < len(requested_parts):
            missing = ", ".join(p for p in requested_parts if p not in available_langs)
            return "+".join(usable_parts), (
                f"OCR language pack(s) not installed ({missing}); using '{'+'.join(usable_parts)}'."
            )
        return "+".join(usable_parts), None

    if "eng" in available_langs:
        return "eng", f"Requested OCR language '{lang}' is not installed; falling back to 'eng'."

    return available_langs[0], (
        f"Requested OCR language '{lang}' is not installed; falling back to '{available_langs[0]}'."
    )


def _prepare_image_for_ocr(image: Image.Image) -> Image.Image:
    """Convert image to lightweight grayscale and bound its size for low-RAM OCR."""
    # Fix orientation using EXIF data on phone photos if present.
    image = ImageOps.exif_transpose(image)

    # Convert to grayscale to lower RAM use and improve typical notice contrast.
    if image.mode != "L":
        image = image.convert("L")

    width, height = image.size
    largest_side = max(width, height)
    if largest_side > MAX_OCR_IMAGE_DIMENSION:
        scale = MAX_OCR_IMAGE_DIMENSION / float(largest_side)
        new_size = (max(1, int(width * scale)), max(1, int(height * scale)))
        image = image.resize(new_size, Image.Resampling.LANCZOS)

    return image


def _compute_pdf_render_matrix(page: pymupdf.Page) -> pymupdf.Matrix:
    """Compute a safe render scale so huge scanned pages do not exhaust 8 GB RAM."""
    rect = page.rect
    largest_side = max(rect.width, rect.height, 1.0)
    # Normal A4 (~842 pt tall) gets ~2.0x scale (~1684 px).
    # Huge slide/image PDFs (~4200 pt wide) are scaled down to ~1800 px max side.
    scale = min(2.0, MAX_OCR_IMAGE_DIMENSION / float(largest_side))
    scale = max(0.3, scale)
    return pymupdf.Matrix(scale, scale)


def _run_ocr_on_image(image: Image.Image, lang: str) -> str:
    """Run Tesseract OCR on a PIL Image with gentle document defaults."""
    prepared = _prepare_image_for_ocr(image)
    try:
        return pytesseract.image_to_string(
            prepared,
            lang=lang,
            config="--oem 3 --psm 6",
        ).strip()
    finally:
        if prepared is not image:
            prepared.close()


def _ocr_single_pdf_page(page: pymupdf.Page, lang: str) -> Tuple[str, Optional[str]]:
    """Render one PDF page to bounded grayscale PNG and run Tesseract OCR."""
    pix = None
    image = None
    try:
        matrix = _compute_pdf_render_matrix(page)
        pix = page.get_pixmap(matrix=matrix, colorspace=pymupdf.csGRAY, alpha=False)
        image_bytes = pix.tobytes("png")
        image = Image.open(io.BytesIO(image_bytes))
        return _run_ocr_on_image(image, lang), None
    except pytesseract.TesseractNotFoundError:
        raise
    except Exception as exc:
        return "", _sanitize_exception(exc)
    finally:
        if image is not None:
            image.close()
        pix = None


def extract_text_from_pdf(
    file_path: str | Path,
    *,
    ocr_lang: Optional[str] = None,
    max_pages: Optional[int] = None,
    original_filename: Optional[str] = None,
    progress_callback: Optional[Callable[[Dict], None]] = None,
    cancel_event: Optional[threading.Event] = None,
) -> ExtractionResult:
    """Extract text from a PDF using PyMuPDF first and Tesseract OCR for scanned pages."""
    path = Path(file_path)
    display_name = original_filename or path.name
    limit = DEFAULT_MAX_PDF_PAGES if max_pages is None else max(1, min(int(max_pages), MAX_ALLOWED_PDF_PAGES))

    if not path.is_file():
        return ExtractionResult(
            filename=display_name,
            file_type="pdf",
            text="",
            page_count=0,
            processed_pages=0,
            ocr_pages=0,
            native_text_pages=0,
            ocr_used=False,
            error_code="FILE_NOT_FOUND",
            error_message="The PDF file could not be found on disk.",
        )

    try:
        document = pymupdf.open(str(path))
    except Exception as exc:
        return ExtractionResult(
            filename=display_name,
            file_type="pdf",
            text="",
            page_count=0,
            processed_pages=0,
            ocr_pages=0,
            native_text_pages=0,
            ocr_used=False,
            error_code="INVALID_PDF",
            error_message=(
                f"Could not open this PDF file. It may be corrupted or unsupported. ({_sanitize_exception(exc)})"
            ),
        )

    warnings: List[str] = []
    page_results: List[PageExtraction] = []
    combined_chunks: List[str] = []
    ocr_pages = 0
    native_text_pages = 0
    skipped_ocr_pages: List[int] = []
    tesseract_status: Optional[Dict] = None
    active_lang = ocr_lang or DEFAULT_OCR_LANG
    lang_warning_added = False

    try:
        if document.is_encrypted:
            # Try empty password for owner-protected PDFs; fail cleanly otherwise.
            if not document.authenticate(""):
                return ExtractionResult(
                    filename=display_name,
                    file_type="pdf",
                    text="",
                    page_count=len(document),
                    processed_pages=0,
                    ocr_pages=0,
                    native_text_pages=0,
                    ocr_used=False,
                    error_code="ENCRYPTED_PDF",
                    error_message="This PDF is password-protected. Please upload an unlocked copy.",
                )

        total_pages = len(document)
        if total_pages == 0:
            return ExtractionResult(
                filename=display_name,
                file_type="pdf",
                text="",
                page_count=0,
                processed_pages=0,
                ocr_pages=0,
                native_text_pages=0,
                ocr_used=False,
                error_code="EMPTY_DOCUMENT",
                error_message="This PDF has zero pages.",
            )

        pages_to_process = min(total_pages, limit)
        truncated = total_pages > pages_to_process
        if truncated:
            warnings.append(
                f"This PDF has {total_pages} pages. Only the first {pages_to_process} pages were processed "
                "to keep memory usage low on your laptop. You can adjust MAX_PDF_PAGES in .env if needed."
            )

        for idx in range(pages_to_process):
            if cancel_event is not None and cancel_event.is_set():
                return ExtractionResult(
                    filename=display_name,
                    file_type="pdf",
                    text="",
                    page_count=total_pages,
                    processed_pages=idx,
                    ocr_pages=ocr_pages,
                    native_text_pages=native_text_pages,
                    ocr_used=ocr_pages > 0,
                    truncated=truncated,
                    warnings=warnings,
                    pages=page_results,
                    error_code="CANCELLED",
                    error_message="Document extraction was cancelled.",
                )
            page = document[idx]
            page_num = idx + 1
            if progress_callback is not None:
                progress_callback(
                    {
                        "page": page_num,
                        "total_pages": pages_to_process,
                        "document_pages": total_pages,
                        "stage": "reading",
                        "message": f"Processing page {page_num} of {pages_to_process}…",
                    }
                )
            native_text = (page.get_text("text") or "").strip()

            if len(native_text) >= MIN_NATIVE_TEXT_CHARS:
                native_text_pages += 1
                page_results.append(
                    PageExtraction(
                        page_number=page_num,
                        method="pymupdf",
                        char_count=len(native_text),
                        text=native_text,
                    )
                )
                combined_chunks.append(f"--- Page {page_num} ---\n{native_text}")
                if progress_callback is not None:
                    progress_callback(
                        {
                            "page": page_num,
                            "total_pages": pages_to_process,
                            "document_pages": total_pages,
                            "method": "pymupdf",
                            "stage": "done_page",
                            "message": f"Page {page_num}/{pages_to_process}: extracted selectable text",
                        }
                    )
                continue

            # Scanned or image-only page: check Tesseract once lazily.
            if tesseract_status is None:
                tesseract_status = check_tesseract_status()
                if tesseract_status["available"]:
                    active_lang, lang_warn = _resolve_ocr_lang(ocr_lang, tesseract_status)
                    if lang_warn and not lang_warning_added:
                        warnings.append(lang_warn)
                        lang_warning_added = True

            if not tesseract_status["available"]:
                if native_text:
                    native_text_pages += 1
                    page_results.append(
                        PageExtraction(
                            page_number=page_num,
                            method="pymupdf",
                            char_count=len(native_text),
                            text=native_text,
                        )
                    )
                    combined_chunks.append(f"--- Page {page_num} ---\n{native_text}")
                else:
                    skipped_ocr_pages.append(page_num)
                    page_results.append(
                        PageExtraction(page_number=page_num, method="none", char_count=0, text="")
                    )
                continue

            if progress_callback is not None:
                progress_callback(
                    {
                        "page": page_num,
                        "total_pages": pages_to_process,
                        "document_pages": total_pages,
                        "method": "ocr",
                        "stage": "ocr",
                        "message": f"Page {page_num}/{pages_to_process}: running Tesseract OCR ({active_lang})…",
                    }
                )
            try:
                ocr_text, ocr_err = _ocr_single_pdf_page(page, active_lang)
            except pytesseract.TesseractNotFoundError:
                tesseract_status["available"] = False
                skipped_ocr_pages.append(page_num)
                page_results.append(
                    PageExtraction(page_number=page_num, method="none", char_count=0, text="")
                )
                continue
            if ocr_err:
                warnings.append(f"OCR failed on page {page_num}: {ocr_err}")

            # Keep native snippet if OCR returned empty but page had tiny native text.
            chosen_text = ocr_text if ocr_text else native_text
            method = "ocr" if ocr_text else ("pymupdf" if native_text else "none")
            if method == "ocr":
                ocr_pages += 1
            elif method == "pymupdf":
                native_text_pages += 1

            page_results.append(
                PageExtraction(
                    page_number=page_num,
                    method=method,
                    char_count=len(chosen_text),
                    text=chosen_text,
                )
            )
            if chosen_text:
                combined_chunks.append(f"--- Page {page_num} ---\n{chosen_text}")

        full_text = "\n\n".join(combined_chunks).strip()

        if skipped_ocr_pages:
            if not full_text:
                return ExtractionResult(
                    filename=display_name,
                    file_type="pdf",
                    text="",
                    page_count=total_pages,
                    processed_pages=pages_to_process,
                    ocr_pages=ocr_pages,
                    native_text_pages=native_text_pages,
                    ocr_used=False,
                    truncated=truncated,
                    warnings=warnings,
                    pages=page_results,
                    error_code="TESSERACT_NOT_INSTALLED",
                    error_message=(
                        "This PDF appears to be scanned (no selectable text found), and Tesseract OCR is "
                        "not installed on this computer. Install Tesseract OCR (see README.md) to read "
                        "scanned PDFs and images, or upload a text-based PDF / paste the notice text."
                    ),
                )
            warnings.append(
                f"OCR was skipped on page(s) {', '.join(map(str, skipped_ocr_pages[:10]))} "
                "because Tesseract OCR is not installed."
            )

        if ocr_pages > 0:
            warnings.append(
                "Some text came from OCR. Please double-check dates, numbers, and names against the original notice."
            )

        if not full_text:
            return ExtractionResult(
                filename=display_name,
                file_type="pdf",
                text="",
                page_count=total_pages,
                processed_pages=pages_to_process,
                ocr_pages=ocr_pages,
                native_text_pages=native_text_pages,
                ocr_used=ocr_pages > 0,
                truncated=truncated,
                warnings=warnings,
                pages=page_results,
                error_code="NO_TEXT_FOUND",
                error_message="No readable text could be extracted from this PDF. Check if the scan is blank or blurry.",
            )

        return ExtractionResult(
            filename=display_name,
            file_type="pdf",
            text=full_text,
            page_count=total_pages,
            processed_pages=pages_to_process,
            ocr_pages=ocr_pages,
            native_text_pages=native_text_pages,
            ocr_used=ocr_pages > 0,
            truncated=truncated,
            warnings=warnings,
            pages=page_results,
        )
    finally:
        document.close()


def extract_text_from_image(
    file_path: str | Path,
    *,
    ocr_lang: Optional[str] = None,
    original_filename: Optional[str] = None,
) -> ExtractionResult:
    """Extract text from an image notice using Tesseract OCR."""
    path = Path(file_path)
    display_name = original_filename or path.name

    if not path.is_file():
        return ExtractionResult(
            filename=display_name,
            file_type="image",
            text="",
            page_count=0,
            processed_pages=0,
            ocr_pages=0,
            native_text_pages=0,
            ocr_used=False,
            error_code="FILE_NOT_FOUND",
            error_message="The image file could not be found on disk.",
        )

    # Validate image before checking OCR so invalid/oversized files report clearly.
    try:
        with Image.open(str(path)) as check_img:
            check_img.verify()
    except Image.DecompressionBombError:
        return ExtractionResult(
            filename=display_name,
            file_type="image",
            text="",
            page_count=0,
            processed_pages=0,
            ocr_pages=0,
            native_text_pages=0,
            ocr_used=False,
            error_code="INVALID_IMAGE",
            error_message=(
                f"This image exceeds the safe resolution limit ({MAX_IMAGE_PIXELS:,} pixels) "
                "for 8 GB RAM laptops. Please resize or compress it and try again."
            ),
        )
    except (UnidentifiedImageError, OSError) as exc:
        return ExtractionResult(
            filename=display_name,
            file_type="image",
            text="",
            page_count=0,
            processed_pages=0,
            ocr_pages=0,
            native_text_pages=0,
            ocr_used=False,
            error_code="INVALID_IMAGE",
            error_message=f"This file is not a valid or readable image. ({_sanitize_exception(exc)})",
        )

    status = check_tesseract_status()
    if not status["available"]:
        return ExtractionResult(
            filename=display_name,
            file_type="image",
            text="",
            page_count=1,
            processed_pages=0,
            ocr_pages=0,
            native_text_pages=0,
            ocr_used=False,
            error_code="TESSERACT_NOT_INSTALLED",
            error_message=(
                "Tesseract OCR is required to read image notices, but it is not installed on this computer. "
                "Follow the Windows installation steps in README.md and restart CampusLens AI."
            ),
        )

    active_lang, lang_warn = _resolve_ocr_lang(ocr_lang, status)
    warnings: List[str] = []
    if lang_warn:
        warnings.append(lang_warn)

    try:
        with Image.open(str(path)) as img:
            ocr_text = _run_ocr_on_image(img, active_lang)
    except pytesseract.TesseractNotFoundError:
        return ExtractionResult(
            filename=display_name,
            file_type="image",
            text="",
            page_count=1,
            processed_pages=0,
            ocr_pages=0,
            native_text_pages=0,
            ocr_used=False,
            error_code="TESSERACT_NOT_INSTALLED",
            error_message=(
                "Tesseract OCR was not found on this computer. Install it using the steps in README.md."
            ),
        )
    except Image.DecompressionBombError:
        return ExtractionResult(
            filename=display_name,
            file_type="image",
            text="",
            page_count=1,
            processed_pages=0,
            ocr_pages=0,
            native_text_pages=0,
            ocr_used=False,
            error_code="INVALID_IMAGE",
            error_message=(
                f"This image exceeds the safe resolution limit ({MAX_IMAGE_PIXELS:,} pixels). "
                "Please resize or compress it and try again."
            ),
        )
    except Exception as exc:
        return ExtractionResult(
            filename=display_name,
            file_type="image",
            text="",
            page_count=1,
            processed_pages=1,
            ocr_pages=0,
            native_text_pages=0,
            ocr_used=False,
            error_code="OCR_ERROR",
            error_message=f"Failed to run OCR on this image: {_sanitize_exception(exc)}",
        )

    if not ocr_text:
        return ExtractionResult(
            filename=display_name,
            file_type="image",
            text="",
            page_count=1,
            processed_pages=1,
            ocr_pages=0,
            native_text_pages=0,
            ocr_used=True,
            warnings=warnings,
            pages=[PageExtraction(page_number=1, method="ocr", char_count=0, text="")],
            error_code="NO_TEXT_FOUND",
            error_message=(
                "OCR ran successfully, but no readable text was detected. Try a sharper, brighter, "
                "well-aligned photo of the notice."
            ),
        )

    warnings.append(
        "This text was extracted via OCR. Please double-check dates, numbers, and names against the original image."
    )
    return ExtractionResult(
        filename=display_name,
        file_type="image",
        text=ocr_text,
        page_count=1,
        processed_pages=1,
        ocr_pages=1,
        native_text_pages=0,
        ocr_used=True,
        warnings=warnings,
        pages=[PageExtraction(page_number=1, method="ocr", char_count=len(ocr_text), text=ocr_text)],
    )


def extract_text_from_file(
    file_path: str | Path,
    *,
    ocr_lang: Optional[str] = None,
    max_pages: Optional[int] = None,
    original_filename: Optional[str] = None,
    progress_callback: Optional[Callable[[Dict], None]] = None,
    cancel_event: Optional[threading.Event] = None,
) -> ExtractionResult:
    """Dispatch PDF or image extraction based on file extension."""
    path = Path(file_path)
    ext = Path(original_filename or path.name).suffix.lower()

    if ext in SUPPORTED_PDF_EXTENSIONS:
        return extract_text_from_pdf(
            path,
            ocr_lang=ocr_lang,
            max_pages=max_pages,
            original_filename=original_filename,
            progress_callback=progress_callback,
            cancel_event=cancel_event,
        )
    if ext in SUPPORTED_IMAGE_EXTENSIONS:
        if progress_callback is not None:
            progress_callback(
                {
                    "page": 1,
                    "total_pages": 1,
                    "document_pages": 1,
                    "method": "ocr",
                    "stage": "ocr",
                    "message": "Running Tesseract OCR on uploaded image…",
                }
            )
        return extract_text_from_image(
            path,
            ocr_lang=ocr_lang,
            original_filename=original_filename,
        )

    return ExtractionResult(
        filename=original_filename or path.name,
        file_type="unknown",
        text="",
        page_count=0,
        processed_pages=0,
        ocr_pages=0,
        native_text_pages=0,
        ocr_used=False,
        error_code="UNSUPPORTED_FILE_TYPE",
        error_message=(
            f"Unsupported file type '{ext or 'none'}'. Upload a PDF or image "
            f"({', '.join(sorted(SUPPORTED_EXTENSIONS))})."
        ),
    )


if __name__ == "__main__":
    sample_path = Path(__file__).resolve().parent.parent / "samples" / "notice.pdf"
    status = check_tesseract_status()
    print("CampusLens AI - OCR Check")
    print("-------------------------")
    print(f"Tesseract available: {status['available']}")
    print(f"Status message: {status['message']}")
    if not status["available"]:
        print("\nWindows Installation Steps:")
        for index, step in enumerate(status["setup_steps"], start=1):
            print(f"  {index}. {step}")

    if sample_path.is_file():
        print(f"\nTesting sample file: {sample_path}")
        result = extract_text_from_pdf(sample_path)
        print(f"Pages: {result.page_count} (processed: {result.processed_pages})")
        print(f"Native text pages: {result.native_text_pages}, OCR pages: {result.ocr_pages}")
        if result.error_message:
            print(f"Error [{result.error_code}]: {result.error_message}")
        elif result.text:
            preview = result.text[:800]
            print("\nExtracted Preview:")
            print(preview)
        for warning in result.warnings:
            print(f"Warning: {warning}")
