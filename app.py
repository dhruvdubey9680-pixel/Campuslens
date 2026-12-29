"""CampusLens AI — Flask backend server.

Serves the responsive frontend and provides secure JSON APIs for:
- Health / OCR / Gemma 4 configuration status (/api/health)
- Document text extraction with PyMuPDF + Tesseract OCR (/api/extract)
- Single notice explanation & structured breakdown via Gemma 4 (/api/analyze)
- Multi-notice conflict comparison via Gemma 4 (/api/compare)
"""

from __future__ import annotations

import json
import os
import re
import threading
import uuid
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from flask import Flask, Response, jsonify, render_template, request, stream_with_context
from werkzeug.datastructures import FileStorage
from werkzeug.exceptions import HTTPException, RequestEntityTooLarge
from werkzeug.utils import secure_filename

# Shared config loads .env safely (override=False) before importing backend modules.
BASE_DIR = Path(__file__).resolve().parent
from backend.config import env_int, load_project_env  # noqa: E402

load_project_env()

from backend.ai_service import (  # noqa: E402
    AIServiceError,
    SUPPORTED_LANGUAGES,
    analyze_notice,
    compare_notices,
    get_configured_model,
    is_api_key_configured,
)
from backend.demo_data import get_demo_bundle  # noqa: E402
from backend.document_reader import (  # noqa: E402
    DEFAULT_MAX_PDF_PAGES,
    DEFAULT_OCR_LANG,
    MAX_ALLOWED_PDF_PAGES,
    SUPPORTED_EXTENSIONS,
    ExtractionResult,
    check_tesseract_status,
    extract_text_from_file,
    get_tesseract_setup_steps,
)

UPLOAD_DIR = BASE_DIR / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

MAX_UPLOAD_MB = env_int("MAX_UPLOAD_MB", 16, 1, 50)
MAX_COMPARE_NOTICES = 4

CONTENT_SECURITY_POLICY = (
    "default-src 'self'; "
    "script-src 'self' https://cdn.jsdelivr.net; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; "
    "img-src 'self' data:; "
    "connect-src 'self'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "frame-ancestors 'none'"
)

app = Flask(
    __name__,
    template_folder=str(BASE_DIR / "frontend" / "templates"),
    static_folder=str(BASE_DIR / "frontend" / "static"),
)
app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_MB * 1024 * 1024
app.config["JSON_SORT_KEYS"] = False


@app.after_request
def add_security_headers(response: Response) -> Response:
    """Apply security headers including CSP and avoid caching sensitive API responses."""
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Content-Security-Policy"] = CONTENT_SECURITY_POLICY
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def _error_response(
    message: str,
    *,
    code: str = "BAD_REQUEST",
    status: int = 400,
    extra: Optional[Dict] = None,
):
    """Build a consistent JSON error response payload."""
    payload: Dict = {"ok": False, "code": code, "error": message}
    if extra:
        payload.update(extra)
    return jsonify(payload), status


def _parse_max_pages(raw_value: Optional[str]) -> int:
    """Parse and clamp requested PDF page limit."""
    if not raw_value:
        return DEFAULT_MAX_PDF_PAGES
    try:
        parsed = int(raw_value)
    except (TypeError, ValueError):
        return DEFAULT_MAX_PDF_PAGES
    return max(1, min(parsed, MAX_ALLOWED_PDF_PAGES))


def _parse_language(raw_value: Optional[str]) -> str:
    """Normalize explanation output language to 'en', 'hi', or 'both'."""
    lang = (raw_value or "both").strip().lower()
    return lang if lang in SUPPORTED_LANGUAGES else "both"


def _parse_ocr_lang(raw_value: Optional[str]) -> str:
    """Allow only safe Tesseract language tokens such as 'eng' or 'eng+hin'."""
    candidate = (raw_value or DEFAULT_OCR_LANG or "eng").strip()
    if re.fullmatch(r"[A-Za-z0-9_+]{1,20}", candidate):
        return candidate
    return DEFAULT_OCR_LANG or "eng"


def _matches_file_signature(file_path: Path, ext: str) -> bool:
    """Check magic bytes to ensure uploaded file content matches its extension."""
    try:
        with open(file_path, "rb") as handle:
            head = handle.read(1024)
    except OSError:
        return False

    if not head:
        return False
    if ext == ".pdf":
        # Allow rare PDFs with minor leading preamble bytes before %PDF-.
        return b"%PDF-" in head
    if ext == ".png":
        return head.startswith(b"\x89PNG\r\n\x1a\n")
    if ext in (".jpg", ".jpeg"):
        return head.startswith(b"\xff\xd8\xff")
    if ext == ".webp":
        return len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP"
    if ext == ".bmp":
        return head.startswith(b"BM")
    if ext in (".tif", ".tiff"):
        return head.startswith((b"II*\x00", b"MM\x00*"))
    return False


def _validate_and_save_upload(file_obj: Optional[FileStorage]) -> Tuple[Optional[Path], Optional[str], Optional[Tuple]]:
    """Validate uploaded file extension, size, and magic bytes; save to a temp UUID path."""
    if file_obj is None or not file_obj.filename:
        return None, None, _error_response("Please select a PDF or image file to upload.", code="NO_FILE", status=400)

    # Read extension from basename before secure_filename so non-ASCII names (e.g. Hindi) keep their extension.
    raw_basename = os.path.basename(file_obj.filename.replace("\\", "/")).strip()
    ext = Path(raw_basename).suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        allowed = ", ".join(sorted(SUPPORTED_EXTENSIONS))
        return (
            None,
            None,
            _error_response(
                f"Unsupported file type '{ext or 'unknown'}'. Allowed formats: {allowed}.",
                code="UNSUPPORTED_FILE_TYPE",
                status=400,
            ),
        )

    safe_name = secure_filename(raw_basename)
    if not safe_name or not Path(safe_name).suffix:
        safe_name = f"notice{ext}"

    temp_name = f"{uuid.uuid4().hex}{ext}"
    temp_path = UPLOAD_DIR / temp_name
    try:
        UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        file_obj.save(str(temp_path))
        if temp_path.stat().st_size == 0:
            temp_path.unlink(missing_ok=True)
            return None, None, _error_response("The uploaded file is empty (0 bytes).", code="EMPTY_FILE", status=400)
        if not _matches_file_signature(temp_path, ext):
            temp_path.unlink(missing_ok=True)
            return (
                None,
                None,
                _error_response(
                    f"The file content does not match the '{ext}' format. Please upload a valid PDF or image.",
                    code="INVALID_FILE_SIGNATURE",
                    status=422,
                ),
            )
    except Exception:
        temp_path.unlink(missing_ok=True)
        return None, None, _error_response("Could not save the uploaded file temporarily.", code="UPLOAD_ERROR", status=500)

    return temp_path, safe_name, None


def _extraction_error_response(result: ExtractionResult):
    """Map an ExtractionResult failure into a friendly HTTP JSON response."""
    status = 503 if result.error_code == "TESSERACT_NOT_INSTALLED" else 422
    extra = {
        "filename": result.filename,
        "page_count": result.page_count,
        "warnings": result.warnings,
    }
    if result.error_code == "TESSERACT_NOT_INSTALLED":
        extra["setup_steps"] = get_tesseract_setup_steps()
        extra["tesseract_available"] = False
    return _error_response(
        result.error_message or "Could not extract text from this document.",
        code=result.error_code or "EXTRACTION_FAILED",
        status=status,
        extra=extra,
    )


@app.errorhandler(RequestEntityTooLarge)
def handle_file_too_large(_exc: RequestEntityTooLarge):
    return _error_response(
        f"File is too large. Maximum allowed upload size is {MAX_UPLOAD_MB} MB.",
        code="FILE_TOO_LARGE",
        status=413,
    )


@app.errorhandler(404)
def handle_not_found(_exc):
    if request.path.startswith("/api/"):
        return _error_response("API endpoint not found.", code="NOT_FOUND", status=404)
    return render_template(
        "index.html",
        max_upload_mb=MAX_UPLOAD_MB,
        max_pdf_pages=DEFAULT_MAX_PDF_PAGES,
        max_allowed_pages=MAX_ALLOWED_PDF_PAGES,
        supported_extensions=sorted(SUPPORTED_EXTENSIONS),
    ), 404


@app.errorhandler(405)
def handle_method_not_allowed(_exc):
    return _error_response("HTTP method not allowed for this endpoint.", code="METHOD_NOT_ALLOWED", status=405)


@app.errorhandler(Exception)
def handle_unexpected_error(exc: Exception):
    if isinstance(exc, HTTPException):
        return _error_response(exc.description or "Request error.", code="HTTP_ERROR", status=exc.code or 500)
    app.logger.exception("Unhandled server error: %s", type(exc).__name__)
    return _error_response(
        "An unexpected server error occurred. Please check the server terminal and try again.",
        code="INTERNAL_SERVER_ERROR",
        status=500,
    )


@app.route("/", methods=["GET"])
def index():
    """Render the main CampusLens AI web application."""
    return render_template(
        "index.html",
        max_upload_mb=MAX_UPLOAD_MB,
        max_pdf_pages=DEFAULT_MAX_PDF_PAGES,
        max_allowed_pages=MAX_ALLOWED_PDF_PAGES,
        supported_extensions=sorted(SUPPORTED_EXTENSIONS),
    )


@app.route("/api/health", methods=["GET"])
def api_health():
    """Report server, Tesseract OCR, and Gemma 4 readiness without exposing secrets."""
    tesseract = check_tesseract_status()
    model_error = None
    try:
        model_name = get_configured_model()
    except AIServiceError as exc:
        model_name = "invalid"
        model_error = exc.message

    key_ready = is_api_key_configured()
    return jsonify(
        {
            "ok": True,
            "app": "CampusLens AI",
            "model": model_name,
            "model_error": model_error,
            "api_key_configured": key_ready,
            "tesseract": tesseract,
            "limits": {
                "max_upload_mb": MAX_UPLOAD_MB,
                "default_max_pdf_pages": DEFAULT_MAX_PDF_PAGES,
                "max_allowed_pdf_pages": MAX_ALLOWED_PDF_PAGES,
                "max_compare_notices": MAX_COMPARE_NOTICES,
                "default_ocr_lang": DEFAULT_OCR_LANG,
                "supported_extensions": sorted(SUPPORTED_EXTENSIONS),
            },
        }
    )


@app.route("/api/demo", methods=["GET"])
def api_demo():
    """Return clearly labeled predefined DEMO DATA for offline / fallback exploration."""
    return jsonify({"ok": True, **get_demo_bundle()})


@app.route("/api/extract/stream", methods=["POST"])
def api_extract_stream():
    """Extract text from one PDF/image while streaming page-by-page progress as NDJSON."""
    file_obj = request.files.get("file")
    temp_path, safe_name, err_resp = _validate_and_save_upload(file_obj)
    if err_resp is not None:
        return err_resp

    ocr_lang = _parse_ocr_lang(request.form.get("ocr_lang"))
    max_pages = _parse_max_pages(request.form.get("max_pages"))

    def generate():
        import queue

        events: "queue.Queue[Optional[Dict]]" = queue.Queue()
        cancel_event = threading.Event()

        def on_progress(info: Dict) -> None:
            if not cancel_event.is_set():
                events.put({"type": "progress", **info})

        def worker() -> None:
            try:
                result = extract_text_from_file(
                    temp_path,
                    ocr_lang=ocr_lang,
                    max_pages=max_pages,
                    original_filename=safe_name,
                    progress_callback=on_progress,
                    cancel_event=cancel_event,
                )
                if cancel_event.is_set():
                    return
                if result.error_code:
                    payload: Dict = {
                        "type": "error",
                        "ok": False,
                        "code": result.error_code,
                        "error": result.error_message or "Could not extract text from this document.",
                        "filename": result.filename,
                        "page_count": result.page_count,
                        "warnings": result.warnings,
                    }
                    if result.error_code == "TESSERACT_NOT_INSTALLED":
                        payload["setup_steps"] = get_tesseract_setup_steps()
                        payload["tesseract_available"] = False
                    events.put(payload)
                else:
                    events.put({"type": "result", "ok": True, "extraction": result.to_dict()})
            except Exception:
                if not cancel_event.is_set():
                    events.put(
                        {
                            "type": "error",
                            "ok": False,
                            "code": "EXTRACTION_FAILED",
                            "error": "An unexpected error occurred while reading this document.",
                        }
                    )
            finally:
                if temp_path is not None:
                    temp_path.unlink(missing_ok=True)
                events.put(None)

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()

        try:
            while True:
                item = events.get()
                if item is None:
                    break
                yield json.dumps(item) + "\n"
        finally:
            cancel_event.set()

    return Response(
        stream_with_context(generate()),
        mimetype="application/x-ndjson",
        headers={"X-Accel-Buffering": "no"},
    )


@app.route("/api/extract", methods=["POST"])
def api_extract():
    """Extract readable text from a single uploaded PDF or image."""
    file_obj = request.files.get("file")
    temp_path, safe_name, err_resp = _validate_and_save_upload(file_obj)
    if err_resp is not None:
        return err_resp

    ocr_lang = _parse_ocr_lang(request.form.get("ocr_lang"))
    max_pages = _parse_max_pages(request.form.get("max_pages"))

    try:
        result = extract_text_from_file(
            temp_path,
            ocr_lang=ocr_lang,
            max_pages=max_pages,
            original_filename=safe_name,
        )
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)

    if result.error_code:
        return _extraction_error_response(result)

    return jsonify({"ok": True, "extraction": result.to_dict()})


@app.route("/api/analyze", methods=["POST"])
def api_analyze():
    """Analyze a single notice from an uploaded file or pasted text using Gemma 4."""
    extraction_dict: Optional[Dict] = None
    extraction_warnings: List[str] = []

    if request.is_json:
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return _error_response("Request JSON body must be an object.", code="INVALID_PAYLOAD", status=400)
        notice_text = str(body.get("text") or "").strip()
        language = _parse_language(body.get("language"))
        title = str(body.get("title") or "Pasted Notice").strip() or "Pasted Notice"
        raw_warnings = body.get("extraction_warnings")
        if isinstance(raw_warnings, list):
            extraction_warnings = [str(w) for w in raw_warnings if str(w).strip()]
    else:
        language = _parse_language(request.form.get("language"))
        title = str(request.form.get("title") or "").strip()
        file_obj = request.files.get("file")

        if file_obj and file_obj.filename:
            temp_path, safe_name, err_resp = _validate_and_save_upload(file_obj)
            if err_resp is not None:
                return err_resp

            ocr_lang = _parse_ocr_lang(request.form.get("ocr_lang"))
            max_pages = _parse_max_pages(request.form.get("max_pages"))
            try:
                result = extract_text_from_file(
                    temp_path,
                    ocr_lang=ocr_lang,
                    max_pages=max_pages,
                    original_filename=safe_name,
                )
            finally:
                if temp_path is not None:
                    temp_path.unlink(missing_ok=True)

            if result.error_code:
                return _extraction_error_response(result)

            extraction_dict = result.to_dict()
            extraction_warnings = result.warnings
            notice_text = result.text
            title = title or result.filename
        else:
            notice_text = str(request.form.get("text") or "").strip()
            title = title or "Pasted Notice"

    if len(notice_text) < 15:
        return _error_response(
            "Please upload a readable PDF/image or paste at least a short university notice (15+ characters).",
            code="EMPTY_NOTICE_TEXT",
            status=400,
        )

    if extraction_dict is None:
        extraction_dict = {
            "filename": title,
            "file_type": "text",
            "text": notice_text,
            "page_count": 1,
            "processed_pages": 1,
            "ocr_pages": 0,
            "native_text_pages": 0,
            "ocr_used": False,
            "truncated": False,
            "warnings": extraction_warnings,
            "pages": [],
        }

    try:
        analysis = analyze_notice(
            notice_text,
            language=language,
            notice_title=title,
            extraction_warnings=extraction_warnings,
        )
    except AIServiceError as exc:
        return _error_response(
            exc.message,
            code=exc.code,
            status=exc.http_status,
            extra={
                "retryable": exc.retryable,
                "attempts": exc.attempts,
                "extraction": extraction_dict,
            },
        )

    return jsonify({"ok": True, "extraction": extraction_dict, "analysis": analysis})


@app.route("/api/compare", methods=["POST"])
def api_compare():
    """Compare 2 to 4 notices (uploaded files, pasted texts, or a mix) using Gemma 4."""
    notices_for_ai: List[Dict[str, str]] = []
    sources: List[Dict] = []
    temp_paths: List[Path] = []
    combined_warnings: List[str] = []

    if request.is_json:
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return _error_response("Request JSON body must be an object.", code="INVALID_PAYLOAD", status=400)
        language = _parse_language(body.get("language"))
        raw_notices = body.get("notices") or []
        if not isinstance(raw_notices, list):
            return _error_response("Invalid notices payload.", code="INVALID_PAYLOAD", status=400)

        for idx, item in enumerate(raw_notices, start=1):
            if not isinstance(item, dict):
                continue
            text = str(item.get("text") or "").strip()
            if not text:
                continue
            title = str(item.get("title") or f"Notice {idx}").strip() or f"Notice {idx}"
            notices_for_ai.append({"title": title, "text": text})
            sources.append(
                {
                    "title": title,
                    "file_type": "text",
                    "char_count": len(text),
                    "ocr_used": False,
                    "warnings": [],
                }
            )
    else:
        language = _parse_language(request.form.get("language"))
        ocr_lang = _parse_ocr_lang(request.form.get("ocr_lang"))
        max_pages = _parse_max_pages(request.form.get("max_pages"))
        uploaded_files = [f for f in request.files.getlist("files") if f and f.filename]

        raw_texts_json = (request.form.get("pasted_notices") or "").strip()
        pasted_items: List[Dict] = []
        if raw_texts_json:
            try:
                parsed_pasted = json.loads(raw_texts_json)
                if isinstance(parsed_pasted, list):
                    pasted_items = parsed_pasted
            except json.JSONDecodeError:
                return _error_response("Could not read pasted notice entries.", code="INVALID_PAYLOAD", status=400)

        total_count = len(uploaded_files) + sum(
            1 for item in pasted_items if isinstance(item, dict) and str(item.get("text") or "").strip()
        )
        if total_count > MAX_COMPARE_NOTICES:
            return _error_response(
                f"Please compare at most {MAX_COMPARE_NOTICES} notices at a time.",
                code="TOO_MANY_NOTICES",
                status=400,
            )

        try:
            for file_obj in uploaded_files:
                temp_path, safe_name, err_resp = _validate_and_save_upload(file_obj)
                if err_resp is not None:
                    return err_resp
                temp_paths.append(temp_path)

                result = extract_text_from_file(
                    temp_path,
                    ocr_lang=ocr_lang,
                    max_pages=max_pages,
                    original_filename=safe_name,
                )
                if result.error_code:
                    return _extraction_error_response(result)

                notices_for_ai.append({"title": result.filename, "text": result.text})
                sources.append(
                    {
                        "title": result.filename,
                        "file_type": result.file_type,
                        "page_count": result.page_count,
                        "processed_pages": result.processed_pages,
                        "char_count": len(result.text),
                        "ocr_used": result.ocr_used,
                        "warnings": result.warnings,
                    }
                )
                for w in result.warnings:
                    combined_warnings.append(f"[{result.filename}] {w}")
        finally:
            for path in temp_paths:
                path.unlink(missing_ok=True)

        for idx, item in enumerate(pasted_items, start=1):
            if not isinstance(item, dict):
                continue
            text = str(item.get("text") or "").strip()
            if not text:
                continue
            title = str(item.get("title") or f"Pasted Notice {idx}").strip() or f"Pasted Notice {idx}"
            notices_for_ai.append({"title": title, "text": text})
            sources.append(
                {
                    "title": title,
                    "file_type": "text",
                    "char_count": len(text),
                    "ocr_used": False,
                    "warnings": [],
                }
            )

    if len(notices_for_ai) < 2:
        return _error_response(
            "Please provide at least 2 readable notices (files and/or pasted text) to compare.",
            code="NOT_ENOUGH_NOTICES",
            status=400,
        )
    if len(notices_for_ai) > MAX_COMPARE_NOTICES:
        return _error_response(
            f"Please compare at most {MAX_COMPARE_NOTICES} notices at a time.",
            code="TOO_MANY_NOTICES",
            status=400,
        )

    try:
        comparison = compare_notices(notices_for_ai, language=language)
    except AIServiceError as exc:
        return _error_response(
            exc.message,
            code=exc.code,
            status=exc.http_status,
            extra={"retryable": exc.retryable, "attempts": exc.attempts, "sources": sources},
        )

    for warning in combined_warnings:
        if warning not in comparison["missing_or_uncertain"]:
            comparison["missing_or_uncertain"].append(warning)

    return jsonify({"ok": True, "sources": sources, "comparison": comparison})


if __name__ == "__main__":
    host = os.getenv("HOST", "127.0.0.1")
    port = env_int("PORT", 5000, 1, 65535)
    debug_mode = os.getenv("FLASK_DEBUG", "0").strip() == "1"

    tesseract_info = check_tesseract_status()
    print("========================================")
    print(" CampusLens AI Server Starting")
    print("========================================")
    print(f" URL: http://{host}:{port}")
    try:
        print(f" AI Model: {get_configured_model()} (Gemma 4 only)")
    except AIServiceError as err:
        print(f" AI Model Error: {err.message}")
    print(f" GEMINI_API_KEY configured: {is_api_key_configured()}")
    print(f" Tesseract OCR available: {tesseract_info['available']}")
    if not tesseract_info["available"]:
        print(" Note: Text PDFs & pasted text work. See README.md for Windows Tesseract setup.")
    print("========================================")

    app.run(host=host, port=port, debug=debug_mode, use_reloader=debug_mode, threaded=True)
