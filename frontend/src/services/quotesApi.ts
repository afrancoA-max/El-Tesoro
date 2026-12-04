import type { QuoteCreatedView, QuotePublicView } from "@el-tesoro/shared";
import { apiRequest } from "./httpClient";

// Módulo 10 — cotizaciones del lado del cliente (invitado permitido).

export interface CreateQuoteInput {
  contacto: { nombre: string; empresa?: string; nit?: string; telefono: string; email: string };
  recogerEnTienda: boolean;
  entrega?: { departamento: string; municipio: string; direccion: string; referencia?: string };
  comentarios?: string;
  turnstileToken?: string;
}

export function createQuote(input: CreateQuoteInput) {
  return apiRequest<{ quote: QuoteCreatedView }>("/quotes", { method: "POST", body: JSON.stringify(input) });
}

function tokenQs(token: string): string {
  return `?token=${encodeURIComponent(token)}`;
}

export function fetchPublicQuote(numero: string, token: string) {
  return apiRequest<{ quote: QuotePublicView }>(`/quotes/${encodeURIComponent(numero)}${tokenQs(token)}`);
}

export function acceptPublicQuote(numero: string, token: string) {
  return apiRequest<{ quote: QuotePublicView }>(`/quotes/${encodeURIComponent(numero)}/accept${tokenQs(token)}`, { method: "POST" });
}

export function publicQuotePdfUrl(numero: string, token: string): string {
  return `/api/quotes/${encodeURIComponent(numero)}/pdf${tokenQs(token)}`;
}
