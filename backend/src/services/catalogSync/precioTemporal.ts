import { prisma } from "../../config/prisma";
import { AppError } from "../../utils/AppError";

// Precio temporal para productos que el ERP trae con precio 0 (decisión del
// 2026-12-02): mientras el ERP de pruebas no tenga precios, se publican a un
// precio fijo para poder probar la tienda. Es una medida PROVISIONAL:
//  - vive en la tabla settings (clave `precio_temporal_sin_precio`), no en
//    código, para poder apagarla sin desplegar;
//  - cada producto que la usa queda con el pendiente "precio_temporal";
//  - apagarla (o cambiar el monto) cambia el hash de esos productos, así que
//    la siguiente corrida los reescribe solos (vuelven a borrador "sin_precio").
// NUNCA dejarla activa en producción con clientes reales.

export const PRECIO_TEMPORAL_SETTING_KEY = "precio_temporal_sin_precio";

/// null = apagado.
export async function getPrecioTemporal(): Promise<number | null> {
  const setting = await prisma.setting.findUnique({ where: { clave: PRECIO_TEMPORAL_SETTING_KEY } });
  const value = Number(setting?.valor);
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null;
}

/// `valor` null/0 apaga el precio temporal.
export async function setPrecioTemporal(valor: number | null): Promise<number | null> {
  if (valor === null || valor === 0) {
    await prisma.setting.deleteMany({ where: { clave: PRECIO_TEMPORAL_SETTING_KEY } });
    return null;
  }
  if (!Number.isFinite(valor) || valor < 0 || valor > 1_000_000) {
    throw AppError.badRequest("INVALID_TEMP_PRICE", "El precio temporal debe ser un monto positivo.");
  }
  const rounded = Math.round(valor * 100) / 100;
  await prisma.setting.upsert({
    where: { clave: PRECIO_TEMPORAL_SETTING_KEY },
    update: { valor: rounded.toFixed(2) },
    create: { clave: PRECIO_TEMPORAL_SETTING_KEY, valor: rounded.toFixed(2) },
  });
  return rounded;
}
