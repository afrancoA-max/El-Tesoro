import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { triggerSync } from "../services/catalogSync/trigger";
import { getSyncRun, getSyncStatus, listSyncRuns } from "../services/catalogSync/syncRuns";
import { getDefaultSaleMinimum, setDefaultSaleMinimum } from "../services/saleMinimum.service";
import { setPrecioTemporal } from "../services/catalogSync/precioTemporal";
import { setOcultarSinExistencia } from "../services/storefrontVisibility.service";

const runBodySchema = z.object({
  tipo: z.enum(["catalogo", "existencias"]),
  dryRun: z.boolean().optional(),
  /// Pasa el freno del 10%. El panel lo pide solo tras una corrida frenada y
  /// con confirmación explícita.
  forzar: z.boolean().optional(),
});

const listQuerySchema = z.object({
  tipo: z.enum(["catalogo", "existencias"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export async function getSyncStatusController(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ success: true, data: await getSyncStatus() });
  } catch (error) {
    next(error);
  }
}

export async function listSyncRunsController(req: Request, res: Response, next: NextFunction) {
  try {
    const query = listQuerySchema.parse(req.query);
    res.json({ success: true, data: await listSyncRuns(query.tipo, query.limit ?? 20) });
  } catch (error) {
    next(error);
  }
}

export async function getSyncRunController(req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ success: true, data: await getSyncRun(req.params.id) });
  } catch (error) {
    next(error);
  }
}

export async function triggerSyncController(req: Request, res: Response, next: NextFunction) {
  try {
    const body = runBodySchema.parse(req.body);
    const result = await triggerSync({ ...body, tipo: body.tipo, userId: req.user!.id });
    res.status(202).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
}

const saleMinimumSchema = z.object({ valor: z.number().int().min(1).max(999) });

export async function getSaleMinimumController(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ success: true, data: { valor: await getDefaultSaleMinimum() } });
  } catch (error) {
    next(error);
  }
}

export async function setSaleMinimumController(req: Request, res: Response, next: NextFunction) {
  try {
    const body = saleMinimumSchema.parse(req.body);
    res.json({ success: true, data: { valor: await setDefaultSaleMinimum(body.valor) } });
  } catch (error) {
    next(error);
  }
}

// Precio temporal para productos sin precio en el ERP. null = apagar.
const precioTemporalSchema = z.object({ valor: z.number().positive().max(1_000_000).nullable() });

export async function setPrecioTemporalController(req: Request, res: Response, next: NextFunction) {
  try {
    const body = precioTemporalSchema.parse(req.body);
    const valor = await setPrecioTemporal(body.valor);
    res.json({ success: true, data: { valor: valor === null ? null : valor.toFixed(2) } });
  } catch (error) {
    next(error);
  }
}

// Ocultar en la tienda los productos sin existencia. El valor actual viene en
// GET /status.
const ocultarSinExistenciaSchema = z.object({ valor: z.boolean() });

export async function setOcultarSinExistenciaController(req: Request, res: Response, next: NextFunction) {
  try {
    const body = ocultarSinExistenciaSchema.parse(req.body);
    res.json({ success: true, data: { valor: await setOcultarSinExistencia(body.valor) } });
  } catch (error) {
    next(error);
  }
}
