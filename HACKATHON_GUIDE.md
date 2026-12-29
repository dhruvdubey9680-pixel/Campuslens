# CampusLens AI — Hackathon Presentation Guide

---

## 1. Problem Statement

Every semester, college students deal with dozens of university notices spread across multi-page PDFs, scanned circulars, department WhatsApp groups, and bulletin-board photos. These notices are often:
- Written in dense, formal, bureaucratic English.
- Hard to skim quickly for **deadlines, fees, eligibility, and required documents**.
- Scattered across multiple revised circulars that **silently contradict each other**.
- Challenging for students who prefer plain **Hindi** or bilingual explanations.

Result: missed exam/scholarship deadlines, avoidable late fees, rejected submissions, and constant confusion at department offices.

## 2. Proposed Solution

**CampusLens AI** is a lightweight, privacy-conscious web assistant that transforms confusing university notices into clear, bilingual, verifiable student action plans:
1. Extracts text from selectable PDFs (**PyMuPDF**) and scanned PDFs/images (**Tesseract OCR**).
2. Uses **Google Gemma 4 (`gemma-4-26b-a4b-it`)** to explain notices in simple **English + Hindi**, extract structured facts, flag missing/uncertain details, and generate prioritized checklists.
3. Compares **2–4 notices** side by side to detect conflicting dates, fees, eligibility rules, and venues — quoting exact text from each circular.

## 3. Innovation & Uniqueness

- **Grounded & Honest by Design:** Never invents missing fees, dates, or URLs — labels absent fields explicitly as `Not Mentioned`, cites verbatim source quotes, and separates **Source Fact** from **AI Simplified**.
- **Missed-Deadline Risk Highlighting:** Explicitly surfaces what students lose if they miss a deadline (e.g., Rs. 500 late fee, no admit card).
- **Safe Multi-Notice Conflict Detection:** Flags contradictions across circulars without falsely assuming a newer date automatically overrides an earlier notice.
- **Laptop-Friendly Engineering:** Built for everyday student laptops (8 GB RAM, integrated graphics) using grayscale bounded OCR, capped PDF pages, vanilla HTML/CSS/JS, and zero heavy ML bundles.
- **Transparent Fallback:** Explicitly labeled `DEMO DATA` mode keeps demonstrations honest and reliable even offline or during HTTP `503` spikes.

## 4. Architecture Explanation

```mermaid
flowchart LR
    U["Student Browser (HTML / CSS / JS)"] -->|Upload PDF/Image or Paste Text| F["Flask REST API (app.py)"]
    F -->|Temp UUID file, auto-deleted| D["document_reader.py (PyMuPDF + Tesseract OCR)"]
    D -->|Extracted text + page progress| F
    F -->|Strict JSON prompt + retry logic| A["ai_service.py (Gemma 4 ONLY)"]
    A -->|Structured bilingual JSON + citations| F
    F -->|Safe JSON response| U
    U -->|Client-side only| S["Smart Search, Session History & Exports"]
    F -->|Explicitly labeled backup| M["demo_data.py (DEMO DATA)"]
```

## 5. User Workflow

1. Student uploads a PDF/image (or pastes notice text).
2. Live page-by-page progress bar shows PyMuPDF extraction or Tesseract OCR status.
3. Student chooses **Bilingual (EN + HI)**, **Simple English**, or **Simple Hindi**.
4. Gemma 4 returns summaries, dates, fees, eligibility, documents, missed-deadline risk, instructions, checklist, citations, and warnings.
5. Student checks off completed tasks, searches/reopens notices in **Smart Search / History**, compares revised circulars in **Compare Notices**, and prints/downloads the action plan.

## 6. Technology Choices (Why Lightweight?)

- **Vanilla HTML/CSS/JS:** Instant startup, zero Node build overhead, tiny memory footprint.
- **Flask + Python:** Clean REST API, beginner-readable, seamless integration with PyMuPDF and Google Gen AI SDK.
- **PyMuPDF + Grayscale Tesseract OCR:** Fast native PDF reading with automatic downscaled fallback for scanned notices.
- **Google Gemma 4 (`gemma-4-26b-a4b-it`):** Strong instruction-following, multilingual English/Hindi quality, and native JSON structured output without locking into proprietary model fallbacks.
- **`sessionStorage` History:** Zero database overhead and automatic privacy cleanup when a tab closes.

## 7. AI Integration Explanation

- Server-side only: `GEMINI_API_KEY` stays strictly in `.env` and is sanitized in error handlers.
- Enforced model guardrail: `get_configured_model()` rejects non-`gemma-4` model names.
- Prompt injection safety: Notice text is wrapped inside `<notice>...</notice>` tags with embedded `</notice>` tags neutralized and XML attributes escaped.
- Reliability: Uses `ThinkingLevel.MINIMAL` to prevent slow internal-reasoning timeouts, disables the SDK's hidden retry loop (`HttpRetryOptions(attempts=1)`), and runs up to **3 automatic retries** (`2s`, `4s`, `8s` + jitter; `4` total attempts max) with a `90s` timeout plus automatic fallback if JSON MIME mode or `thinking_config` triggers HTTP `400`.
- Upload & Browser Security: Validates magic bytes alongside extensions, caps `Image.MAX_IMAGE_PIXELS` at `25M`, and enforces a strict `Content-Security-Policy` header with zero inline `<script>` tags.
- Strict output normalization: Defensive Python parsers guarantee predictable UI fields and prevent missing-key crashes.

## 8. Expected Impact on University Students

- Reduces missed deadlines, late fees, and repeat queues at exam/scholarship offices.
- Bridges language gaps with clear **English + Hindi** explanations.
- Saves time during high-stress exam and admission weeks by combining reading, conflict checking, and checklist tracking in one tool.

## 9. Future Scope

- Optional Hindi + regional language OCR packs (`hin`, `mar`, `tam`, `ben`) pre-configured for campuses.
- ICS calendar export (`Add Deadlines to Google Calendar / Outlook`).
- Department-verified notice feed with role-based admin publishing.
- Optional local Gemma 4 hosting for fully offline campus intranets.
- Browser extension / mobile PWA camera scan workflow.

---

## 10. 3-Minute Presentation Script

**[0:00–0:35] Hook & Problem**
> "Raise your hand if you've ever missed a college form update, paid a late fee, or scrolled through ten WhatsApp PDFs trying to figure out which documents to bring tomorrow. University notices are written in dense formal language, scattered across PDFs and photos, and often updated without clearly replacing old ones."

**[0:35–1:05] Solution**
> "Meet **CampusLens AI** — a lightweight, student-first notice assistant powered by **Google Gemma 4**. Students upload a PDF or photo notice, or paste text, and get a simple English and Hindi explanation, deadlines, fees, eligibility, required documents, missed-deadline warnings, and an interactive action checklist."

**[1:05–2:15] Live Demo**
> "Let me show you. First, notice the live status badges at the top — they confirm our Gemma 4 configuration and OCR setup without ever exposing our API key. Let's analyze an odd semester exam notice: you immediately see the announcement date, Rs. 1,200 fee, what happens if you miss the deadline — no admit card — plus bilingual English and Hindi summaries, verbatim source quotes, and an interactive checklist whose progress updates live.
> Next, in **Compare Notices**, we compare a 10 December notice against a 15 December circular. CampusLens AI catches all four conflicts — deadline, Rs. 300 fee jump, attendance rule, and room number — quotes both sources directly, and warns students *not* to assume the newer date automatically overrides the older circular without checking with the Exam Cell.
> Students can also search session notices instantly in **Smart Search**, revisit them in **History**, and export as text, JSON, or print-ready PDF."

**[2:15–2:45] Reliability, Privacy & Low-RAM Design**
> "We built this for real student laptops: 8 GB RAM, integrated graphics, zero heavy frameworks. Uploaded files are deleted right after text extraction, API keys never touch the browser, large scanned PDFs are downscaled to grayscale with page caps, and transient HTTP 503 errors trigger bounded retries — with a clearly labeled `DEMO DATA` fallback so nothing is ever faked."

**[2:45–3:00] Close**
> "CampusLens AI turns confusing campus circulars into clear student action. Thank you — we're happy to take your questions!"

---

## 11. Five Likely Judge Questions & Honest Answers

**Q1. What if the AI hallucinates a wrong deadline or fee?**
> We mitigate this three ways: strict accuracy prompting (requiring `"Not Mentioned"` when absent), verbatim `source_quote` / **Source Citations** beside key findings so students can verify fast, and clear **Source Fact** vs **AI Simplified** labels plus a persistent verification reminder.

**Q2. How do you handle scanned PDFs and photos?**
> `backend/document_reader.py` extracts native text with PyMuPDF first and falls back to grayscale, size-capped Tesseract OCR for scanned pages and images. If Tesseract isn't installed yet on a Windows machine, it doesn't crash — it returns clear step-by-step setup instructions and keeps text PDFs and pasted notices working.

**Q3. Why Gemma 4 only? What happens during HTTP 503 capacity spikes?**
> Our requirement was to stay strictly on **Gemma 4 (`gemma-4-26b-a4b-it`)** with a code guardrail blocking non-`gemma-4` model IDs. We use `ThinkingLevel.MINIMAL`, disable hidden SDK duplicate retries (`HttpRetryOptions(attempts=1)`), and run up to **3 automatic retries** (`2s`, `4s`, `8s` + jitter; `4` total attempts max) with cached OCR text for instant manual retry. If Google's shared endpoint hits peak demand (`503`/`504`/`429`), we offer an explicitly labeled **Demo Mode (`DEMO DATA`)** so the experience never silently fakes an AI answer.

**Q4. How do you protect students' privacy and API credentials?**
> `GEMINI_API_KEY` lives only in `.env` on the Flask backend, is gitignored, and is scrubbed from error messages. Uploaded files receive random UUID filenames, are deleted immediately inside `finally` blocks after reading, and notice history lives only in tab-scoped `sessionStorage`.

**Q5. Can this run smoothly on a basic student laptop?**
> Yes. The frontend is pure HTML/CSS/JS (no Node/React bundle), OCR downscales huge scanned pages to max `1800px` grayscale, and PDF processing caps default pages at `10` (configurable up to `25`), keeping RAM consumption low on 8 GB laptops.

---

## 12. Recommended Live Demonstration Sequence

1. Start server (`python app.py`) and open `http://127.0.0.1:5000`.
2. Point out top status pills: **Gemma 4 Key Set**, **OCR Status**, and **Demo Mode**.
3. Run **Analyze Notice** (live Gemma 4 call with pasted text or a text PDF; fallback to **Demo Mode** if HTTP 503 occurs, clearly saying *"this is labeled DEMO DATA"*).
4. Scroll through: **Announcement Date / Fees** → **Missed Deadline Risk** → **EN + HI Summaries** → **Dates with quotes** → check 2 boxes on **Action Checklist** → **Source Citations**.
5. Switch to **Compare Notices** → **Load Sample Pair** (or **View Demo Result**) → highlight quoted conflicts and *"don't assume automatic override"* warning.
6. Switch to **Smart Search** → click **Include Demo Notices** → type `late fee` or `scholarship` → click **Open Analysis**.
7. Show **History** tab (tab-only privacy) and **Print / Save PDF** preview.
