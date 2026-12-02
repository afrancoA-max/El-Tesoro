import { Prisma, type SyncRun, type SyncRunStatus, type SyncTrigger, type SyncType } from "@prisma/client";
import type { MotivoPendiente, SyncRunView, SyncStatusView } from "@el-tesoro/shared";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { AppError } from "../../utils/AppError";
import { getPrecioTemporal } from "./precioTemporal";
import { getOcultarSinExistencia } from "../storefrontVisibility.service";

// Registro de corridas (tabla sync_runs) y acumulador del reporte.

/// Una corrida "en_curso" más vieja que esto se considera abandonada (el
/// proceso murió a la mitad) y deja de bloquear nuevas corridas.
const STALE_RUN_MS = 3 * 60 * 60 * 1000;
const MAX_ERRORES = 500;

export class SyncInProgressError extends AppError {
  constructor() {
    super(409, "SYNC_IN_PROGRESS", "Ya hay una sincronización en curso. Espera a que termine.");
  }
}

export class RunReport {
  creados = 0;
  actualizados = 0;
  sinCambios = 0;
  desactivados = 0;
  despublicados = 0;
  pendientesPorMotivo: Partial<Record<MotivoPendiente, number>> = {};
  errores: { ref: string; mensaje: string }[] = [];
  erroresOmitidos = 0;
  alertas: string[] = [];
  resumen: Record<string, number | string | boolean> = {};

  error(ref: string, mensaje: string): void {
    if (this.errores.length < MAX_ERRORES) this.errores.push({ ref, mensaje });
    else this.erroresOmitidos += 1;
  }

  count(key: string, by = 1): void {
    this.resumen[key] = (Number(this.resumen[key]) || 0) + by;
  }
}

export async function startRun(
  tipo: SyncType,
  origen: SyncTrigger,
  opts: { dryRun?: boolean; forzada?: boolean; userId?: string | null },
): Promise<SyncRun> {
  await prisma.syncRun.updateMany({
    where: { estado: "en_curso", iniciadaEn: { lt: new Date(Date.now() - STALE_RUN_MS) } },
    data: { estado: "fallida", terminadaEn: new Date(), alertas: ["Corrida abandonada (el proceso terminó sin cerrarla)."] },
  });
  try {
    return await prisma.syncRun.create({
      data: { tipo, origen, dryRun: opts.dryRun ?? false, forzada: opts.forzada ?? false, iniciadaPorUserId: opts.userId ?? null },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new SyncInProgressError();
    throw error;
  }
}

export async function finishRun(
  runId: string,
  report: RunReport,
  estado: SyncRunStatus,
  extra: { descargaCompleta: boolean },
): Promise<SyncRunView> {
  if (report.erroresOmitidos > 0) report.alertas.push(`Hubo ${report.erroresOmitidos} errores más que no se guardaron en el detalle.`);
  const row = await prisma.syncRun.update({
    where: { id: runId },
    data: {
      estado,
      descargaCompleta: extra.descargaCompleta,
      creados: report.creados,
      actualizados: report.actualizados,
      sinCambios: report.sinCambios,
      desactivados: report.desactivados,
      despublicados: report.despublicados,
      pendientesPorMotivo: report.pendientesPorMotivo as Prisma.InputJsonValue,
      errores: report.errores as unknown as Prisma.InputJsonValue,
      alertas: report.alertas as Prisma.InputJsonValue,
      resumen: report.resumen as Prisma.InputJsonValue,
      terminadaEn: new Date(),
    },
    include: { iniciadaPor: { select: { nombre: true, email: true } } },
  });
  return toSyncRunView(row);
}

type RunRow = SyncRun & { iniciadaPor?: { nombre: string; email: string } | null };

export function toSyncRunView(row: RunRow): SyncRunView {
  return {
    id: row.id,
    tipo: row.tipo,
    origen: row.origen,
    estado: row.estado,
    dryRun: row.dryRun,
    forzada: row.forzada,
    descargaCompleta: row.descargaCompleta,
    creados: row.creados,
    actualizados: row.actualizados,
    sinCambios: row.sinCambios,
    desactivados: row.desactivados,
    despublicados: row.despublicados,
    pendientesPorMotivo: (row.pendientesPorMotivo as SyncRunView["pendientesPorMotivo"]) ?? {},
    errores: (row.errores as SyncRunView["errores"]) ?? [],
    alertas: (row.alertas as string[]) ?? [],
    resumen: (row.resumen as SyncRunView["resumen"]) ?? {},
    iniciadaPor: row.iniciadaPor ? row.iniciadaPor.nombre || row.iniciadaPor.email : null,
    iniciadaEn: row.iniciadaEn.toISOString(),
    terminadaEn: row.terminadaEn ? row.terminadaEn.toISOString() : null,
  };
}

const withUser = { iniciadaPor: { select: { nombre: true, email: true } } } as const;

export async function getSyncStatus(): Promise<SyncStatusView> {
  const [ultimaCatalogo, ultimaExistencias, enCurso, precioTemporal, ocultarSinExistencia] = await Promise.all([
    prisma.syncRun.findFirst({ where: { tipo: "catalogo", estado: { not: "en_curso" } }, orderBy: { iniciadaEn: "desc" }, include: withUser }),
    prisma.syncRun.findFirst({ where: { tipo: "existencias", estado: { not: "en_curso" } }, orderBy: { iniciadaEn: "desc" }, include: withUser }),
    prisma.syncRun.findFirst({ where: { estado: "en_curso" }, orderBy: { iniciadaEn: "desc" }, include: withUser }),
    getPrecioTemporal(),
    getOcultarSinExistencia(),
  ]);
  return {
    ultimaCatalogo: ultimaCatalogo ? toSyncRunView(ultimaCatalogo) : null,
    ultimaExistencias: ultimaExistencias ? toSyncRunView(ultimaExistencias) : null,
    enCurso: enCurso ? toSyncRunView(enCurso) : null,
    disparador: env.syncTrigger,
    precioTemporal: precioTemporal ? precioTemporal.toFixed(2) : null,
    ocultarSinExistencia,
  };
}

export async function listSyncRuns(tipo: SyncType | undefined, limit: number): Promise<SyncRunView[]> {
  const rows = await prisma.syncRun.findMany({ where: tipo ? { tipo } : {}, orderBy: { iniciadaEn: "desc" }, take: limit, include: withUser });
  return rows.map(toSyncRunView);
}

export async function getSyncRun(id: string): Promise<SyncRunView> {
  const row = await prisma.syncRun.findUnique({ where: { id }, include: withUser });
  if (!row) throw AppError.notFound("SYNC_RUN_NOT_FOUND", "No existe esa corrida.");
  return toSyncRunView(row);
}
