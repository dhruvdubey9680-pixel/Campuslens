# CampusLens AI

**CampusLens AI** helps students understand university notices using OCR and Gemma 4 AI. Built with **Flask**, **PyMuPDF**, **Tesseract OCR**, and **Google Gemma 4** (`gemma-4-26b-a4b-it`).

---

## Live Demo

- **Live Demo (Render):** [https://campuslens-qzyy.onrender.com](https://campuslens-qzyy.onrender.com)
- **GitHub Repository:** [https://github.com/dhruvdubey9680-pixel/Campuslens](https://github.com/dhruvdubey9680-pixel/Campuslens)

**Supported Features:**
- PDF and Image Upload
- Tesseract OCR (English and Hindi)
- Gemma 4 AI Analysis
- English and Hindi Explanations
- Notice Comparison
- Smart Search
- Demo Mode

> **Note:** The live demo is hosted on **Render's Free tier**, so the service may sleep after a period of inactivity. Please allow a brief moment for it to wake up on the first request.

---

## Problem Statement

University announcements, exam schedules, registration deadlines, scholarship circulars, eligibility rules, and document lists are scattered across PDFs, WhatsApp photos, and scanned notices written in dense formal language. Students frequently miss deadlines, bring incomplete documents, or act on outdated circulars.

## Solution

Upload a PDF or photo notice (or paste text directly) and CampusLens AI converts it into a structured, verifiable action plan with:
- Simple **English** and **Hindi** explanations (bilingual or single-language)
- Announcement date, fees, contact/portal details, and source document label
- Important dates and deadlines (with verbatim source quotes)
- Eligibility criteria, required documents, and step-by-step application instructions
- **"What happens if you miss the deadline?"** warning box
- Interactive student action checklist with live completion progress
- **Multi-notice comparison (2–4 notices)** to detect conflicting deadlines, fees, rules, and venues
- Explicit **Warnings**, **Not Mentioned** labels, **Source Citations**, and **AI Interpretation Notes**

---

## Features

| Feature | What it does |
| --- | --- |
| **Analyze Notice** | Upload PDF/image (with live page-by-page extraction progress) or paste text; extract text only or analyze with Gemma 4 |
| **Compare Notices** | Upload or paste 2–4 notices to highlight conflicts, cite exact source claims, and warn against assuming a newer date automatically overrides an older circular |
| **Smart Search** | Instant search across session notices by keyword, date, fee, document, category, and source (`LIVE GEMMA 4` vs `DEMO DATA`) |
| **Session History** | Tab-scoped browser `sessionStorage` history (cleared automatically when the tab closes — uploaded files are never saved permanently) |
| **Demo Mode (`DEMO DATA`)** | Predefined realistic university notices and conflict comparisons clearly stamped `DEMO DATA` — never disguised as live AI output |
| **Export** | Copy Summary, Download `.TXT`, Download `.JSON`, and Print / Save as PDF with source metadata and timestamp |
| **Graceful Reliability** | Detects missing Tesseract OCR without crashing, enforces upload limits, retries transient HTTP `503`/`429` errors safely, and offers Demo Mode when live AI is unavailable |

---

## Technology Stack

- **Frontend:** HTML5, CSS3, Vanilla JavaScript (zero Node build step, zero heavy frameworks)
- **Backend:** Python, Flask, REST API (`python-dotenv` for secrets)
- **AI Model:** **Google Gemma 4 ONLY** (`gemma-4-26b-a4b-it`) via the official `google-genai` SDK
- **Document Processing:** PyMuPDF (`pymupdf`), Tesseract OCR, `pytesseract`, Pillow
- **Hardware Target:** Windows, 8 GB RAM, Intel integrated graphics (lightweight grayscale OCR & capped page rendering)

---

## Folder Structure

```text
CampusLens/
├── app.py                     # Flask backend server, REST API routes & streaming OCR endpoint
├── backend/
│   ├── __init__.py
│   ├── ai_service.py          # Gemma 4 client, retries, strict JSON parsing, citations & comparisons
│   ├── document_reader.py     # PyMuPDF text extraction, grayscale OCR scaling & progress callbacks
│   └── demo_data.py           # Explicitly labeled DEMO DATA notices & conflict comparison
├── frontend/
│   ├── templates/index.html   # Responsive multi-tab UI (Analyze, Compare, Search, History)
│   └── static/
│       ├── style.css          # Navy & blue university platform design system + print stylesheet
│       └── app.js             # Safe DOM rendering, streaming progress, search, history & exports
├── tests/
│   └── test_app.py            # Automated unittest suite (syntax, routes, OCR, mocks, security)
├── samples/notice.pdf         # Existing scanned PDF sample (41 image-only pages)
├── uploads/                   # Temporary upload folder (auto-cleaned immediately; gitignored)
├── .env                       # Private GEMINI_API_KEY (never committed to GitHub)
├── .env.example               # Safe template showing configurable environment variables
├── .gitignore                 # Excludes .env, .env.*, uploads/*, .venv/, and caches
├── requirements.txt           # Minimal runtime Python dependencies
├── README.md                  # This documentation
└── HACKATHON_GUIDE.md         # Pitch script, architecture, Q&A & live demo plan
```

---

## Installation Instructions (Windows PowerShell)

1. Open PowerShell inside the `CampusLens` folder:
   ```powershell
   cd C:\Users\Admin\OneDrive\Desktop\CampusLens
   ```
2. Create (if needed) and activate your virtual environment:
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   ```
3. Install Python dependencies:
   ```powershell
   pip install -r requirements.txt
   ```

---

## Environment Configuration & API Key Setup

1. Copy `.env.example` to `.env` (skip if `.env` already exists):
   ```powershell
   Copy-Item .env.example .env
   ```
2. Get a Google AI Studio API key from https://aistudio.google.com/apikey.
3. Open `.env` locally and set:
   ```env
   GEMINI_API_KEY=your_actual_api_key_here
   GEMMA_MODEL=gemma-4-26b-a4b-it
   ```

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | *(required for live AI)* | Server-side API key (never sent to the browser) |
| `GEMMA_MODEL` | `gemma-4-26b-a4b-it` | Strictly enforced `gemma-4` model ID only |
| `TESSERACT_CMD` | *(auto-detected)* | Full path to `tesseract.exe` if not on Windows `PATH` |
| `OCR_LANG` | `eng` | Default OCR language (`eng`, or `eng+hin` if Hindi data is installed) |
| `MAX_PDF_PAGES` | `10` | Max PDF pages read per file (1–25) to keep RAM usage low |
| `MAX_OCR_IMAGE_DIMENSION` | `1800` | Max pixel side during OCR rendering |
| `MAX_UPLOAD_MB` | `16` | Maximum upload size in MB (1–50) |
| `GEMMA_RETRY_DELAYS` | `2,4,8` | Comma-separated exponential backoff delays in seconds (max 3 automatic retries / 4 total attempts) |
| `GEMMA_TIMEOUT_MS` | `90000` | Request timeout in milliseconds (`15000`–`180000`) |
| `MAX_IMAGE_PIXELS` | `25000000` | Safety cap protecting 8 GB RAM laptops from oversized/decompression-bomb images |
| `PORT` | `5000` | Flask server port |

> **Security:** `.env` and `uploads/*` are excluded in `.gitignore`. Never paste your key into frontend files or commit `.env` to GitHub.

---

## Installing Tesseract OCR on Windows (For Scanned PDFs & Images)

Selectable text PDFs, pasted text, and Demo Mode work **without** Tesseract. To read scanned PDFs (like `samples/notice.pdf`) and phone photos of notices:

1. Download the 64-bit Windows installer from UB Mannheim:
   https://github.com/UB-Mannheim/tesseract/wiki
2. Run the installer and keep the default path:
   `C:\Program Files\Tesseract-OCR`
3. Keep **English** checked. *(Optional)* Expand **Additional language data (download)** and select **Hindi (`hin`)** if you want to OCR Hindi notices directly.
4. Connect it to CampusLens AI using **either** option:
   - **Option A (PATH):** Add `C:\Program Files\Tesseract-OCR` to your Windows **Path** environment variable, then restart PowerShell.
   - **Option B (`.env`):** Add this line to your `.env` file:
     ```env
     TESSERACT_CMD=C:\Program Files\Tesseract-OCR\tesseract.exe
     ```
5. Verify in a new PowerShell window:
   ```powershell
   .\.venv\Scripts\Activate.ps1
   tesseract --version
   python backend/document_reader.py
   ```
6. Restart `python app.py`. The top badge will switch to **OCR Ready**.

---

## How to Run the Project

```powershell
.\.venv\Scripts\Activate.ps1
python app.py
```

Open **http://127.0.0.1:5000** in your browser.

---

## How to Use Every Feature

1. **Analyze Notice:**
   - Choose **Upload PDF / Image** (drag-and-drop or browse) or **Paste Notice Text**.
   - Pick **Output Language** (`Bilingual EN+HI`, `Simple English`, or `Simple Hindi`), **Max PDF Pages**, and **OCR Language**.
   - Click **Extract Text Only** to preview extracted text with live page-by-page progress, or **Analyze with Gemma 4** for the full structured action plan.
2. **Compare Notices:**
   - Add 2–4 PDF/image files and/or pasted notices (or click **Load Sample Pair**).
   - Click **Compare with Gemma 4** to inspect conflicts, quoted claims per notice, possible date notes, and verification advice.
3. **Smart Search:**
   - Type keywords, dates, fees, or room numbers, and filter by category or source (`Live Gemma 4` vs `DEMO DATA`).
   - Click **Include Demo Notices** to try Smart Search immediately.
4. **History:**
   - Reopen any notice analyzed during the current browser tab session. History clears automatically when you close the tab.
5. **Demo Mode:**
   - Click **Demo Mode** in the top header anytime (especially offline or during peak HTTP `503` load) to inspect predefined `DEMO DATA` analyses and comparisons.
6. **Export:**
   - Use **Copy Summary**, **Download .TXT**, **Download .JSON**, or **Print / Save PDF** (your browser's "Save as PDF" printer).

---

## Running Automated Tests

```powershell
.\.venv\Scripts\Activate.ps1
python -m unittest discover tests -v
```

*(Note: automated tests mock Gemma 4 responses so they run fast and offline without consuming API quota.)*

---

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| **HTTP 503 / 504 ("high demand" / deadline exceeded)** | Google AI Studio's managed `gemma-4-26b-a4b-it` endpoint is temporarily overloaded | CampusLens uses `ThinkingLevel.MINIMAL`, `HttpRetryOptions(attempts=1)` (preventing hidden duplicate SDK retries), `90s` timeout, and up to **3 automatic retries** (`2s`, `4s`, `8s` + jitter; `4` total attempts). Extracted OCR text stays cached for instant manual Retry, and **Demo Mode (`DEMO DATA`)** is available offline. |
| **HTTP 429 (Rate Limited)** | Too many requests sent in a short window | Wait 30–60 seconds and retry. |
| **HTTP 401 / 403** | Invalid `GEMINI_API_KEY` or project lacks access to Gemma 4 | Regenerate/verify your key in Google AI Studio and update `.env`. |
| **Tesseract OCR Not Installed** | `tesseract.exe` not found on `PATH` or `TESSERACT_CMD` | Follow the Windows Tesseract installation steps above and restart the server. |
| **File too large (HTTP 413)** | Upload exceeds `MAX_UPLOAD_MB` (default `16` MB) | Compress the PDF/image or raise `MAX_UPLOAD_MB` in `.env`. |
| **PDF truncated warning** | PDF has more pages than `MAX_PDF_PAGES` (default `10`) | Select up to `25` pages in the dropdown to protect 8 GB RAM laptops. |

---

## Known Limitations

- Local Tesseract currently has English (`eng`) and `osd` installed; scanned Hindi PDFs/images require installing the optional `hin.traineddata` language pack (otherwise OCR falls back to `eng` with a warning).
- **Gemma 4** availability depends on Google AI Studio capacity and your API tier; transient HTTP `503`/`504`/`429` responses can occur during peak demand.
- **Smart Search & History** are intentionally session-scoped (`sessionStorage`) for student privacy and zero database overhead — closing the browser tab clears them.
- OCR accuracy depends on photo lighting, tilt, and blur; always verify critical dates, fees, and names against the official university circular.

---

## Transparency, Open-Source Credits & Hackathon Originality

- **Open-source libraries & tools:** Flask, Python-dotenv, PyMuPDF, Tesseract OCR, `pytesseract`, Pillow, Google Gen AI SDK (`google-genai`), and optional Motion JS (`motion@11` CDN with native Web Animations fallback).
- **AI Model:** Google DeepMind **Gemma 4** (`gemma-4-26b-a4b-it` default, configurable via `GEMMA_MODEL` to `gemma-4-*` models only).
- **Demo Mode honesty:** All predefined sample outputs are explicitly labeled **`DEMO DATA — NOT LIVE AI`** and are never presented as live Gemma 4 API responses.
- **Originality policy:** Development history and timestamps are never rewritten or fabricated, and third-party libraries/assets are credited openly. Always follow your specific hackathon's rules on AI assistance and pre-existing code disclosure.
