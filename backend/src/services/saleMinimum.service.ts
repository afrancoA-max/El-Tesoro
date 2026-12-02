import { prisma } from "../config/prisma";
import { AppError } from "../utils/AppError";

// Venta mínima por producto (decisión del 2026-12-02: se hace cumplir en el
// carrito). El ERP no la tiene (`minimumSaleQuantity` siempre null), así que
// hay un valor general configurable (`venta_minima_default`, 1 por defecto)
// y cada producto puede tener el suyo desde el panel
// (`Product.cantidadMinimaVenta`).

export const SALE_MINIMUM_SETTING_KEY = "venta_minima_default";

export async function getDefaultSaleMinimum(): Promise<number> {
  const setting = await prisma.setting.findUnique({ where: { clave: SALE_MINIMUM_SETTING_KEY } });
  const value = Number(setting?.valor);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

export async function setDefaultSaleMinimum(value: number): Promise<number> {
  if (!Number.isInteger(value) || value < 1 || value > 999) {
    throw AppError.badRequest("INVALID_SALE_MINIMUM", "La venta mínima debe ser un número entero entre 1 y 999.");
  }
  await prisma.setting.upsert({
    where: { clave: SALE_MINIMUM_SETTING_KEY },
    update: { valor: String(value) },
    create: { clave: SALE_MINIMUM_SETTING_KEY, valor: String(value) },
  });
  return value;
}

export function effectiveSaleMinimum(productMinimum: number | null | undefined, defaultMinimum: number): number {
  return productMinimum && productMinimum >= 1 ? productMinimum : defaultMinimum;
}

/// Lanza si `cantidad` (la cantidad final del renglón) es menor que la venta
/// mínima del producto de esa variante.
export async function assertSaleMinimum(variantId: string, cantidad: number): Promise<void> {
  const variant = await prisma.productVariant.findUnique({
    where: { id: variantId },
    select: { product: { select: { cantidadMinimaVenta: true, nombre: true } } },
  });
  if (!variant) return;
  const minimum = effectiveSaleMinimum(variant.product.cantidadMinimaVenta, await getDefaultSaleMinimum());
  if (cantidad < minimum) {
    throw AppError.badRequest(
      "BELOW_SALE_MINIMUM",
      `La venta mínima de "${variant.product.nombre}" es de ${minimum} ${minimum === 1 ? "unidad" : "unidades"}.`,
    );
  }
}

/// Quita las claves internas (las que empiezan con "_", ej. `_origen` del
/// sync del ERP) antes de mostrar especificaciones en la tienda.
export function publicEspecificaciones(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>).filter(([k, v]) => !k.startsWith("_") && (typeof v === "string" || typeof v === "number"));
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}
