/// Valor de `Product.externalSource` / `Category.externalSource` para todo lo
/// que entra por el API del ERP de El Tesoro (proveedor AET Corp).
export const AET_SOURCE = "aet";

/// Convención de SKU (decisión del 2026-12-02): `AET-{id}` — el id numérico
/// del API es el identificador estable; el prefijo evita choques con SKUs
/// creados a mano en el panel. `sourceCode` NO sirve: se repite.
export const AET_SKU_PREFIX = "AET-";

export function aetSku(id: number): string {
  return `${AET_SKU_PREFIX}${id}`;
}

/// Máximo que acepta el API por página.
export const AET_PAGE_LIMIT = 500;
