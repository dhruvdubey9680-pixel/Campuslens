"""Render CampusLens AI's Flask Jinja2 template into static assets for Cloudflare Workers.

Preserves frontend/templates/index.html and frontend/static/* completely untouched.
Outputs to ./public/ so Cloudflare Workers Static Assets serves the exact same UI.
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

from flask import Flask

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.document_reader import DEFAULT_MAX_PDF_PAGES, MAX_ALLOWED_PDF_PAGES, SUPPORTED_EXTENSIONS  # noqa: E402
from backend.config import env_int  # noqa: E402

PUBLIC_DIR = ROOT / "public"
STATIC_OUT = PUBLIC_DIR / "static"


def main() -> None:
    if PUBLIC_DIR.exists():
        shutil.rmtree(PUBLIC_DIR)
    STATIC_OUT.mkdir(parents=True, exist_ok=True)

    # Copy CSS, JS, and any other static assets verbatim.
    src_static = ROOT / "frontend" / "static"
    for item in src_static.iterdir():
        if item.is_file():
            shutil.copy2(item, STATIC_OUT / item.name)

    # Render index.html through Jinja2 so all url_for() and data-* expressions match Flask identically.
    render_app = Flask(
        __name__,
        template_folder=str(ROOT / "frontend" / "templates"),
        static_folder=str(src_static),
    )
    max_upload_mb = env_int("MAX_UPLOAD_MB", 16, 1, 50)
    with render_app.test_request_context("/"):
        from flask import render_template

        html = render_template(
            "index.html",
            max_upload_mb=max_upload_mb,
            max_pdf_pages=DEFAULT_MAX_PDF_PAGES,
            max_allowed_pages=MAX_ALLOWED_PDF_PAGES,
            supported_extensions=sorted(SUPPORTED_EXTENSIONS),
        )

    (PUBLIC_DIR / "index.html").write_text(html, encoding="utf-8")

    headers_content = (
        "/*\n"
        "  X-Content-Type-Options: nosniff\n"
        "  X-Frame-Options: DENY\n"
        "  Referrer-Policy: no-referrer\n"
        "  Content-Security-Policy: default-src 'self'; "
        "script-src 'self' https://cdn.jsdelivr.net; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "img-src 'self' data:; "
        "connect-src 'self'; "
        "object-src 'none'; "
        "base-uri 'self'; "
        "frame-ancestors 'none'\n"
    )
    (PUBLIC_DIR / "_headers").write_text(headers_content, encoding="utf-8")

    print(f"Built Cloudflare static assets in {PUBLIC_DIR}")
    for path in sorted(PUBLIC_DIR.rglob("*")):
        if path.is_file():
            print(f"  - {path.relative_to(ROOT)} ({path.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
