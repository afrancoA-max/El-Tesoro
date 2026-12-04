// Módulo 10 — Cotizaciones (docs/plan/10-cotizaciones.md). Tipos compartidos
// entre la API (`/api/quotes`, `/api/admin/quotes`) y el frontend (formulario
// de solicitud, página pública de consulta y panel admin).

import { OrderStatus } from "./order";

/// Lista completa del plan (decisión del 2026-12-04). `pagada` es el punto
/// en que nace el pedido operativo; `despachada` y `cerrada` siguen al
/// pedido (enviado/entregado). `vencida` y `rechazada` son terminales
/// alternos (`vencida` se puede reactivar explícitamente).
export type QuoteStatus =
  | "recibida"
  | "en_revision"
  | "cotizada"
  | "aceptada"
  | "pago_pendiente"
  | "pagada"
  | "despachada"
  | "cerrada"
  | "vencida"
  | "rechazada";

export const QUOTE_STATUSES: QuoteStatus[] = [
  "recibida",
  "en_revision",
  "cotizada",
  "aceptada",
  "pago_pendiente",
  "pagada",
  "despachada",
  "cerrada",
  "vencida",
  "rechazada",
];

export const QUOTE_STATUS_LABEL: Record<QuoteStatus, string> = {
  recibida: "Recibida",
  en_revision: "En revisión",
  cotizada: "Cotizada",
  aceptada: "Aceptada",
  pago_pendiente: "Pago pendiente",
  pagada: "Pagada",
  despachada: "Despachada",
  cerrada: "Cerrada",
  vencida: "Vencida",
  rechazada: "Rechazada",
};

export type QuotePaymentMethod = "transferencia" | "deposito" | "link_pago";

export const QUOTE_PAYMENT_METHOD_LABEL: Record<QuotePaymentMethod, string> = {
  transferencia: "Transferencia bancaria",
  deposito: "Depósito con boleta",
  link_pago: "Link de pago",
};

/// Estados en los que el personal puede editar líneas, precios, envío y
/// vigencia (después de enviada, hay que volverla a revisión para editar).
export const QUOTE_EDITABLE_STATUSES: QuoteStatus[] = ["recibida", "en_revision"];

/// Estados desde los que se puede registrar el pago (y convertir a pedido).
export const QUOTE_PAYABLE_STATUSES: QuoteStatus[] = ["cotizada", "aceptada", "pago_pendiente"];

export interface QuoteDeliveryAddress {
  departamento: string;
  municipio: string;
  direccion: string;
  referencia: string | null;
}

export interface BankAccount {
  banco: string;
  tipoCuenta: string;
  numeroCuenta: string;
  nombreCuenta: string;
}

/// Ajustes de cotización editables desde el panel (tabla `settings`).
export interface QuoteSettingsView {
  vigenciaDiasPorDefecto: number;
  cuentasBancarias: BankAccount[];
  /// Texto libre bajo las cuentas (ej. "Envía la boleta a ventas@...").
  instruccionesPago: string;
}

export interface QuoteItemView {
  id: string;
  variantId: string | null;
  nombreProducto: string;
  sku: string;
  imagenUrl: string | null;
  atributos: { tipo: string; valor: string }[];
  cantidad: number;
  precioCatalogo: string;
  precioUnitario: string;
  subtotal: string;
}

/// Lo que ve el cliente en la página pública (`/cotizacion/{numero}?token=`).
export interface QuotePublicView {
  numero: string;
  estado: QuoteStatus;
  createdAt: string;
  contactoNombre: string;
  contactoEmpresa: string | null;
  recogerEnTienda: boolean;
  direccionEntrega: QuoteDeliveryAddress | null;
  comentarios: string | null;
  items: QuoteItemView[];
  subtotal: string;
  /// null = el personal todavía no determina el envío.
  costoEnvio: string | null;
  total: string;
  vigenciaDias: number;
  vigenteHasta: string | null;
  enviadaEn: string | null;
  /// Solo mientras la cotización está por pagarse.
  linkPagoUrl: string | null;
  cuentasBancarias: BankAccount[];
  instruccionesPago: string;
  puedeAceptar: boolean;
  pedido: { numero: string; estado: OrderStatus; guiaEnvio: string | null } | null;
}

export interface QuoteCreatedView {
  numero: string;
  accessToken: string;
}

export interface AdminQuoteSummaryView {
  id: string;
  numero: string;
  estado: QuoteStatus;
  contactoNombre: string;
  contactoEmpresa: string | null;
  contactoEmail: string;
  total: string;
  costoEnvioDefinido: boolean;
  vigenteHasta: string | null;
  createdAt: string;
  pedidoNumero: string | null;
}

export interface QuoteAuditEntryView {
  id: string;
  tipo: string;
  estadoAnterior: QuoteStatus | null;
  estadoNuevo: QuoteStatus | null;
  nota: string | null;
  autor: string;
  createdAt: string;
}

export interface AdminQuoteItemView extends QuoteItemView {
  /// Stock vendible actual (disponible - reservado), para advertir antes de
  /// registrar el pago. null si la variante ya no existe.
  stockVendible: number | null;
}

export interface AdminQuoteDetailView extends Omit<AdminQuoteSummaryView, "costoEnvioDefinido"> {
  contactoNit: string | null;
  contactoTelefono: string;
  recogerEnTienda: boolean;
  direccionEntrega: QuoteDeliveryAddress | null;
  comentarios: string | null;
  items: AdminQuoteItemView[];
  subtotal: string;
  costoEnvio: string | null;
  vigenciaDias: number;
  enviadaEn: string | null;
  linkPagoUrl: string | null;
  motivoRechazo: string | null;
  publicUrl: string;
  pago: {
    metodo: QuotePaymentMethod;
    referencia: string;
    monto: string;
    fecha: string;
    registradoEn: string;
    boletas: { id: string; nombreArchivo: string; contentType: string; tamanoBytes: number }[];
  } | null;
  pedido: { id: string; numero: string; estado: OrderStatus } | null;
  bitacora: QuoteAuditEntryView[];
}
