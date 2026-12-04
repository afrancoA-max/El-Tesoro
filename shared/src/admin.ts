// Módulo 08 — Panel admin. Tipos de las respuestas de `/api/admin/*`,
// separados de shared/src/catalog.ts y order.ts (los tipos públicos) porque
// el admin necesita campos que el catálogo/pedido público nunca expone
// (costos internos de auditoría, historial, umbral de stock bajo editable).

import { Role } from "./auth";
import { OrderAddressSnapshot, OrderStatus, ShippingMethodCode } from "./order";

/// Roles asignables desde "Mantenimiento de usuarios" — nunca `customer` ni
/// `wholesale` (cuentas de cliente, se dan de alta desde /cuenta/registro o
/// el futuro portal mayorista, no desde aquí).
export const ASSIGNABLE_INTERNAL_ROLES: Extract<Role, "admin" | "staff" | "operador" | "servicio_cliente">[] = [
  "admin",
  "staff",
  "operador",
  "servicio_cliente",
];

export interface AdminUserView {
  id: string;
  email: string;
  nombre: string;
  role: Role;
  activo: boolean;
  createdAt: string;
}

export interface AdminCategoryView {
  id: string;
  slug: string;
  nombre: string;
  descripcion: string | null;
  imagenUrl: string | null;
  orden: number;
  parentId: string | null;
  productCount: number;
}

export interface AdminProductImageView {
  id: string;
  url: string;
  orden: number;
  textoAlternativo: string | null;
  variantId: string | null;
}

export interface AdminVariantView {
  id: string;
  sku: string;
  activo: boolean;
  precio: string;
  precioComparativo: string | null;
  cantidadDisponible: number;
  cantidadReservada: number;
  umbralStockBajo: number;
}

export interface AdminProductView {
  id: string;
  slug: string;
  nombre: string;
  descripcionCorta: string | null;
  descripcionLarga: string | null;
  marca: string | null;
  estado: "activo" | "borrador" | "descontinuado";
  categoriaId: string;
  categoriaNombre: string;
  externalSource: string | null;
  syncedAt: string | null;
  /** Sync AET: código interno del ERP (sourceCode), se repite entre productos. */
  codigoInterno: string | null;
  /** Sync AET: "pendientes de completar" (ver MotivoPendiente). */
  motivosPendientes: string[];
  /** Null = usa el valor general `venta_minima_default`. */
  cantidadMinimaVenta: number | null;
  images: AdminProductImageView[];
  variants: AdminVariantView[];
  createdAt: string;
  updatedAt: string;
}

export interface AdminProductSummaryView {
  id: string;
  slug: string;
  nombre: string;
  marca: string | null;
  estado: "activo" | "borrador" | "descontinuado";
  categoriaNombre: string;
  imagenPrincipal: string | null;
  variantCount: number;
  externalSource: string | null;
  codigoInterno: string | null;
  motivosPendientes: string[];
}

export interface InventoryAdjustmentReason {
  codigo: "recepcion" | "merma" | "correccion";
  etiqueta: string;
}

export const INVENTORY_ADJUSTMENT_REASONS: InventoryAdjustmentReason[] = [
  { codigo: "recepcion", etiqueta: "Recepción de mercadería" },
  { codigo: "merma", etiqueta: "Merma / daño" },
  { codigo: "correccion", etiqueta: "Corrección de conteo" },
];

export interface AdminInventoryItemView {
  variantId: string;
  sku: string;
  productoNombre: string;
  productoSlug: string;
  categoria: string;
  cantidadDisponible: number;
  cantidadReservada: number;
  umbralStockBajo: number;
  stockBajo: boolean;
}

export interface InventoryAdjustmentView {
  id: string;
  variantId: string;
  delta: number;
  motivo: string;
  cantidadResultante: number;
  adminNombre: string;
  createdAt: string;
}

export interface OrderStatusHistoryEntryView {
  id: string;
  estadoAnterior: OrderStatus | null;
  estadoNuevo: OrderStatus;
  motivo: string | null;
  adminNombre: string | null;
  createdAt: string;
}

export interface AdminOrderSummaryView {
  id: string;
  numero: string;
  estado: OrderStatus;
  clienteNombre: string;
  clienteEmail: string | null;
  total: string;
  createdAt: string;
  pagadoEn: string | null;
}

export interface AdminOrderDetailView extends AdminOrderSummaryView {
  facturacionNit: string;
  facturacionNombre: string;
  metodoEnvioCodigo: ShippingMethodCode;
  metodoEnvioNombre: string;
  direccionEnvio: OrderAddressSnapshot | null;
  guiaEnvio: string | null;
  motivoCancelacion: string | null;
  /// Módulo 10: cotización de la que nació el pedido (null si vino del checkout).
  cotizacion: { id: string; numero: string } | null;
  items: {
    id: string;
    nombreProducto: string;
    sku: string;
    cantidad: number;
    precioUnitario: string;
    subtotal: string;
  }[];
  historial: OrderStatusHistoryEntryView[];
}

export interface SalesReportRangeTotals {
  totalVentas: string;
  cantidadOrdenes: number;
  unidadesVendidas: number;
}

export interface SalesReportByDay {
  fecha: string;
  totalVentas: string;
  cantidadOrdenes: number;
}

export interface SalesReportTopProduct {
  productoNombre: string;
  sku: string;
  unidadesVendidas: number;
  totalVentas: string;
}

export interface SalesReportByCategory {
  categoriaNombre: string;
  totalVentas: string;
  unidadesVendidas: number;
}

export interface SalesReportView {
  desde: string;
  hasta: string;
  totales: SalesReportRangeTotals;
  porDia: SalesReportByDay[];
  productosTop: SalesReportTopProduct[];
  porCategoria: SalesReportByCategory[];
}

export interface CatalogImportSummaryView {
  filas: number;
  productosNuevos: number;
  productosActualizados: number;
  rechazadas: { fila: number; codigo: string; descripcion: string; motivo: string }[];
  advertencias: { fila: number; codigo: string; mensaje: string }[];
}

// ---------------------------------------------------------------------------
// Sincronización con el API del ERP (AET Corp).
// ---------------------------------------------------------------------------

export type SyncTypeView = "catalogo" | "existencias";
export type SyncRunStatusView = "en_curso" | "completada" | "abortada" | "fallida";

/** Motivos por los que un producto del ERP queda en borrador (o pendiente). */
export type MotivoPendiente =
  | "sin_precio"
  | "sin_foto"
  | "unidad_venta_invalida"
  | "inactivo_en_erp"
  | "sin_categoria_detallada"
  | "precio_temporal";

export const MOTIVO_PENDIENTE_ETIQUETAS: Record<MotivoPendiente, string> = {
  sin_precio: "Sin precio",
  sin_foto: "Sin foto",
  unidad_venta_invalida: "Unidad de venta inválida",
  inactivo_en_erp: "Inactivo en el ERP",
  sin_categoria_detallada: "Sin categoría detallada (solo línea)",
  precio_temporal: "Precio temporal (el ERP no tiene precio)",
};

export interface SyncRunView {
  id: string;
  tipo: SyncTypeView;
  origen: "programada" | "manual" | "cli";
  estado: SyncRunStatusView;
  dryRun: boolean;
  forzada: boolean;
  descargaCompleta: boolean;
  creados: number;
  actualizados: number;
  sinCambios: number;
  desactivados: number;
  despublicados: number;
  pendientesPorMotivo: Partial<Record<MotivoPendiente, number>>;
  errores: { ref: string; mensaje: string }[];
  alertas: string[];
  resumen: Record<string, number | string | boolean>;
  iniciadaPor: string | null;
  iniciadaEn: string;
  terminadaEn: string | null;
}

export interface SyncStatusView {
  ultimaCatalogo: SyncRunView | null;
  ultimaExistencias: SyncRunView | null;
  enCurso: SyncRunView | null;
  /** "inprocess" (local) o "cloudrun_job" (GCP): solo informativo para el panel. */
  disparador: string;
  /** Precio temporal para productos sin precio en el ERP ("150.00"), o null si está apagado. */
  precioTemporal: string | null;
  /** true = la tienda oculta los productos sin existencia (siguen activos en el panel). */
  ocultarSinExistencia: boolean;
}
