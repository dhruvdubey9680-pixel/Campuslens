(() => {
  "use strict";

  const MAX_COMPARE_NOTICES = 4;
  const HISTORY_STORAGE_KEY = "campuslens_session_history_v1";
  const MAX_HISTORY_ITEMS = 25;

  const SAMPLE_NOTICE_TEXT = `ABC UNIVERSITY — OFFICE OF THE CONTROLLER OF EXAMINATIONS
Notice No.: COE/2026/EXAM-114 | Date: 12 December 2026

Subject: Odd Semester Examination Form Submission & Late Fee Details

All regular and back-paper students of B.Tech, BCA, and B.Sc. (Semesters 1, 3, and 5) are informed that the online examination form portal opens on 14 December 2026.

Important Dates:
- Last date to submit form without late fee: 24 December 2026 (up to 5:00 PM).
- Last date with Rs. 500 late fee: 28 December 2026.
- Practical exam schedule will be announced separately.

Fees:
- Regular examination fee: Rs. 1,200 per student (online portal only).
- Late fee (25–28 December 2026): Additional Rs. 500.

Eligibility:
- Minimum 75% attendance in each theory subject.
- Students with pending tuition dues cannot generate their hall ticket.

Required Documents to Upload:
1. Scanned passport-size photograph (clear background).
2. Student College ID card copy (front and back).
3. Tuition fee payment receipt (PDF).
4. Previous semester marksheet (for Semester 3 and 5 students only).

Submit one signed copy of the printed confirmation slip to your Department Exam Cell within 2 working days.
Students who miss the 28 December 2026 deadline will not be issued an admit card.
Contact: Exam Helpdesk, Room 204 (Academic Block A) | examhelp@abcuniversity.edu`;

  const SAMPLE_CONFLICT_PAIR = [
    {
      title: "Original Exam Notice (10 Dec 2026)",
      text: `Notice No. COE/2026/108 | Date: 10 December 2026
B.Tech Odd Semester Examination Form Notice.
- Last date without late fee: 22 December 2026.
- Examination fee: Rs. 1,200 per student (online portal only).
- Minimum attendance required: 75%.
- Submit hard copy of form at Room 105, Admin Block.`
    },
    {
      title: "Updated Circular (15 Dec 2026)",
      text: `Circular No. COE/2026/119 | Date: 15 December 2026
Extension for B.Tech Odd Semester Exam Forms.
- Extended last date without late fee: 27 December 2026.
- Examination fee: Rs. 1,500 per student (includes lab fee).
- Minimum attendance required: 70% with HOD medical condonation.
- Venue for form verification: Room 204, Academic Block A.`
    }
  ];

  const state = {
    inputMode: "file",
    selectedFile: null,
    lastAnalysis: null,
    lastExtraction: null,
    lastComparison: null,
    lastComparisonSources: null,
    compareFiles: [],
    compareTexts: [],
    compareTextCounter: 0,
    demoBundle: null,
    history: [],
    health: null,
    analyzeInFlight: false,
    compareInFlight: false,
    analyzeAbortController: null,
    compareAbortController: null,
    compareExtractionCache: new Map()
  };

  function getAppConfig() {
    const ds = (document.body && document.body.dataset) || {};
    let extensions = [".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"];
    if (ds.supportedExtensions) {
      try {
        const parsed = JSON.parse(ds.supportedExtensions);
        if (Array.isArray(parsed) && parsed.length) extensions = parsed;
      } catch (_) {}
    }
    return {
      maxUploadMb: Number(ds.maxUploadMb || 16),
      defaultMaxPdfPages: Number(ds.defaultMaxPdfPages || 10),
      supportedExtensions: extensions
    };
  }

  function fileCacheId(file, maxPages, ocrLang) {
    return `${file.name}:${file.size}:${file.lastModified}:${maxPages}:${ocrLang}`;
  }

  // Safe DOM helpers (never injects raw HTML strings)
  const $ = (id) => document.getElementById(id);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function showToast(message, variant = "") {
    const host = $("toast-container");
    if (!host) return;
    const toast = el("div", `toast ${variant ? `toast-${variant}` : ""}`.trim(), message);
    host.appendChild(toast);
    if (window.CampusLensMotion) window.CampusLensMotion.animateToast(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(8px)";
      toast.style.transition = "opacity 0.2s ease, transform 0.2s ease";
      setTimeout(() => toast.remove(), 220);
    }, 2600);
  }

  function setPillText(pillId, className, labelText) {
    const pill = $(pillId);
    if (!pill) return;
    pill.className = className;
    const label = pill.querySelector(".status-label");
    if (label) label.textContent = labelText;
    else pill.textContent = labelText;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function validateClientFile(file) {
    const cfg = getAppConfig();
    const maxMb = Number(cfg.maxUploadMb || 16);
    const allowed = cfg.supportedExtensions;
    const name = file.name || "";
    const dot = name.lastIndexOf(".");
    const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
    if (!allowed.includes(ext)) {
      return `Unsupported file type '${ext || "unknown"}'. Allowed: ${allowed.join(", ")}.`;
    }
    if (file.size === 0) return `The file '${name}' is empty (0 bytes).`;
    if (file.size > maxMb * 1024 * 1024) {
      return `'${name}' is ${formatBytes(file.size)}, exceeding the ${maxMb} MB limit.`;
    }
    return null;
  }

  async function safeReadJson(res) {
    try {
      return await res.json();
    } catch (_) {
      return { ok: false, error: `Server returned an unexpected response (HTTP ${res.status}).` };
    }
  }

  function copyTextToClipboard(text, btn, defaultLabel, toastMsg) {
    if (!text) return;
    const done = () => {
      if (btn) {
        btn.textContent = "Copied!";
        setTimeout(() => { btn.textContent = defaultLabel; }, 1600);
      }
      showToast(toastMsg || "Copied to clipboard.", "ok");
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, callback) {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try { document.execCommand("copy"); } catch (_) {}
    document.body.removeChild(area);
    callback();
  }

  function downloadBlob(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Downloaded ${filename}`, "ok");
  }

  function appendHighlightedText(container, text, query) {
    if (!query) {
      container.textContent = text;
      return;
    }
    const lowerText = text.toLowerCase();
    const lowerQuery = query.toLowerCase();
    let cursor = 0;
    while (cursor < text.length) {
      const hit = lowerText.indexOf(lowerQuery, cursor);
      if (hit === -1) {
        container.appendChild(document.createTextNode(text.slice(cursor)));
        break;
      }
      if (hit > cursor) {
        container.appendChild(document.createTextNode(text.slice(cursor, hit)));
      }
      container.appendChild(el("mark", "hl", text.slice(hit, hit + query.length)));
      cursor = hit + query.length;
    }
  }

  // Session History (tab-scoped sessionStorage only)
  function loadHistory() {
    try {
      const raw = sessionStorage.getItem(HISTORY_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      state.history = Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      state.history = [];
    }
    updateHistoryCount();
  }

  function saveHistory() {
    try {
      sessionStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(state.history.slice(0, MAX_HISTORY_ITEMS)));
    } catch (_) {
      // Ignore storage quota restrictions
    }
    updateHistoryCount();
  }

  function updateHistoryCount() {
    $("history-count-badge").textContent = String(state.history.length);
  }

  function recordAnalysisInHistory(analysis, extraction) {
    const id = `entry_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const snippetSource = extraction && extraction.text ? extraction.text : (analysis.summary_en || analysis.summary_hi || "");
    const rawSearchText = [
      analysis.title,
      analysis.notice_type,
      analysis.issuing_authority,
      analysis.announcement_date,
      analysis.fees,
      analysis.missed_deadline_consequences,
      analysis.summary_en,
      analysis.summary_hi,
      (analysis.important_dates || []).map((d) => `${d.date} ${d.event}`).join(" "),
      (analysis.eligibility || []).join(" "),
      (analysis.required_documents || []).map((d) => `${d.name} ${d.notes}`).join(" "),
      (analysis.action_checklist || []).map((c) => c.task).join(" "),
      snippetSource.slice(0, 6000)
    ].filter(Boolean).join(" • ");

    const item = {
      id,
      kind: "analysis",
      timestamp: new Date().toLocaleString(),
      title: analysis.title || "Untitled Notice",
      category: analysis.notice_type || "Other",
      announcement_date: analysis.announcement_date || "Not Mentioned",
      is_demo: Boolean(analysis.is_demo),
      data_source: analysis.data_source || (analysis.is_demo ? "DEMO DATA" : "LIVE GEMMA 4"),
      rawSearchText,
      searchText: rawSearchText.toLowerCase(),
      analysis,
      extraction: extraction ? {
        ...extraction,
        text: (extraction.text || "").slice(0, 15000)
      } : null
    };
    state.history = [item, ...state.history.filter((h) => !(h.is_demo && item.is_demo && h.title === item.title))].slice(0, MAX_HISTORY_ITEMS);
    saveHistory();
    renderHistory();
    renderSearchResults();
  }

  // Loading & Error helpers
  function setLoading(prefix, visible, titleText, detailText, progressPct) {
    const card = $(`${prefix}-loading`);
    const wasHidden = card.classList.contains("hidden");
    card.classList.toggle("hidden", !visible);
    if (visible && wasHidden && window.CampusLensMotion) {
      window.CampusLensMotion.animateLoading(card);
    }
    if (visible && prefix === "analyze") {
      $("analyze-loading-title").textContent = titleText || "Processing your notice…";
      $("analyze-loading-detail").textContent = detailText || "Please wait…";
      const wrap = $("extract-progress-wrap");
      const fill = $("extract-progress-fill");
      if (typeof progressPct === "number") {
        wrap.classList.remove("hidden");
        fill.style.width = `${Math.max(5, Math.min(100, progressPct))}%`;
      } else {
        wrap.classList.add("hidden");
        fill.style.width = "0%";
      }
    }
  }

  function showError(prefix, title, message, { steps = [], retryable = false, onRetry = null, offerDemo = false } = {}) {
    const box = $(`${prefix}-error`);
    $(`${prefix}-error-title`).textContent = title || "Something went wrong";
    $(`${prefix}-error-msg`).textContent = message || "Please try again.";

    const stepsEl = $(`${prefix}-error-steps`);
    clearNode(stepsEl);
    if (Array.isArray(steps) && steps.length) {
      steps.forEach((step) => stepsEl.appendChild(el("li", "", step)));
      stepsEl.classList.remove("hidden");
    } else {
      stepsEl.classList.add("hidden");
    }

    const retryBtn = $(`${prefix}-retry-btn`);
    if (retryable && typeof onRetry === "function") {
      retryBtn.disabled = false;
      retryBtn.classList.remove("hidden");
      retryBtn.onclick = () => onRetry();
    } else {
      retryBtn.classList.add("hidden");
      retryBtn.onclick = null;
    }

    const demoBtn = $(`${prefix}-open-demo-btn`);
    if (demoBtn) demoBtn.classList.toggle("hidden", !offerDemo);

    box.classList.remove("hidden");
    try { box.focus({ preventScroll: true }); } catch (_) {}
  }

  function hideError(prefix) {
    $(`${prefix}-error`).classList.add("hidden");
  }

  function renderBullets(listEl, items, emptyText) {
    clearNode(listEl);
    if (!items || !items.length) {
      listEl.appendChild(el("li", "empty-state", emptyText || "Not Mentioned"));
      return;
    }
    items.forEach((item) => listEl.appendChild(el("li", "", item)));
  }

  // Health & OCR Language Awareness
  function syncOcrLanguageOptions(tess) {
    const select = $("analyze-ocr-lang");
    if (!select) return;
    const langs = Array.isArray(tess.languages) ? tess.languages : [];
    if (!tess.available || !langs.length) {
      select.options[0].textContent = "English (eng)";
      select.options[1].textContent = "English + Hindi (eng+hin)";
      select.options[2].textContent = "Hindi (hin)";
      return;
    }
    const hasEng = langs.includes("eng");
    const hasHin = langs.includes("hin");
    select.options[0].textContent = hasEng ? "English (eng — installed)" : "English (eng — missing)";
    select.options[1].textContent = hasEng && hasHin ? "English + Hindi (installed)" : "English + Hindi (hin pack missing)";
    select.options[2].textContent = hasHin ? "Hindi (hin — installed)" : "Hindi (hin — not installed)";
  }

  async function loadHealthStatus() {
    try {
      const res = await fetch("/api/health");
      const data = await safeReadJson(res);
      state.health = data;

      if (data.model_error) {
        setPillText("ai-status-pill", "status-pill status-err", "Model Config Error");
      } else if (data.api_key_configured) {
        setPillText("ai-status-pill", "status-pill status-ok", "Gemma 4 Key Set");
      } else {
        setPillText("ai-status-pill", "status-pill status-err", "API Key Missing");
      }

      const tess = data.tesseract || {};
      if (tess.available) {
        setPillText("ocr-status-pill", "status-pill status-ok status-btn", `OCR Ready (v${tess.version || "?"})`);
      } else {
        setPillText("ocr-status-pill", "status-pill status-warn status-btn", "OCR Setup Needed");
      }
      populateSetupDrawer(tess);
      syncOcrLanguageOptions(tess);
    } catch (_) {
      setPillText("ai-status-pill", "status-pill status-err", "Server Offline");
      setPillText("ocr-status-pill", "status-pill status-neutral status-btn", "OCR Unknown");
    }
  }

  function populateSetupDrawer(tess) {
    $("ocr-setup-message").textContent = tess.message || "";
    const list = $("ocr-setup-steps");
    clearNode(list);
    const steps = tess.setup_steps && tess.setup_steps.length
      ? tess.setup_steps
      : ["Tesseract OCR is installed and ready to use on this computer."];
    steps.forEach((step) => list.appendChild(el("li", "", step)));
  }

  async function ensureDemoBundle() {
    if (state.demoBundle) return state.demoBundle;
    const res = await fetch("/api/demo");
    const data = await safeReadJson(res);
    if (!res.ok || !data.ok) throw new Error(data.error || "Could not load demo data.");
    state.demoBundle = data;
    return data;
  }

  async function openDemoNotice(demoId) {
    try {
      const bundle = await ensureDemoBundle();
      const target = bundle.notices.find((n) => n.id === demoId) || bundle.notices[0];
      if (!target) return;
      hideError("analyze");
      setLoading("analyze", false);
      switchMode("analyze");
      const extraction = {
        filename: target.filename,
        file_type: "demo",
        text: target.raw_text,
        page_count: 1,
        processed_pages: 1,
        ocr_pages: 0,
        native_text_pages: 0,
        ocr_used: false,
        truncated: false,
        warnings: ["DEMO DATA — Predefined sample notice text (not extracted from a live upload)."],
        pages: []
      };
      renderExtraction(extraction);
      renderAnalysis(target.analysis, extraction, true);
      $("demo-drawer").classList.add("hidden");
      $("demo-mode-btn").setAttribute("aria-expanded", "false");
      showToast("Loaded DEMO DATA sample analysis.", "warn");
      $("analysis-results").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      showError("analyze", "Demo Data Error", err.message);
    }
  }

  async function openDemoComparison() {
    try {
      const bundle = await ensureDemoBundle();
      hideError("compare");
      setLoading("compare", false);
      switchMode("compare");
      renderComparison(bundle.comparison.result, bundle.comparison.sources);
      $("demo-drawer").classList.add("hidden");
      $("demo-mode-btn").setAttribute("aria-expanded", "false");
      showToast("Loaded DEMO DATA conflict comparison.", "warn");
      $("compare-results").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      showError("compare", "Demo Data Error", err.message);
    }
  }

  // Tabs
  function switchMode(mode) {
    ["analyze", "compare", "search", "history"].forEach((tab) => {
      const active = tab === mode;
      $(`tab-${tab}`).classList.toggle("active", active);
      $(`tab-${tab}`).setAttribute("aria-selected", String(active));
      const panel = $(`panel-${tab}`);
      panel.classList.toggle("hidden", !active);
      if (active && window.CampusLensMotion) {
        window.CampusLensMotion.animatePanel(panel);
      }
    });
    if (mode === "search") renderSearchResults();
    if (mode === "history") renderHistory();
  }

  function switchInputMode(mode) {
    state.inputMode = mode;
    const isFile = mode === "file";
    $("input-tab-file").classList.toggle("active", isFile);
    $("input-tab-file").setAttribute("aria-selected", String(isFile));
    $("input-tab-text").classList.toggle("active", !isFile);
    $("input-tab-text").setAttribute("aria-selected", String(!isFile));
    const filePane = $("input-file-pane");
    const textPane = $("input-text-pane");
    filePane.classList.toggle("hidden", !isFile);
    textPane.classList.toggle("hidden", isFile);
    $("max-pages-control").classList.toggle("hidden", !isFile);
    $("ocr-lang-control").classList.toggle("hidden", !isFile);
    $("extract-only-btn").classList.toggle("hidden", !isFile);
    if (window.CampusLensMotion) {
      window.CampusLensMotion.animatePanel(isFile ? filePane : textPane);
    }
  }

  function applySummaryLanguageView(viewMode, shouldAnimate = true) {
    const a = state.lastAnalysis;
    if (!a) return;
    const hasEn = Boolean(a.summary_en) || (a.key_points_en || []).length > 0;
    const hasHi = Boolean(a.summary_hi) || (a.key_points_hi || []).length > 0;
    const showEn = hasEn && (viewMode === "both" || viewMode === "en" || !hasHi);
    const showHi = hasHi && (viewMode === "both" || viewMode === "hi" || !hasEn);

    const enCard = $("res-summary-en-card");
    const hiCard = $("res-summary-hi-card");
    enCard.classList.toggle("hidden", !showEn);
    hiCard.classList.toggle("hidden", !showHi);

    document.querySelectorAll(".lang-pill").forEach((pill) => {
      const active = pill.dataset.langView === viewMode;
      pill.classList.toggle("active", active);
      pill.setAttribute("aria-selected", String(active));
    });

    if (shouldAnimate && window.CampusLensMotion) {
      const dir = viewMode === "hi" ? 1 : -1;
      const targets = [];
      if (showEn) targets.push(enCard);
      if (showHi) targets.push(hiCard);
      window.CampusLensMotion.animateLanguageSwitch(targets, dir);
    }
  }

  function setSelectedFile(file) {
    if (!file) {
      state.selectedFile = null;
      $("notice-file-input").value = "";
      $("selected-file-bar").classList.add("hidden");
      return;
    }
    const err = validateClientFile(file);
    if (err) {
      showError("analyze", "Invalid File", err);
      $("notice-file-input").value = "";
      return;
    }
    hideError("analyze");
    state.selectedFile = file;
    $("selected-file-name").textContent = file.name;
    $("selected-file-meta").textContent = ` · ${formatBytes(file.size)}`;
    const bar = $("selected-file-bar");
    bar.classList.remove("hidden");
    if (window.CampusLensMotion) window.CampusLensMotion.animateFileSelected(bar);
  }

  // Render Extraction Preview
  function renderExtraction(extraction) {
    if (!extraction || !extraction.text) {
      $("extraction-preview-card").classList.add("hidden");
      return;
    }
    state.lastExtraction = extraction;

    const metaParts = [];
    if (extraction.filename) metaParts.push(extraction.filename);
    if (extraction.page_count) {
      metaParts.push(`${extraction.processed_pages || extraction.page_count}/${extraction.page_count} page(s)`);
    }
    if (extraction.native_text_pages) metaParts.push(`${extraction.native_text_pages} text page(s)`);
    if (extraction.ocr_pages) metaParts.push(`${extraction.ocr_pages} OCR page(s)`);
    metaParts.push(`${extraction.text.length.toLocaleString()} chars`);
    $("extraction-meta").textContent = metaParts.join(" · ");

    const warnBar = $("extraction-warnings-bar");
    if (extraction.warnings && extraction.warnings.length) {
      clearNode(warnBar);
      extraction.warnings.forEach((w) => warnBar.appendChild(el("div", "", `⚠ ${w}`)));
      warnBar.classList.remove("hidden");
    } else {
      warnBar.classList.add("hidden");
    }

    const badges = $("extraction-page-badges");
    clearNode(badges);
    (extraction.pages || []).forEach((p) => {
      const label = p.method === "pymupdf"
        ? `Page ${p.page_number}: PyMuPDF Text`
        : p.method === "ocr"
        ? `Page ${p.page_number}: Tesseract OCR`
        : `Page ${p.page_number}: No text`;
      const cls = p.method === "ocr" ? "badge badge-teal" : p.method === "pymupdf" ? "badge badge-accent" : "badge badge-neutral";
      badges.appendChild(el("span", cls, label));
    });

    $("extraction-text").textContent = extraction.text;
    $("extraction-preview-card").classList.remove("hidden");
  }

  // Render Analysis Results
  function renderAnalysis(analysis, extraction, saveToHistory = true) {
    state.lastAnalysis = analysis;
    const isDemo = Boolean(analysis.is_demo);

    $("res-demo-banner").classList.toggle("hidden", !isDemo);
    const sourceBadge = $("res-source-badge");
    sourceBadge.textContent = isDemo ? "DEMO DATA" : "LIVE GEMMA 4";
    sourceBadge.className = isDemo ? "badge badge-demo" : "badge badge-teal";

    $("res-type-badge").textContent = analysis.notice_type || "Notice";
    const conf = (analysis.confidence || "medium").toLowerCase();
    const confBadge = $("res-confidence-badge");
    confBadge.textContent = `Confidence: ${conf.charAt(0).toUpperCase() + conf.slice(1)}`;
    confBadge.className = `badge ${conf === "high" ? "badge-teal" : conf === "low" ? "badge-high" : "badge-medium"}`;
    $("res-model-badge").textContent = analysis.model || "gemma-4-26b-a4b-it";

    $("res-title").textContent = analysis.title || "Notice Summary";
    const meta = [];
    if (analysis.issuing_authority) meta.push(`Issuing Authority: ${analysis.issuing_authority}`);
    if (analysis.attempts > 1) meta.push(`Succeeded on attempt ${analysis.attempts}`);
    $("res-meta").textContent = meta.join(" · ");

    $("res-announcement-date").textContent = analysis.announcement_date || "Not Mentioned";
    $("res-fees").textContent = analysis.fees || "Not Mentioned";
    $("res-contact").textContent = analysis.contact_info || "Not Mentioned";
    $("res-source-file").textContent = analysis.source_filename || (extraction && extraction.filename) || "Pasted Text";

    $("print-meta-line").textContent = `${isDemo ? "DEMO DATA" : "Live Gemma 4"} · ${new Date().toLocaleString()}`;
    $("res-missed-text").textContent = analysis.missed_deadline_consequences || "Not Mentioned";

    // Warnings & Missing info
    const hasWarnings = (analysis.warnings || []).length > 0;
    const hasMissing = (analysis.missing_information || []).length > 0;
    if (hasWarnings || hasMissing) {
      renderBullets($("res-warnings-list"), analysis.warnings, "No extra warnings.");
      $("res-missing-wrap").classList.toggle("hidden", !hasMissing);
      if (hasMissing) renderBullets($("res-missing-list"), analysis.missing_information, "");
      $("res-warnings-card").classList.remove("hidden");
    } else {
      $("res-warnings-card").classList.add("hidden");
    }

    // Summaries + Animated Language Switcher
    const hasEn = Boolean(analysis.summary_en) || (analysis.key_points_en || []).length > 0;
    const hasHi = Boolean(analysis.summary_hi) || (analysis.key_points_hi || []).length > 0;
    $("res-lang-switcher-bar").classList.toggle("hidden", !(hasEn && hasHi));
    if (hasEn) {
      $("res-summary-en").textContent = analysis.summary_en || "";
      const kpEn = $("res-keypoints-en");
      const pts = analysis.key_points_en || [];
      kpEn.classList.toggle("hidden", pts.length === 0);
      renderBullets(kpEn, pts, "");
    }
    if (hasHi) {
      $("res-summary-hi").textContent = analysis.summary_hi || "";
      const kpHi = $("res-keypoints-hi");
      const pts = analysis.key_points_hi || [];
      kpHi.classList.toggle("hidden", pts.length === 0);
      renderBullets(kpHi, pts, "");
    }
    applySummaryLanguageView(hasEn && hasHi ? "both" : hasEn ? "en" : "hi", false);

    // Timeline Dates with verbatim source quotes
    const datesEl = $("res-dates-list");
    clearNode(datesEl);
    const dates = analysis.important_dates || [];
    if (!dates.length) {
      datesEl.appendChild(el("p", "empty-state", "No specific dates or deadlines mentioned."));
    } else {
      dates.forEach((d) => {
        const wrapper = el("div", `timeline-item ${d.is_deadline ? "is-deadline" : ""}`.trim());
        const row = el("div", "info-row");
        const top = el("div", "info-row-top");
        top.appendChild(el("span", "info-date", d.date || "Not Mentioned"));
        if (d.is_deadline) top.appendChild(el("span", "badge badge-high", "Deadline"));
        row.appendChild(top);
        row.appendChild(el("div", "info-title", d.event || "Important Date"));
        if (d.details) row.appendChild(el("p", "info-detail", d.details));
        if (d.source_quote) row.appendChild(el("blockquote", "quote-snippet", `“${d.source_quote}”`));
        wrapper.appendChild(row);
        datesEl.appendChild(wrapper);
      });
    }

    renderBullets($("res-eligibility-list"), analysis.eligibility, "Not Mentioned in the notice.");

    // Documents
    const docsEl = $("res-documents-list");
    clearNode(docsEl);
    const docs = analysis.required_documents || [];
    if (!docs.length) {
      docsEl.appendChild(el("p", "empty-state", "Not Mentioned in the notice."));
    } else {
      docs.forEach((doc) => {
        const row = el("div", "info-row");
        row.appendChild(el("div", "info-title", doc.name));
        if (doc.notes) row.appendChild(el("p", "info-detail", doc.notes));
        docsEl.appendChild(row);
      });
    }

    // Application Instructions
    const instEl = $("res-instructions-list");
    clearNode(instEl);
    const inst = analysis.application_instructions || [];
    if (!inst.length) {
      instEl.appendChild(el("li", "empty-state", "Not Mentioned in the notice."));
    } else {
      inst.forEach((step) => instEl.appendChild(el("li", "", step)));
    }

    // Checklist
    const checklistEl = $("res-checklist");
    clearNode(checklistEl);
    const items = analysis.action_checklist || [];
    if (!items.length) {
      checklistEl.appendChild(el("p", "empty-state", "No specific student actions were extracted."));
      updateChecklistProgress(false);
    } else {
      items.forEach((item) => {
        const label = el("label", "checklist-item");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.addEventListener("change", () => {
          label.classList.toggle("done", checkbox.checked);
          if (window.CampusLensMotion) window.CampusLensMotion.animateChecklistPop(label);
          updateChecklistProgress(true);
        });
        const body = el("div");
        body.appendChild(el("div", "checklist-text", item.task));
        const metaRow = el("div", "badge-row mt-xs");
        metaRow.style.marginBottom = "0";
        if (item.priority === "high") metaRow.appendChild(el("span", "badge badge-high", "High priority"));
        if (item.priority === "low") metaRow.appendChild(el("span", "badge badge-low", "Low priority"));
        if (item.deadline) metaRow.appendChild(el("span", "badge badge-neutral", `Due: ${item.deadline}`));
        if (metaRow.childNodes.length) body.appendChild(metaRow);
        label.appendChild(checkbox);
        label.appendChild(body);
        checklistEl.appendChild(label);
      });
      updateChecklistProgress(false);
    }

    // Citations & Transparency
    const citeEl = $("res-citations-list");
    clearNode(citeEl);
    const cites = analysis.source_citations || [];
    if (!cites.length) {
      citeEl.appendChild(el("p", "empty-state", "No separate verbatim citations provided."));
    } else {
      cites.forEach((c) => {
        const card = el("div", "citation-card");
        card.appendChild(el("strong", "", c.label || "Source excerpt"));
        card.appendChild(document.createTextNode(`“${c.quote}”`));
        citeEl.appendChild(card);
      });
    }
    $("res-interpretation-note").textContent =
      analysis.ai_interpretation_note ||
      "Always verify important dates, fees, and eligibility rules against the original university notice.";

    const resultsEl = $("analysis-results");
    resultsEl.classList.remove("hidden");
    if (window.CampusLensMotion) window.CampusLensMotion.animateResults(resultsEl);

    if (saveToHistory) {
      recordAnalysisInHistory(analysis, extraction);
    }
  }

  function updateChecklistProgress(notifyComplete) {
    const boxes = $("res-checklist").querySelectorAll('input[type="checkbox"]');
    const total = boxes.length;
    let done = 0;
    boxes.forEach((b) => { if (b.checked) done += 1; });
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    $("checklist-progress-label").textContent = `${done} / ${total} done (${pct}%)`;
    $("checklist-progress-fill").style.width = `${pct}%`;
    const isAllDone = total > 0 && done === total;
    $("checklist-card").classList.toggle("checklist-complete", isAllDone);
    if (notifyComplete && isAllDone) {
      showToast("All checklist steps completed! 🎉", "ok");
    }
  }

  // Export Formatters
  function buildSummaryTextForExport() {
    const a = state.lastAnalysis;
    if (!a) return "";
    const headerTag = a.is_demo ? "[DEMO DATA — NOT LIVE AI]" : `[LIVE GEMMA 4: ${a.model}]`;
    const lines = [
      `CampusLens AI — ${a.title}`,
      headerTag,
      `Source Document: ${a.source_filename || "Pasted Text"}`,
      `Category: ${a.notice_type} | Announcement Date: ${a.announcement_date || "Not Mentioned"}`,
      `Issuing Authority: ${a.issuing_authority || "Not Mentioned"}`,
      `Fees: ${a.fees || "Not Mentioned"}`,
      `Contact / Portal: ${a.contact_info || "Not Mentioned"}`,
      `Exported: ${new Date().toLocaleString()}`,
      ""
    ];
    if (a.summary_en) lines.push("SIMPLE ENGLISH EXPLANATION:", a.summary_en, "");
    if (a.summary_hi) lines.push("HINDI EXPLANATION:", a.summary_hi, "");
    lines.push("WHAT HAPPENS IF YOU MISS THE DEADLINE:", a.missed_deadline_consequences || "Not Mentioned", "");
    if ((a.important_dates || []).length) {
      lines.push("IMPORTANT DATES & DEADLINES:");
      a.important_dates.forEach((d) => lines.push(`- ${d.date}: ${d.event}${d.is_deadline ? " [DEADLINE]" : ""}`));
      lines.push("");
    }
    if ((a.eligibility || []).length) {
      lines.push("ELIGIBILITY:");
      a.eligibility.forEach((e) => lines.push(`- ${e}`));
      lines.push("");
    }
    if ((a.required_documents || []).length) {
      lines.push("REQUIRED DOCUMENTS:");
      a.required_documents.forEach((d) => lines.push(`- ${d.name}${d.notes ? ` (${d.notes})` : ""}`));
      lines.push("");
    }
    if ((a.application_instructions || []).length) {
      lines.push("APPLICATION INSTRUCTIONS:");
      a.application_instructions.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
      lines.push("");
    }
    if ((a.action_checklist || []).length) {
      lines.push("STUDENT ACTION CHECKLIST:");
      a.action_checklist.forEach((c) => lines.push(`[ ] ${c.task}${c.deadline ? ` (Due: ${c.deadline})` : ""}`));
      lines.push("");
    }
    if ((a.warnings || []).length) {
      lines.push("WARNINGS:");
      a.warnings.forEach((w) => lines.push(`- ${w}`));
      lines.push("");
    }
    if ((a.missing_information || []).length) {
      lines.push("MISSING / NOT MENTIONED:");
      a.missing_information.forEach((m) => lines.push(`- ${m}`));
      lines.push("");
    }
    lines.push("NOTE: Always verify official facts against the original university circular.");
    return lines.join("\n");
  }

  function buildComparisonTextForExport() {
    const c = state.lastComparison;
    if (!c) return "";
    const tag = c.is_demo ? "[DEMO DATA — NOT LIVE AI]" : `[LIVE GEMMA 4: ${c.model}]`;
    const names = (state.lastComparisonSources || []).map((s) => s.title).join(", ");
    const lines = [
      "CampusLens AI — Notice Comparison Report",
      tag,
      `Sources: ${names}`,
      `Exported: ${new Date().toLocaleString()}`,
      ""
    ];
    if (c.overview_en) lines.push("SUMMARY (EN):", c.overview_en, "");
    if (c.overview_hi) lines.push("SUMMARY (HI):", c.overview_hi, "");
    if ((c.conflicts || []).length) {
      lines.push("DETECTED CONFLICTS:");
      c.conflicts.forEach((cf) => {
        lines.push(`- [${(cf.severity || "medium").toUpperCase()}] ${cf.topic}: ${cf.explanation}`);
        (cf.notice_claims || []).forEach((cl) => lines.push(`    * ${cl.notice}: ${cl.value}`));
      });
      lines.push("");
    } else {
      lines.push("No direct conflicts detected.", "");
    }
    if (c.final_recommendation) lines.push("RECOMMENDATION:", c.final_recommendation);
    return lines.join("\n");
  }

  // Streaming Extraction
  async function handleExtractOnly() {
    if (state.analyzeInFlight) return;
    hideError("analyze");
    if (!state.selectedFile) {
      showError("analyze", "No file selected", "Please select a PDF or image file first.");
      return;
    }

    const formData = new FormData();
    formData.append("file", state.selectedFile);
    formData.append("max_pages", $("analyze-max-pages").value);
    formData.append("ocr_lang", $("analyze-ocr-lang").value);

    state.analyzeInFlight = true;
    $("extract-only-btn").disabled = true;
    $("analyze-btn").disabled = true;
    $("analyze-retry-btn").disabled = true;
    const controller = new AbortController();
    state.analyzeAbortController = controller;
    setLoading("analyze", true, "Reading document…", "Preparing PyMuPDF / Tesseract OCR…", 8);

    try {
      const res = await fetch("/api/extract/stream", {
        method: "POST",
        body: formData,
        signal: controller.signal
      });
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("ndjson")) {
        const errData = await safeReadJson(res);
        showError("analyze", errData.code === "TESSERACT_NOT_INSTALLED" ? "Tesseract OCR Not Installed" : "Extraction Error", errData.error, {
          steps: errData.setup_steps || []
        });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (!line.trim()) continue;
          let evt;
          try { evt = JSON.parse(line); } catch (_) { continue; }

          if (evt.type === "progress") {
            const pct = evt.total_pages ? Math.round((evt.page / evt.total_pages) * 100) : 50;
            setLoading("analyze", true, "Extracting notice text…", evt.message || "Processing pages…", pct);
          } else if (evt.type === "error") {
            finished = true;
            showError("analyze", evt.code === "TESSERACT_NOT_INSTALLED" ? "Tesseract OCR Not Installed" : "Extraction Error", evt.error, {
              steps: evt.setup_steps || [],
              offerDemo: evt.code === "TESSERACT_NOT_INSTALLED"
            });
            if (evt.code === "TESSERACT_NOT_INSTALLED") $("ocr-setup-drawer").classList.remove("hidden");
          } else if (evt.type === "result") {
            finished = true;
            if (state.selectedFile) {
              const maxPages = $("analyze-max-pages").value;
              const ocrLang = $("analyze-ocr-lang").value;
              evt.extraction._cacheKey = `${state.selectedFile.name}:${state.selectedFile.size}:${state.selectedFile.lastModified}:${maxPages}:${ocrLang}`;
            }
            renderExtraction(evt.extraction);
            showToast("Text extracted successfully.", "ok");
          }
        }
      }

      if (!finished) {
        showError("analyze", "Extraction Incomplete", "The document stream ended unexpectedly. Please try again.");
      }
    } catch (err) {
      if (err && err.name === "AbortError") {
        showToast("Extraction cancelled.");
      } else {
        showError("analyze", "Connection Error", "Could not reach the Flask server. Ensure python app.py is running.");
      }
    } finally {
      state.analyzeAbortController = null;
      state.analyzeInFlight = false;
      setLoading("analyze", false);
      $("extract-only-btn").disabled = false;
      $("analyze-btn").disabled = false;
      $("analyze-retry-btn").disabled = false;
    }
  }

  // Analyze Submit
  async function handleAnalyzeSubmit(event) {
    if (event) event.preventDefault();
    if (state.analyzeInFlight) return;
    hideError("analyze");
    $("analysis-results").classList.add("hidden");

    const language = $("analyze-language").value;
    let fetchOpts;
    let reusedExtraction = false;

    if (state.inputMode === "file") {
      if (!state.selectedFile) {
        showError("analyze", "No file selected", "Upload a PDF/image notice first, or switch to 'Paste Notice Text'.");
        return;
      }
      const maxPages = $("analyze-max-pages").value;
      const ocrLang = $("analyze-ocr-lang").value;
      const fileCacheKey = `${state.selectedFile.name}:${state.selectedFile.size}:${state.selectedFile.lastModified}:${maxPages}:${ocrLang}`;
      const canReuseExtraction =
        state.lastExtraction &&
        state.lastExtraction._cacheKey === fileCacheKey &&
        (state.lastExtraction.text || "").trim().length >= 15;

      if (canReuseExtraction) {
        reusedExtraction = true;
        fetchOpts = {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: state.lastExtraction.filename || state.selectedFile.name,
            text: state.lastExtraction.text,
            language,
            extraction_warnings: state.lastExtraction.warnings || []
          })
        };
      } else {
        const formData = new FormData();
        formData.append("file", state.selectedFile);
        formData.append("language", language);
        formData.append("max_pages", maxPages);
        formData.append("ocr_lang", ocrLang);
        fetchOpts = { method: "POST", body: formData };
      }
    } else {
      const text = $("paste-text").value.trim();
      const title = $("paste-title").value.trim() || "Pasted Notice";
      if (text.length < 15) {
        showError("analyze", "Notice text too short", "Paste at least 15 characters of notice text or click 'Load Sample Text'.");
        return;
      }
      fetchOpts = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, text, language })
      };
    }

    state.analyzeInFlight = true;
    $("analyze-btn").disabled = true;
    $("extract-only-btn").disabled = true;
    $("analyze-retry-btn").disabled = true;
    setLoading(
      "analyze",
      true,
      state.inputMode === "file"
        ? (reusedExtraction ? "Retrying Gemma 4 with extracted text…" : "Reading notice & asking Gemma 4…")
        : "Analyzing with Gemma 4…",
      "Temporary errors (HTTP 503/429/504) are retried up to 3 times automatically. Your extracted text stays saved if AI is unavailable."
    );

    const controller = new AbortController();
    state.analyzeAbortController = controller;
    try {
      const res = await fetch("/api/analyze", { ...fetchOpts, signal: controller.signal });
      const data = await safeReadJson(res);
      let effectiveExtraction = state.lastExtraction;
      if (data.extraction) {
        if (reusedExtraction && state.lastExtraction && state.lastExtraction._cacheKey) {
          // Keep the original OCR extraction metadata & cache key so future retries never re-run OCR.
          effectiveExtraction = state.lastExtraction;
        } else {
          if (state.inputMode === "file" && state.selectedFile && data.extraction.file_type !== "text") {
            const maxPages = $("analyze-max-pages").value;
            const ocrLang = $("analyze-ocr-lang").value;
            data.extraction._cacheKey = `${state.selectedFile.name}:${state.selectedFile.size}:${state.selectedFile.lastModified}:${maxPages}:${ocrLang}`;
          }
          effectiveExtraction = data.extraction;
          renderExtraction(data.extraction);
        }
      }

      if (!res.ok || !data.ok) {
        const isAiUnavailable = ["SERVICE_UNAVAILABLE_503", "SERVICE_TIMEOUT_504", "RATE_LIMITED", "API_KEY_MISSING", "NETWORK_ERROR", "SERVER_ERROR"].includes(data.code);
        const title = data.code === "TESSERACT_NOT_INSTALLED"
          ? "Tesseract OCR Not Installed"
          : data.code === "SERVICE_UNAVAILABLE_503"
          ? "Gemma 4 Temporarily Unavailable (HTTP 503)"
          : data.code === "SERVICE_TIMEOUT_504"
          ? "Gemma 4 Request Timed Out (HTTP 504)"
          : data.code === "RATE_LIMITED"
          ? "Gemma 4 Rate Limit Reached (HTTP 429)"
          : data.code === "API_KEY_MISSING"
          ? "API Key Not Configured"
          : "Could Not Analyze Notice";
        showError("analyze", title, data.error, {
          steps: data.setup_steps || [],
          retryable: Boolean(data.retryable),
          onRetry: () => handleAnalyzeSubmit(null),
          offerDemo: isAiUnavailable || data.code === "TESSERACT_NOT_INSTALLED"
        });
        if (data.code === "TESSERACT_NOT_INSTALLED") $("ocr-setup-drawer").classList.remove("hidden");
        return;
      }

      renderAnalysis(data.analysis, effectiveExtraction, true);
      showToast("Analysis complete via Gemma 4.", "ok");
      $("analysis-results").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      if (err && err.name === "AbortError") {
        showToast("Analysis cancelled. Extracted text is still saved.");
      } else {
        showError("analyze", "Connection Error", "Could not connect to the Flask server. Your extracted text is preserved — ensure python app.py is running and click Retry.", {
          retryable: true,
          onRetry: () => handleAnalyzeSubmit(null),
          offerDemo: true
        });
      }
    } finally {
      state.analyzeAbortController = null;
      state.analyzeInFlight = false;
      setLoading("analyze", false);
      $("analyze-btn").disabled = false;
      $("extract-only-btn").disabled = false;
      $("analyze-retry-btn").disabled = false;
    }
  }

  // Compare Helpers
  function totalCompareCount() {
    return state.compareFiles.length + state.compareTexts.length;
  }

  function renderCompareInputs() {
    $("compare-count-label").textContent = `${totalCompareCount()} / ${MAX_COMPARE_NOTICES} notices added`;

    const filesList = $("compare-files-list");
    clearNode(filesList);
    state.compareFiles.forEach((file, idx) => {
      const chip = el("div", "file-chip");
      const info = el("div", "file-chip-info");
      info.appendChild(el("span", "file-chip-icon", "📎"));
      const txt = el("div");
      txt.appendChild(el("strong", "", file.name));
      txt.appendChild(el("span", "muted small", ` · ${formatBytes(file.size)}`));
      info.appendChild(txt);
      const removeBtn = el("button", "btn btn-ghost btn-sm", "Remove");
      removeBtn.type = "button";
      removeBtn.addEventListener("click", () => {
        state.compareFiles.splice(idx, 1);
        renderCompareInputs();
      });
      chip.appendChild(info);
      chip.appendChild(removeBtn);
      filesList.appendChild(chip);
    });

    const textsWrap = $("compare-text-entries");
    clearNode(textsWrap);
    state.compareTexts.forEach((entry, idx) => {
      const card = el("div", "compare-entry-card");
      const top = el("div", "field-row");
      const titleInput = el("input", "text-input");
      titleInput.type = "text";
      titleInput.placeholder = `Notice ${idx + 1} label`;
      titleInput.setAttribute("aria-label", `Notice ${idx + 1} title`);
      titleInput.value = entry.title;
      titleInput.addEventListener("input", (e) => { entry.title = e.target.value; });

      const removeBtn = el("button", "btn btn-ghost btn-sm", "Remove");
      removeBtn.type = "button";
      removeBtn.setAttribute("aria-label", `Remove notice ${idx + 1}`);
      removeBtn.addEventListener("click", () => {
        state.compareTexts.splice(idx, 1);
        renderCompareInputs();
      });
      top.appendChild(titleInput);
      top.appendChild(removeBtn);

      const area = el("textarea", "text-area mt-sm");
      area.rows = 4;
      area.placeholder = "Paste notice text to compare…";
      area.setAttribute("aria-label", `Notice ${idx + 1} text`);
      area.value = entry.text;
      area.addEventListener("input", (e) => { entry.text = e.target.value; });

      card.appendChild(top);
      card.appendChild(area);
      textsWrap.appendChild(card);
    });
  }

  function renderComparison(comparison, sources) {
    state.lastComparison = comparison;
    state.lastComparisonSources = sources || [];
    const isDemo = Boolean(comparison.is_demo);

    $("cmp-demo-banner").classList.toggle("hidden", !isDemo);
    const srcBadge = $("cmp-source-badge");
    srcBadge.textContent = isDemo ? "DEMO DATA" : "LIVE GEMMA 4";
    srcBadge.className = isDemo ? "badge badge-demo" : "badge badge-teal";
    $("print-compare-meta-line").textContent = `${isDemo ? "DEMO DATA" : "Live Gemma 4"} · ${new Date().toLocaleString()}`;

    const banner = $("cmp-banner");
    const conflicts = comparison.conflicts || [];
    if (conflicts.length > 0) {
      banner.className = "card alert-card alert-error";
      $("cmp-banner-title").textContent = `${conflicts.length} Potential Conflict${conflicts.length > 1 ? "s" : ""} Found`;
    } else {
      banner.className = "card alert-card alert-ok";
      $("cmp-banner-title").textContent = "No Direct Conflicts Found";
    }
    const sourceNames = (sources || []).map((s) => s.title).join(" · ");
    $("cmp-sources-meta").textContent = `Compared ${comparison.notice_count} notices (${sourceNames}) · ${comparison.model}`;

    const hasEn = Boolean(comparison.overview_en);
    const hasHi = Boolean(comparison.overview_hi);
    $("cmp-overview-en-card").classList.toggle("hidden", !hasEn);
    $("cmp-overview-hi-card").classList.toggle("hidden", !hasHi);
    if (hasEn) $("cmp-overview-en").textContent = comparison.overview_en;
    if (hasHi) $("cmp-overview-hi").textContent = comparison.overview_hi;

    const list = $("cmp-conflicts-list");
    clearNode(list);
    if (!conflicts.length) {
      list.appendChild(el("p", "empty-state", "No contradictory claims were detected across these notices."));
    } else {
      conflicts.forEach((c) => {
        const card = el("div", `conflict-card ${c.severity || "medium"}`);
        const top = el("div", "info-row-top");
        top.appendChild(el("strong", "", c.topic || "Difference"));
        const badgeCls = c.severity === "high" ? "badge-high" : c.severity === "low" ? "badge-low" : "badge-medium";
        top.appendChild(el("span", `badge ${badgeCls}`, `${(c.severity || "medium").toUpperCase()} severity`));
        card.appendChild(top);

        if ((c.notice_claims || []).length) {
          const grid = el("div", "claims-grid");
          c.notice_claims.forEach((claim) => {
            const box = el("div", "claim-box");
            box.appendChild(el("div", "muted small", claim.notice));
            box.appendChild(el("strong", "", claim.value));
            if (claim.source_quote) {
              box.appendChild(el("blockquote", "quote-snippet", `“${claim.source_quote}”`));
            }
            grid.appendChild(box);
          });
          card.appendChild(grid);
        }

        if (c.explanation) card.appendChild(el("p", "mt-sm", c.explanation));
        if (c.recommended_action) {
          const act = el("p", "info-detail mt-sm");
          act.appendChild(el("strong", "", "What to do: "));
          act.appendChild(document.createTextNode(c.recommended_action));
          card.appendChild(act);
        }
        list.appendChild(card);
      });
    }

    renderBullets($("cmp-updates-list"), comparison.updates_or_changes, "No clear date revisions noted.");
    renderBullets($("cmp-common-list"), comparison.common_facts, "No common overlapping facts identified.");
    renderBullets($("cmp-missing-list"), comparison.missing_or_uncertain, "No major uncertainties flagged.");
    $("cmp-recommendation").textContent = comparison.final_recommendation || "Confirm any unclear details with your department office.";

    const cmpResultsEl = $("compare-results");
    cmpResultsEl.classList.remove("hidden");
    if (window.CampusLensMotion) window.CampusLensMotion.animateResults(cmpResultsEl);
  }

  async function handleCompareSubmit(event) {
    if (event) event.preventDefault();
    if (state.compareInFlight) return;
    hideError("compare");
    $("compare-results").classList.add("hidden");

    const nonEmptyTexts = state.compareTexts
      .filter((entry) => entry.text.trim().length > 0)
      .map((entry, idx) => ({
        title: entry.title.trim() || `Pasted Notice ${idx + 1}`,
        text: entry.text.trim()
      }));

    if (state.compareFiles.length + nonEmptyTexts.length < 2) {
      showError("compare", "Need at least 2 notices", "Add 2 to 4 PDF/image files or pasted notices before comparing.");
      return;
    }

    const language = $("compare-language").value;
    const maxPages = $("analyze-max-pages").value;
    const ocrLang = $("analyze-ocr-lang").value;

    state.compareInFlight = true;
    $("compare-btn").disabled = true;
    $("compare-retry-btn").disabled = true;
    $("compare-add-files-btn").disabled = true;
    $("compare-add-text-btn").disabled = true;
    $("compare-clear-btn").disabled = true;
    const controller = new AbortController();
    state.compareAbortController = controller;
    setLoading("compare", true);
    try {
      let noticesPayload = [];
      if (state.compareFiles.length > 0) {
        // Extract & cache each file once so retrying a failed comparison never re-runs OCR.
        for (const f of state.compareFiles) {
          const cacheKey = fileCacheId(f, maxPages, ocrLang);
          let cached = state.compareExtractionCache.get(cacheKey);
          if (!cached) {
            const fd = new FormData();
            fd.append("file", f);
            fd.append("max_pages", maxPages);
            fd.append("ocr_lang", ocrLang);
            const exRes = await fetch("/api/extract", { method: "POST", body: fd, signal: controller.signal });
            const exData = await safeReadJson(exRes);
            if (!exRes.ok || !exData.ok) {
              showError(
                "compare",
                exData.code === "TESSERACT_NOT_INSTALLED" ? "Tesseract OCR Not Installed" : "Extraction Error",
                `[${f.name}] ${exData.error || "Could not extract text."}`,
                {
                  steps: exData.setup_steps || [],
                  offerDemo: exData.code === "TESSERACT_NOT_INSTALLED"
                }
              );
              if (exData.code === "TESSERACT_NOT_INSTALLED") $("ocr-setup-drawer").classList.remove("hidden");
              return;
            }
            cached = exData.extraction;
            state.compareExtractionCache.set(cacheKey, cached);
          }
          noticesPayload.push({ title: cached.filename || f.name, text: cached.text });
        }
      }
      nonEmptyTexts.forEach((item) => noticesPayload.push(item));

      const res = await fetch("/api/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notices: noticesPayload, language }),
        signal: controller.signal
      });
      const data = await safeReadJson(res);
      if (!res.ok || !data.ok) {
        const offerDemo = ["SERVICE_UNAVAILABLE_503", "SERVICE_TIMEOUT_504", "RATE_LIMITED", "API_KEY_MISSING", "NETWORK_ERROR", "SERVER_ERROR", "TESSERACT_NOT_INSTALLED"].includes(data.code);
        const title = data.code === "TESSERACT_NOT_INSTALLED"
          ? "Tesseract OCR Not Installed"
          : data.code === "SERVICE_UNAVAILABLE_503"
          ? "Gemma 4 Temporarily Unavailable (HTTP 503)"
          : data.code === "SERVICE_TIMEOUT_504"
          ? "Gemma 4 Request Timed Out (HTTP 504)"
          : data.code === "RATE_LIMITED"
          ? "Gemma 4 Rate Limit Reached (HTTP 429)"
          : "Comparison Error";
        showError("compare", title, data.error, {
          steps: data.setup_steps || [],
          retryable: Boolean(data.retryable),
          onRetry: () => handleCompareSubmit(null),
          offerDemo
        });
        if (data.code === "TESSERACT_NOT_INSTALLED") $("ocr-setup-drawer").classList.remove("hidden");
        return;
      }
      renderComparison(data.comparison, data.sources);
      showToast("Comparison complete via Gemma 4.", "ok");
      $("compare-results").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      if (err && err.name === "AbortError") {
        showToast("Comparison cancelled. Extracted text remains cached.");
      } else {
        showError("compare", "Connection Error", "Could not reach the Flask server. Click Retry once the server is running.", {
          retryable: true,
          onRetry: () => handleCompareSubmit(null),
          offerDemo: true
        });
      }
    } finally {
      state.compareAbortController = null;
      state.compareInFlight = false;
      setLoading("compare", false);
      $("compare-btn").disabled = false;
      $("compare-retry-btn").disabled = false;
      $("compare-add-files-btn").disabled = false;
      $("compare-add-text-btn").disabled = false;
      $("compare-clear-btn").disabled = false;
    }
  }

  // Smart Search (original-case snippets + safe <mark> highlights)
  function renderSearchResults() {
    const query = $("search-query").value.trim();
    const queryLower = query.toLowerCase();
    const category = $("search-category").value;
    const origin = $("search-origin").value;

    const matches = state.history.filter((item) => {
      if (category && item.category !== category) return false;
      if (origin === "live" && item.is_demo) return false;
      if (origin === "demo" && !item.is_demo) return false;
      if (!queryLower) return true;
      return (item.searchText || "").includes(queryLower);
    });

    $("search-results-meta").textContent = state.history.length === 0
      ? "No notices in this session yet. Analyze a notice or click 'Include Demo Notices' to try Smart Search."
      : `Showing ${matches.length} of ${state.history.length} session notice(s).`;

    const list = $("search-results-list");
    clearNode(list);
    if (!matches.length) {
      const card = el("div", "card empty-state-box");
      card.appendChild(el("p", "empty-state", state.history.length ? "No notices matched your search filters." : "Your session search index is currently empty."));
      list.appendChild(card);
      return;
    }

    matches.forEach((item) => {
      const row = el("div", "result-list-item");
      const info = el("div");
      info.style.flex = "1";
      const badges = el("div", "badge-row");
      badges.appendChild(el("span", item.is_demo ? "badge badge-demo" : "badge badge-teal", item.data_source));
      badges.appendChild(el("span", "badge badge-accent", item.category));
      if (item.announcement_date && item.announcement_date !== "Not Mentioned") {
        badges.appendChild(el("span", "badge badge-neutral", item.announcement_date));
      }
      info.appendChild(badges);

      const titleEl = el("h4");
      appendHighlightedText(titleEl, item.title, query);
      info.appendChild(titleEl);

      const fullRaw = item.rawSearchText || item.analysis.summary_en || item.analysis.summary_hi || "";
      let snippet = (item.analysis.summary_en || item.analysis.summary_hi || fullRaw).slice(0, 190);
      if (queryLower) {
        const idx = fullRaw.toLowerCase().indexOf(queryLower);
        if (idx >= 0) {
          const start = Math.max(0, idx - 50);
          snippet = `${start > 0 ? "…" : ""}${fullRaw.slice(start, start + 170)}${start + 170 < fullRaw.length ? "…" : ""}`;
        }
      }
      const p = el("p");
      appendHighlightedText(p, snippet, query);
      info.appendChild(p);

      const openBtn = el("button", "btn btn-secondary btn-sm", "Open Analysis");
      openBtn.type = "button";
      openBtn.addEventListener("click", () => {
        switchMode("analyze");
        if (item.extraction) renderExtraction(item.extraction);
        renderAnalysis(item.analysis, item.extraction, false);
        $("analysis-results").scrollIntoView({ behavior: "smooth", block: "start" });
      });

      row.appendChild(info);
      row.appendChild(openBtn);
      list.appendChild(row);
    });
  }

  // Session History View
  function renderHistory() {
    const list = $("history-list");
    clearNode(list);
    if (!state.history.length) {
      list.appendChild(el("p", "empty-state", "No notices analyzed in this browser session yet."));
      return;
    }

    state.history.forEach((item, idx) => {
      const row = el("div", "result-list-item");
      const info = el("div");
      const badges = el("div", "badge-row");
      badges.appendChild(el("span", item.is_demo ? "badge badge-demo" : "badge badge-teal", item.data_source));
      badges.appendChild(el("span", "badge badge-accent", item.category));
      badges.appendChild(el("span", "badge badge-outline", item.timestamp));
      info.appendChild(badges);
      info.appendChild(el("h4", "", item.title));
      info.appendChild(el("p", "", `Date: ${item.announcement_date} · Source: ${item.analysis.source_filename || "Notice"}`));

      const actions = el("div", "inline-actions");
      const openBtn = el("button", "btn btn-secondary btn-sm", "Open");
      openBtn.type = "button";
      openBtn.addEventListener("click", () => {
        switchMode("analyze");
        if (item.extraction) renderExtraction(item.extraction);
        renderAnalysis(item.analysis, item.extraction, false);
        $("analysis-results").scrollIntoView({ behavior: "smooth", block: "start" });
      });
      const removeBtn = el("button", "btn btn-ghost btn-sm", "Remove");
      removeBtn.type = "button";
      removeBtn.addEventListener("click", () => {
        state.history.splice(idx, 1);
        saveHistory();
        renderHistory();
        renderSearchResults();
        showToast("Removed from session history.");
      });
      actions.appendChild(openBtn);
      actions.appendChild(removeBtn);

      row.appendChild(info);
      row.appendChild(actions);
      list.appendChild(row);
    });
  }

  // Event Wiring
  function init() {
    loadHistory();
    loadHealthStatus();

    // Prevent accidental tab navigation if user drops a PDF slightly outside the dropzone
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => e.preventDefault());

    $("tab-analyze").addEventListener("click", () => switchMode("analyze"));
    $("tab-compare").addEventListener("click", () => switchMode("compare"));
    $("tab-search").addEventListener("click", () => switchMode("search"));
    $("tab-history").addEventListener("click", () => switchMode("history"));

    $("input-tab-file").addEventListener("click", () => switchInputMode("file"));
    $("input-tab-text").addEventListener("click", () => switchInputMode("text"));

    $("demo-mode-btn").addEventListener("click", () => {
      const hidden = $("demo-drawer").classList.toggle("hidden");
      $("demo-mode-btn").setAttribute("aria-expanded", String(!hidden));
    });
    $("hero-try-demo-btn").addEventListener("click", () => openDemoNotice("demo-exam-2026"));
    $("close-demo-btn").addEventListener("click", () => {
      $("demo-drawer").classList.add("hidden");
      $("demo-mode-btn").setAttribute("aria-expanded", "false");
    });
    document.querySelectorAll(".demo-load-notice").forEach((btn) => {
      btn.addEventListener("click", () => openDemoNotice(btn.dataset.demoId));
    });
    $("demo-load-compare-btn").addEventListener("click", openDemoComparison);
    $("open-demo-compare-btn").addEventListener("click", openDemoComparison);
    $("analyze-open-demo-btn").addEventListener("click", () => openDemoNotice("demo-exam-2026"));
    $("compare-open-demo-btn").addEventListener("click", openDemoComparison);

    $("ocr-status-pill").addEventListener("click", () => {
      const hidden = $("ocr-setup-drawer").classList.toggle("hidden");
      $("ocr-status-pill").setAttribute("aria-expanded", String(!hidden));
    });
    $("close-setup-btn").addEventListener("click", () => {
      $("ocr-setup-drawer").classList.add("hidden");
      $("ocr-status-pill").setAttribute("aria-expanded", "false");
    });

    // Cancel active in-flight requests cleanly via AbortController
    $("analyze-cancel-btn").addEventListener("click", () => {
      if (state.analyzeAbortController) state.analyzeAbortController.abort();
    });
    $("compare-cancel-btn").addEventListener("click", () => {
      if (state.compareAbortController) state.compareAbortController.abort();
    });

    // Keyboard navigation (ArrowLeft / ArrowRight / Home / End) for all tablists
    document.querySelectorAll('[role="tablist"]').forEach((tablist) => {
      tablist.addEventListener("keydown", (e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
        const idx = tabs.indexOf(document.activeElement);
        if (idx === -1 || !tabs.length) return;
        e.preventDefault();
        let nextIdx = idx;
        if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
        else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (e.key === "Home") nextIdx = 0;
        else if (e.key === "End") nextIdx = tabs.length - 1;
        tabs[nextIdx].focus();
        tabs[nextIdx].click();
      });
    });

    // Dropzone
    const dropzone = $("dropzone");
    const fileInput = $("notice-file-input");
    dropzone.addEventListener("click", () => fileInput.click());
    dropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files[0]) setSelectedFile(fileInput.files[0]);
    });
    ["dragenter", "dragover"].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        if (!dropzone.classList.contains("dragover") && window.CampusLensMotion) {
          window.CampusLensMotion.animateDropzoneState(dropzone, true);
        }
        dropzone.classList.add("dragover");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        if (dropzone.classList.contains("dragover") && window.CampusLensMotion) {
          window.CampusLensMotion.animateDropzoneState(dropzone, false);
        }
        dropzone.classList.remove("dragover");
      });
    });
    dropzone.addEventListener("drop", (e) => {
      if (e.dataTransfer.files && e.dataTransfer.files[0]) setSelectedFile(e.dataTransfer.files[0]);
    });
    $("clear-file-btn").addEventListener("click", () => setSelectedFile(null));

    // Animated English / Hindi summary switcher pills
    document.querySelectorAll(".lang-pill").forEach((pill) => {
      pill.addEventListener("click", () => applySummaryLanguageView(pill.dataset.langView, true));
    });
    // Subtle pulse feedback when changing output language dropdown
    $("analyze-language").addEventListener("change", (e) => {
      if (window.CampusLensMotion) window.CampusLensMotion.animateChecklistPop(e.target);
    });

    $("load-sample-btn").addEventListener("click", () => {
      $("paste-title").value = "Odd Semester Exam Form Notice (Sample Text)";
      $("paste-text").value = SAMPLE_NOTICE_TEXT;
      showToast("Sample text loaded into editor.");
    });

    $("extract-only-btn").addEventListener("click", handleExtractOnly);
    $("analyze-form").addEventListener("submit", handleAnalyzeSubmit);

    // Exports
    $("copy-extracted-btn").addEventListener("click", () => {
      copyTextToClipboard($("extraction-text").textContent, $("copy-extracted-btn"), "Copy Text", "Extracted text copied.");
    });
    $("toggle-extracted-btn").addEventListener("click", () => {
      const hidden = $("extraction-body").classList.toggle("hidden");
      $("toggle-extracted-btn").textContent = hidden ? "Show" : "Hide";
      $("toggle-extracted-btn").setAttribute("aria-expanded", String(!hidden));
    });
    $("copy-summary-btn").addEventListener("click", () => {
      copyTextToClipboard(buildSummaryTextForExport(), $("copy-summary-btn"), "Copy Summary", "Notice summary copied.");
    });
    $("download-txt-btn").addEventListener("click", () => {
      if (!state.lastAnalysis) return;
      const slug = (state.lastAnalysis.title || "notice").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
      downloadBlob(buildSummaryTextForExport(), `campuslens-${slug}.txt`, "text/plain;charset=utf-8");
    });
    $("download-json-btn").addEventListener("click", () => {
      if (!state.lastAnalysis) return;
      const slug = (state.lastAnalysis.title || "notice").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
      downloadBlob(JSON.stringify(state.lastAnalysis, null, 2), `campuslens-${slug}.json`, "application/json;charset=utf-8");
    });
    $("print-btn").addEventListener("click", () => window.print());

    $("copy-compare-btn").addEventListener("click", () => {
      copyTextToClipboard(buildComparisonTextForExport(), $("copy-compare-btn"), "Copy Report", "Comparison report copied.");
    });
    $("print-compare-btn").addEventListener("click", () => window.print());

    // Compare controls
    $("compare-add-files-btn").addEventListener("click", () => $("compare-files-input").click());
    $("compare-files-input").addEventListener("change", (e) => {
      const remaining = MAX_COMPARE_NOTICES - totalCompareCount();
      const incoming = Array.from(e.target.files || []);
      const valid = [];
      const errors = [];
      incoming.forEach((f) => {
        const err = validateClientFile(f);
        if (err) errors.push(err);
        else valid.push(f);
      });
      if (errors.length) showError("compare", "Invalid File(s)", errors.join(" "));
      else if (valid.length > remaining) showError("compare", "Limit reached", `You can compare up to ${MAX_COMPARE_NOTICES} notices at once.`);
      else hideError("compare");
      valid.slice(0, Math.max(0, remaining)).forEach((f) => state.compareFiles.push(f));
      e.target.value = "";
      renderCompareInputs();
    });
    $("compare-add-text-btn").addEventListener("click", () => {
      if (totalCompareCount() >= MAX_COMPARE_NOTICES) {
        showError("compare", "Limit reached", `You can compare up to ${MAX_COMPARE_NOTICES} notices at once.`);
        return;
      }
      hideError("compare");
      state.compareTextCounter += 1;
      state.compareTexts.push({ title: `Notice ${state.compareTextCounter}`, text: "" });
      renderCompareInputs();
    });
    $("load-compare-sample-btn").addEventListener("click", () => {
      hideError("compare");
      state.compareFiles = [];
      state.compareTexts = SAMPLE_CONFLICT_PAIR.map((item) => ({ title: item.title, text: item.text }));
      renderCompareInputs();
      showToast("Loaded sample conflict pair.");
    });
    $("compare-clear-btn").addEventListener("click", () => {
      state.compareFiles = [];
      state.compareTexts = [];
      renderCompareInputs();
      hideError("compare");
      $("compare-results").classList.add("hidden");
      showToast("Cleared comparison entries.");
    });
    $("compare-form").addEventListener("submit", handleCompareSubmit);

    // Search & History controls
    $("search-query").addEventListener("input", renderSearchResults);
    $("search-category").addEventListener("change", renderSearchResults);
    $("search-origin").addEventListener("change", renderSearchResults);
    $("search-load-demo-btn").addEventListener("click", async () => {
      try {
        const bundle = await ensureDemoBundle();
        bundle.notices.forEach((n) => recordAnalysisInHistory(n.analysis, {
          filename: n.filename,
          file_type: "demo",
          text: n.raw_text,
          page_count: 1,
          processed_pages: 1,
          warnings: ["DEMO DATA — Predefined sample notice."]
        }));
        showToast("Demo notices added to session search.", "warn");
      } catch (err) {
        $("search-results-meta").textContent = err.message;
      }
    });
    $("clear-history-btn").addEventListener("click", () => {
      state.history = [];
      saveHistory();
      renderHistory();
      renderSearchResults();
      showToast("Session history cleared.");
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
