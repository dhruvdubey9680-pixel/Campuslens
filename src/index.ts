import { Container, getContainer } from "@cloudflare/containers";

export interface Env {
  CAMPUSLENS_CONTAINER: DurableObjectNamespace<CampusLensContainer>;
  GEMINI_API_KEY: string;
  GEMMA_MODEL: string;
  OCR_LANG: string;
  MAX_PDF_PAGES: string;
  MAX_OCR_IMAGE_DIMENSION: string;
  MAX_UPLOAD_MB: string;
}

const MAX_REQUEST_BYTES = 18 * 1024 * 1024; // Slight headroom above Flask's 16 MB upload cap

/**
 * Cloudflare Container running the full CampusLens AI Flask + Gunicorn backend
 * with PyMuPDF, Pillow, and Tesseract OCR (English + Hindi).
 */
export class CampusLensContainer extends Container<Env> {
  defaultPort = 5000;
  sleepAfter = "10m";
  enableInternet = true;

  envVars = {
    HOST: "0.0.0.0",
    PORT: "5000",
    GEMMA_MODEL: this.env.GEMMA_MODEL || "gemma-4-26b-a4b-it",
    OCR_LANG: this.env.OCR_LANG || "eng",
    MAX_PDF_PAGES: this.env.MAX_PDF_PAGES || "10",
    MAX_OCR_IMAGE_DIMENSION: this.env.MAX_OCR_IMAGE_DIMENSION || "1800",
    MAX_UPLOAD_MB: this.env.MAX_UPLOAD_MB || "16",
    // Passed exclusively from Cloudflare encrypted Worker secret (never hardcoded or logged).
    GEMINI_API_KEY: this.env.GEMINI_API_KEY ?? "",
  };

  override onStart(): void {
    console.log("CampusLens AI container started.");
  }

  override onStop(): void {
    console.log("CampusLens AI container stopped.");
  }

  override onError(error: unknown): void {
    console.error("CampusLens AI container error:", error instanceof Error ? error.name : "unknown");
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const contentLength = Number(request.headers.get("content-length") || "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
      return new Response(
        JSON.stringify({
          ok: false,
          code: "FILE_TOO_LARGE",
          error: "Upload exceeds the maximum allowed size.",
        }),
        {
          status: 413,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        }
      );
    }

    try {
      // Single named instance keeps hackathon demo warm and minimizes container billing.
      const container = getContainer(env.CAMPUSLENS_CONTAINER, "campuslens-main");
      return await container.fetch(request);
    } catch {
      return new Response(
        JSON.stringify({
          ok: false,
          code: "CONTAINER_UNAVAILABLE",
          error: "CampusLens AI is starting up or temporarily unavailable. Please retry in a few seconds.",
        }),
        {
          status: 503,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        }
      );
    }
  },
};
