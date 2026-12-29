/* CampusLens AI — Lightweight Motion animation layer (Vanilla JS)
 * Uses the official Motion JS library via CDN ESM import when online,
 * with a clean zero-error fallback to lightweight Web Animations / CSS.
 * Respects prefers-reduced-motion and never blocks core app features.
 */
(() => {
  "use strict";

  const reducedMotionQuery = window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : { matches: false };

  let motionApi = null;
  let motionLoadPromise = null;

  function prefersReducedMotion() {
    return Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  }

  function isCompactViewport() {
    return window.innerWidth <= 768;
  }

  function loadMotionLibrary() {
    if (prefersReducedMotion()) return Promise.resolve(null);
    if (motionApi) return Promise.resolve(motionApi);
    if (motionLoadPromise) return motionLoadPromise;

    motionLoadPromise = import("https://cdn.jsdelivr.net/npm/motion@11/+esm")
      .then((mod) => {
        if (mod && typeof mod.animate === "function") {
          motionApi = mod;
          return mod;
        }
        return null;
      })
      .catch(() => null);

    return motionLoadPromise;
  }

  function animateEl(el, keyframes, options = {}) {
    if (!el || prefersReducedMotion()) return;
    const {
      duration = 0.36,
      delay = 0,
      easing = [0.22, 1, 0.36, 1],
    } = options;

    if (motionApi && typeof motionApi.animate === "function") {
      try {
        motionApi.animate(el, keyframes, {
          duration,
          delay,
          ease: easing,
        });
        return;
      } catch (_) {
        // Fall through to native Web Animations API
      }
    }

    if (typeof el.animate === "function") {
      try {
        const waKeyframes = {};
        Object.keys(keyframes).forEach((prop) => {
          waKeyframes[prop] = keyframes[prop];
        });
        el.animate(waKeyframes, {
          duration: Math.round(duration * 1000),
          delay: Math.round(delay * 1000),
          easing: Array.isArray(easing)
            ? `cubic-bezier(${easing.join(",")})`
            : easing,
          fill: "both",
        });
      } catch (_) {
        // Fail silently; element stays visible
      }
    }
  }

  function animateSequence(elements, options = {}) {
    const valid = Array.from(elements || []).filter(
      (node) => node && !node.classList.contains("hidden")
    );
    if (!valid.length || prefersReducedMotion()) return;

    const travel = isCompactViewport()
      ? Math.min(options.y ?? 16, 10)
      : options.y ?? 16;
    const staggerStep = isCompactViewport()
      ? Math.min(options.stagger ?? 0.055, 0.035)
      : options.stagger ?? 0.055;
    const duration = options.duration ?? 0.42;

    if (motionApi && typeof motionApi.animate === "function" && typeof motionApi.stagger === "function") {
      try {
        motionApi.animate(
          valid,
          { opacity: [0, 1], transform: [`translateY(${travel}px)`, "translateY(0px)"] },
          {
            duration,
            delay: motionApi.stagger(staggerStep, { startDelay: options.startDelay ?? 0 }),
            ease: [0.22, 1, 0.36, 1],
          }
        );
        return;
      } catch (_) {
        // Fall through to per-element animation
      }
    }

    valid.forEach((node, idx) => {
      animateEl(
        node,
        { opacity: [0, 1], transform: [`translateY(${travel}px)`, "translateY(0px)"] },
        {
          duration,
          delay: (options.startDelay ?? 0) + idx * staggerStep,
        }
      );
    });
  }

  function runPageEntrance() {
    if (prefersReducedMotion()) return;

    const header = document.querySelector(".site-header");
    const hero = document.querySelector(".hero-panel");
    const heroPreview = document.querySelector(".hero-preview");
    const tabs = document.querySelector(".mode-tabs");
    const inputCard = document.querySelector("#panel-analyze .input-card");

    if (header) {
      animateEl(
        header,
        { opacity: [0, 1], transform: ["translateY(-10px)", "translateY(0px)"] },
        { duration: 0.35 }
      );
    }

    animateSequence([hero, tabs, inputCard], {
      y: isCompactViewport() ? 10 : 18,
      duration: 0.46,
      stagger: 0.07,
      startDelay: 0.04,
    });

    if (heroPreview && !isCompactViewport()) {
      animateEl(
        heroPreview,
        { opacity: [0, 1], transform: ["translateY(14px) scale(0.97)", "translateY(0px) scale(1)"] },
        { duration: 0.56, delay: 0.16 }
      );
    }
  }

  function animatePanel(panelEl) {
    if (!panelEl || prefersReducedMotion()) return;
    const travel = isCompactViewport() ? 8 : 12;
    animateEl(
      panelEl,
      { opacity: [0, 1], transform: [`translateY(${travel}px)`, "translateY(0px)"] },
      { duration: 0.28 }
    );
  }

  function animateDropzoneState(zoneEl, isDragging) {
    if (!zoneEl || prefersReducedMotion()) return;
    animateEl(
      zoneEl,
      {
        transform: isDragging
          ? ["scale(1)", "scale(1.015)"]
          : ["scale(1.015)", "scale(1)"],
      },
      { duration: 0.2 }
    );
  }

  function animateFileSelected(chipEl) {
    if (!chipEl || prefersReducedMotion()) return;
    animateEl(
      chipEl,
      { opacity: [0, 1], transform: ["translateY(8px) scale(0.985)", "translateY(0px) scale(1)"] },
      { duration: 0.26 }
    );
  }

  function animateLoading(cardEl) {
    if (!cardEl || prefersReducedMotion()) return;
    animateEl(
      cardEl,
      { opacity: [0, 1], transform: ["translateY(10px) scale(0.99)", "translateY(0px) scale(1)"] },
      { duration: 0.3 }
    );
  }

  function animateResults(containerEl) {
    if (!containerEl || prefersReducedMotion()) return;
    const targets = containerEl.querySelectorAll(
      ":scope > .card, :scope > .summary-grid > .card, :scope > .detail-grid > .card"
    );
    animateSequence(targets, {
      y: isCompactViewport() ? 10 : 18,
      duration: 0.4,
      stagger: 0.05,
    });
  }

  function animateLanguageSwitch(nodes, direction = 1) {
    const valid = Array.from(nodes || []).filter(
      (node) => node && !node.classList.contains("hidden")
    );
    if (!valid.length || prefersReducedMotion()) return;
    const shift = isCompactViewport() ? 6 * direction : 12 * direction;
    valid.forEach((node, idx) => {
      animateEl(
        node,
        { opacity: [0, 1], transform: [`translateX(${shift}px)`, "translateX(0px)"] },
        { duration: 0.28, delay: idx * 0.04 }
      );
    });
  }

  function animateChecklistPop(itemEl) {
    if (!itemEl || prefersReducedMotion()) return;
    animateEl(
      itemEl,
      { transform: ["scale(1)", "scale(1.018)", "scale(1)"] },
      { duration: 0.24 }
    );
  }

  function animateToast(toastEl) {
    if (!toastEl || prefersReducedMotion()) return;
    animateEl(
      toastEl,
      { opacity: [0, 1], transform: ["translateY(12px) scale(0.96)", "translateY(0px) scale(1)"] },
      { duration: 0.24 }
    );
  }

  function init() {
    loadMotionLibrary().finally(() => {
      runPageEntrance();
    });
  }

  window.CampusLensMotion = {
    prefersReducedMotion,
    runPageEntrance,
    animatePanel,
    animateDropzoneState,
    animateFileSelected,
    animateLoading,
    animateResults,
    animateLanguageSwitch,
    animateChecklistPop,
    animateToast,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
