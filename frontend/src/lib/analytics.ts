// Módulo 10 — eventos de analítica. El sitio todavía no tiene GA4/GTM
// instalado (decisión pendiente #8 del plan): este helper deja el evento
// listo para cualquiera de los dos — `dataLayer` (GTM) y `gtag` (GA4) — y
// no hace nada si ninguno está cargado.

type AnalyticsParams = Record<string, string | number | boolean | undefined>;

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

export function trackEvent(name: string, params: AnalyticsParams = {}): void {
  if (typeof window === "undefined") return;
  try {
    window.dataLayer?.push({ event: name, ...params });
    window.gtag?.("event", name, params);
  } catch {
    // La analítica nunca debe romper un flujo de compra.
  }
}
