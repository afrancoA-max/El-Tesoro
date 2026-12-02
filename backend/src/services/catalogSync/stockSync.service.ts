import type { SyncTrigger } from "@prisma/client";
import type { SyncRunView } from "@el-tesoro/shared";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { prisma } from "../../config/prisma";
import { AET_SOURCE, aetStockSchema, createAetClientFromEnv, type AetClient, type AetStock } from "../../integrations/aet";
import { finishRun, RunReport, startRun } from "./syncRuns";

// Existencias desde el ERP (/stock: total consolidado de todas las bodegas).
// Reglas:
//  - Solo se actualiza `Inventory.cantidadDisponible` de productos que YA
//    existen (nunca crea productos).
//  - Nunca se toca `cantidadReservada` (es del checkout) ni
//    `Product.disponible` (lo mantienen los triggers de Postgres).
//  - Ventas web recientes: al pagarse un pedido se descuenta
//    `cantidadDisponible`, pero el ERP no lo sabe hasta que registra la
//    venta. Para no "devolver" esas unidades, se restan las de pedidos
//    pagados en las últimas AET_PAID_ORDERS_WINDOW_HOURS horas (24 por
//    defecto; decisión del 2026-12-02 mientras se define cómo llegan las
//    ventas web al ERP).

const PAID_STATES = ["pagado", "en_preparacion", "enviado", "entregado"] as const;
const CHUNK = 1000;

export interface StockApplyResult {
  actualizados: number;
  sinCambios: number;
  sinProducto: number;
  creadosInventario: number;
  ajustadosPorVentasWeb: number;
}

export async function applyStock(stock: AetStock[], opts: { windowHours?: number; now?: Date } = {}): Promise<StockApplyResult> {
  const windowHours = opts.windowHours ?? env.aetPaidOrdersWindowHours;
  const now = opts.now ?? new Date();

  const variants = await prisma.productVariant.findMany({
    where: { externalId: { not: null }, product: { externalSource: AET_SOURCE } },
    select: { id: true, externalId: true, inventory: { select: { cantidadDisponible: true } } },
  });
  const byExternalId = new Map(variants.map((v) => [v.externalId as string, v]));

  const paidByVariant = new Map<string, number>();
  if (windowHours > 0) {
    const since = new Date(now.getTime() - windowHours * 60 * 60 * 1000);
    const paid = await prisma.orderItem.groupBy({
      by: ["variantId"],
      where: { variantId: { not: null }, order: { estado: { in: [...PAID_STATES] }, pagadoEn: { gte: since } } },
      _sum: { cantidad: true },
    });
    for (const row of paid) if (row.variantId) paidByVariant.set(row.variantId, row._sum.cantidad ?? 0);
  }

  const result: StockApplyResult = { actualizados: 0, sinCambios: 0, sinProducto: 0, creadosInventario: 0, ajustadosPorVentasWeb: 0 };
  const updates: { id: string; q: number }[] = [];
  const creates: { variantId: string; cantidadDisponible: number; umbralStockBajo: number }[] = [];

  for (const item of stock) {
    const variant = byExternalId.get(String(item.id));
    if (!variant) {
      result.sinProducto += 1;
      continue;
    }
    const paid = paidByVariant.get(variant.id) ?? 0;
    if (paid > 0) result.ajustadosPorVentasWeb += 1;
    const target = Math.max(0, item.availableQuantity - paid);
    if (!variant.inventory) creates.push({ variantId: variant.id, cantidadDisponible: target, umbralStockBajo: 5 });
    else if (variant.inventory.cantidadDisponible !== target) updates.push({ id: variant.id, q: target });
    else result.sinCambios += 1;
  }

  for (let i = 0; i < updates.length; i += CHUNK) {
    const chunk = updates.slice(i, i + CHUNK);
    const ids = chunk.map((u) => u.id);
    const qs = chunk.map((u) => u.q);
    // Solo cantidadDisponible. Los triggers de `inventory` recalculan
    // Product.disponible por cada fila tocada.
    result.actualizados += await prisma.$executeRaw`
      UPDATE inventory AS i
      SET "cantidadDisponible" = v.q, "updatedAt" = NOW()
      FROM (SELECT unnest(${ids}::text[]) AS id, unnest(${qs}::int[]) AS q) AS v
      WHERE i."variantId" = v.id AND i."cantidadDisponible" <> v.q`;
  }
  if (creates.length > 0) {
    await prisma.inventory.createMany({ data: creates, skipDuplicates: true });
    result.creadosInventario = creates.length;
  }
  return result;
}

export interface StockSyncOptions {
  origen: SyncTrigger;
  userId?: string | null;
  client?: AetClient;
}

export async function runStockSync(opts: StockSyncOptions): Promise<SyncRunView> {
  const run = await startRun("existencias", opts.origen, { userId: opts.userId });
  const report = new RunReport();
  const client = opts.client ?? createAetClientFromEnv();

  let stock: AetStock[];
  try {
    const result = await client.fetchAll("stock", aetStockSchema);
    stock = result.items;
    report.resumen.descargados = result.items.length;
    report.resumen.paginas = result.pages;
    for (const inv of result.invalid) report.error(inv.ref, inv.mensaje);
  } catch (error) {
    report.alertas.push(`Descarga de existencias incompleta: ${(error as Error).message}. No se aplicó ningún cambio.`);
    logger.error({ err: error }, "Sync existencias: descarga incompleta");
    return finishRun(run.id, report, "abortada", { descargaCompleta: false });
  }

  try {
    const applied = await applyStock(stock);
    report.actualizados = applied.actualizados + applied.creadosInventario;
    report.sinCambios = applied.sinCambios;
    report.resumen.sinProductoEnTienda = applied.sinProducto;
    report.resumen.ajustadosPorVentasWeb = applied.ajustadosPorVentasWeb;
    report.resumen.solicitudesApi = client.requestCount;
    return await finishRun(run.id, report, "completada", { descargaCompleta: true });
  } catch (error) {
    report.error("existencias", (error as Error).message);
    logger.error({ err: error }, "Sync existencias: falló al aplicar");
    return finishRun(run.id, report, "fallida", { descargaCompleta: true });
  }
}
