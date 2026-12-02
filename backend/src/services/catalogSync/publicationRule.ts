import type { MotivoPendiente } from "@el-tesoro/shared";

// Regla de publicación de productos del ERP: queda "activo" solo si
// status = active, precio > 0, unidad de venta válida (1 Unidad o 2 Caja) y
// al menos una foto. Si no, "borrador" con la lista de motivos.
// `sin_categoria_detallada` (producto colgado solo de su línea) es
// informativo: se reporta como pendiente pero NO impide publicar — en pruebas
// 1,269 de 1,270 activos no traen grupo.

export const BLOCKING_MOTIVOS: MotivoPendiente[] = ["inactivo_en_erp", "sin_precio", "unidad_venta_invalida", "sin_foto"];

export const VALID_SALES_UNIT_CODES = new Set(["1", "2"]);

export interface PublicationInput {
  erpActivo: boolean;
  precio: number;
  unidadVentaCodigo: string | null;
  tieneFoto: boolean;
  categoriaDetallada: boolean;
  /// El precio es el temporal configurado (el ERP trae 0): se publica, pero
  /// queda como pendiente informativo "precio_temporal".
  precioTemporal?: boolean;
}

export interface PublicationResult {
  publicable: boolean;
  motivos: MotivoPendiente[];
}

export function evaluatePublication(input: PublicationInput): PublicationResult {
  const motivos: MotivoPendiente[] = [];
  if (!input.erpActivo) motivos.push("inactivo_en_erp");
  if (!(input.precio > 0)) motivos.push("sin_precio");
  else if (input.precioTemporal) motivos.push("precio_temporal");
  if (!input.unidadVentaCodigo || !VALID_SALES_UNIT_CODES.has(input.unidadVentaCodigo)) motivos.push("unidad_venta_invalida");
  if (!input.tieneFoto) motivos.push("sin_foto");
  if (!input.categoriaDetallada) motivos.push("sin_categoria_detallada");
  return { publicable: !motivos.some((m) => BLOCKING_MOTIVOS.includes(m)), motivos };
}

export type Estado = "activo" | "borrador" | "descontinuado";

/// Estado final de un producto del ERP.
/// - Inactivo en el ERP o ausente del API → descontinuado (nunca se borra).
/// - Si una persona lo pausó a mano desde el panel (estado actual distinto
///   del último que escribió el sync, y no es "activo"), se respeta.
/// - Si no, manda la regla de publicación.
export function decideEstado(input: { erpActivo: boolean; publicable: boolean; actual: Estado | null; ultimoDelSync: Estado | null }): Estado {
  if (!input.erpActivo) return "descontinuado";
  const pausadoAMano =
    input.actual !== null && input.ultimoDelSync !== null && input.actual !== input.ultimoDelSync && input.actual !== "activo";
  if (pausadoAMano) return input.actual as Estado;
  return input.publicable ? "activo" : "borrador";
}

/// Motivos que impiden publicar desde el panel un producto del ERP. Precio y
/// foto se evalúan en vivo (el admin pudo haber subido la foto que faltaba);
/// el resto sale de lo que dejó el último sync.
export function blockingReasonsForAdminPublish(input: { motivosPendientes: string[]; tienePrecio: boolean; tieneFoto: boolean }): string[] {
  const motivos = input.motivosPendientes.filter(
    (m) => BLOCKING_MOTIVOS.includes(m as MotivoPendiente) && m !== "sin_precio" && m !== "sin_foto",
  );
  if (!input.tienePrecio) motivos.push("sin_precio");
  if (!input.tieneFoto) motivos.push("sin_foto");
  return motivos;
}
