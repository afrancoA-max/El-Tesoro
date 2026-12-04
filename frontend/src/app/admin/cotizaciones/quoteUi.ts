import type { QuoteStatus } from "@el-tesoro/shared";

export const QUOTE_BADGE: Record<QuoteStatus, "neutral" | "gold" | "navy" | "success" | "danger"> = {
  recibida: "danger",
  en_revision: "neutral",
  cotizada: "gold",
  aceptada: "gold",
  pago_pendiente: "gold",
  pagada: "navy",
  despachada: "navy",
  cerrada: "success",
  vencida: "neutral",
  rechazada: "neutral",
};

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("es-GT", { year: "numeric", month: "short", day: "numeric" });
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("es-GT", { dateStyle: "medium", timeStyle: "short" });
}
