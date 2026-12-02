import type { SyncType } from "@prisma/client";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { AppError } from "../../utils/AppError";
import { executeCatalogSync } from "./catalogSync.service";
import { runStockSync } from "./stockSync.service";
import { startRun, toSyncRunView } from "./syncRuns";

// "Sincronizar ahora" del panel.
//  - SYNC_TRIGGER=inprocess (local): crea la corrida y la ejecuta en este
//    mismo proceso, sin esperarla (el panel consulta el estado).
//  - SYNC_TRIGGER=cloudrun_job (GCP): ejecuta el Cloud Run Job del sync con
//    los argumentos de esta corrida. En Cloud Run la CPU se limita al
//    responder la solicitud, así que una corrida de varios minutos no puede
//    quedarse corriendo "de fondo" en el servicio web.

export interface TriggerInput {
  tipo: SyncType;
  userId: string;
  dryRun?: boolean;
  forzar?: boolean;
}

export async function triggerSync(input: TriggerInput) {
  if (env.syncTrigger === "cloudrun_job") {
    await runCloudRunJob(input);
    return { disparada: true, run: null };
  }

  if (input.tipo === "existencias") {
    // Existencias tarda segundos: se espera y se devuelve el resultado.
    const run = await runStockSync({ origen: "manual", userId: input.userId });
    return { disparada: true, run };
  }

  const run = await startRun("catalogo", "manual", { dryRun: input.dryRun, forzada: input.forzar, userId: input.userId });
  void executeCatalogSync(run.id, { origen: "manual", userId: input.userId, dryRun: input.dryRun, forzar: input.forzar }).catch((error) =>
    logger.error({ err: error }, "Sync catálogo (manual) falló"),
  );
  return { disparada: true, run: toSyncRunView(run) };
}

async function metadataToken(): Promise<string> {
  const response = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", {
    headers: { "Metadata-Flavor": "Google" },
  });
  if (!response.ok) throw new Error(`metadata server HTTP ${response.status}`);
  const body = (await response.json()) as { access_token: string };
  return body.access_token;
}

async function runCloudRunJob(input: TriggerInput): Promise<void> {
  if (!env.syncJobName || !env.gcpProjectId) {
    throw new AppError(500, "SYNC_NOT_CONFIGURED", "Falta SYNC_JOB_NAME o GCP_PROJECT_ID para disparar el job de sincronización.");
  }
  const args = [input.tipo, "--origen=manual", `--usuario=${input.userId}`];
  if (input.dryRun) args.push("--dry-run");
  if (input.forzar) args.push("--forzar");

  const url = `https://run.googleapis.com/v2/projects/${env.gcpProjectId}/locations/${env.gcpRegion}/jobs/${env.syncJobName}:run`;
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${await metadataToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ overrides: { containerOverrides: [{ args }] } }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    logger.error({ status: response.status, body: text.slice(0, 500) }, "No se pudo ejecutar el Cloud Run Job de sync");
    throw new AppError(502, "SYNC_TRIGGER_FAILED", "No se pudo iniciar la sincronización en Cloud Run.");
  }
}
