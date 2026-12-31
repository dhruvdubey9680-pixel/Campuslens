# CampusLens AI — Production Linux container for Cloudflare Containers
# Includes Python 3.12, Flask + Gunicorn, PyMuPDF, Pillow, and Tesseract OCR (eng + hin).
FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=5000 \
    HOST=0.0.0.0

# Install Tesseract OCR (English + Hindi) and minimal runtime libs for Pillow/PyMuPDF.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    tesseract-ocr \
    tesseract-ocr-eng \
    tesseract-ocr-hin \
    libjpeg62-turbo \
    zlib1g \
    libpng16-16 \
    libtiff6 \
    libwebp7 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt ./
RUN pip install --upgrade pip && pip install -r requirements.txt

COPY app.py ./
COPY backend ./backend
COPY frontend ./frontend

# Create temp upload directory owned by non-root user.
RUN useradd --create-home --shell /usr/sbin/nologin appuser \
    && mkdir -p /app/uploads \
    && chown -R appuser:appuser /app

USER appuser

EXPOSE 5000

# Single worker with 4 threads keeps RAM low while supporting streaming NDJSON OCR & Gemma 4 calls.
CMD ["sh", "-c", "exec gunicorn --bind 0.0.0.0:${PORT:-5000} --workers 1 --threads 4 --timeout 180 --access-logfile - --error-logfile - app:app"]
