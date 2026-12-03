// Sincronización con el API del ERP (AET Corp) desde línea de comandos.
// Es también el punto de entrada del Cloud Run Job en GCP (mismo contenedor
// del backend, otro comando: `node dist/jobs/syncAet.cli.js catalogo`) —
// ver infra/gcp/08-sync-jobs.sh. `scripts/sync-aet.ts` es solo el atajo de
// npm para correrlo con ts-node en local.
//
//   npm run sync:catalogo                      catálogo completo
//   npm run sync:catalogo -- --dry-run         vista previa (no escribe)
//   npm run sync:catalogo -- --forzar          pasa el freno del 10%
//   npm run sync:catalogo -- --sin-imagenes    no copia fotos al bucket
//   npm run sync:existencias                   solo existencias
//
// Opciones del job: --origen=programada|manual|cli  --usuario=<userId>
import type { SyncRunView } from "@el-tesoro/shared";
import { prisma } from "../config/prisma";
import { runCatalogSync } from "../services/catalogSync/catalogSync.service";
import { getPrecioTemporal, setPrecioTemporal } from "../services/catalogSync/precioTemporal";
import { getOcultarSinExistencia, setOcultarSinExistencia } from "../services/storefrontVisibility.service";
import { runStockSync } from "../services/catalogSync/stockSync.service";
import { SyncInProgressError } from "../services/catalogSync/syncRuns";

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

function printReport(run: SyncRunView): void {
  const lines = [
    `Corrida ${run.id} — ${run.tipo}${run.dryRun ? " (vista previa)" : ""}: ${run.estado.toUpperCase()}`,
    `  descarga completa: ${run.descargaCompleta ? "sí" : "no"}`,
    `  creados: ${run.creados}   actualizados: ${run.actualizados}   sin cambios: ${run.sinCambios}`,
    `  desactivados: ${run.desactivados}   despublicados (a borrador): ${run.despublicados}`,
    `  pendientes por motivo: ${JSON.stringify(run.pendientesPorMotivo)}`,
    `  resumen: ${JSON.stringify(run.resumen)}`,
    `  errores: ${run.errores.length}`,
    ...run.errores.slice(0, 15).map((e) => `    - ${e.ref}: ${e.mensaje}`),
    ...(run.errores.length > 15 ? [`    … y ${run.errores.length - 15} más (ver panel)`] : []),
    `  alertas: ${run.alertas.length}`,
    ...run.alertas.map((a) => `    ! ${a}`),
  ];
  console.log(lines.join("\n"));
}

async function main(): Promise<number> {
  const tipo = process.argv[2];

  // Precio temporal para productos sin precio en el ERP (provisional):
  //   precio-temporal 150   → activa Q150.00
  //   precio-temporal off   → lo apaga
  //   precio-temporal       → muestra el valor actual
  // Se aplica en la siguiente sincronización del catálogo.
  if (tipo === "precio-temporal") {
    const valor = process.argv[3];
    if (valor === undefined) {
      const actual = await getPrecioTemporal();
      console.log(actual ? `Precio temporal activo: Q${actual.toFixed(2)}` : "Precio temporal apagado.");
      return 0;
    }
    const nuevo = await setPrecioTemporal(valor === "off" ? null : Number(valor));
    console.log(nuevo ? `Precio temporal activado: Q${nuevo.toFixed(2)} (se aplica en la próxima sincronización del catálogo).` : "Precio temporal apagado (los productos vuelven a borrador en la próxima sincronización).");
    return 0;
  }

  // Ocultar en la tienda los productos sin existencia (efecto inmediato):
  //   ocultar-sin-existencia on | off   (sin valor → muestra el actual)
  if (tipo === "ocultar-sin-existencia") {
    const valor = process.argv[3];
    if (valor === undefined) {
      console.log((await getOcultarSinExistencia()) ? "La tienda oculta los productos sin existencia." : "La tienda muestra también los productos sin existencia.");
      return 0;
    }
    if (valor !== "on" && valor !== "off") {
      console.error("Uso: ocultar-sin-existencia on|off");
      return 2;
    }
    const nuevo = await setOcultarSinExistencia(valor === "on");
    console.log(nuevo ? "Listo: la tienda oculta los productos sin existencia." : "Listo: la tienda vuelve a mostrar los productos sin existencia.");
    return 0;
  }

  if (tipo !== "catalogo" && tipo !== "existencias") {
    console.error("Uso: ts-node scripts/sync-aet.ts <catalogo|existencias> [--dry-run] [--forzar] [--sin-imagenes]  |  precio-temporal [monto|off]  |  ocultar-sin-existencia [on|off]");
    return 2;
  }
  const origenArg = arg("origen");
  const origen = origenArg === "programada" || origenArg === "manual" ? origenArg : "cli";
  const userId = arg("usuario") ?? null;

  try {
    const run =
      tipo === "catalogo"
        ? await runCatalogSync({
            origen,
            userId,
            dryRun: process.argv.includes("--dry-run"),
            forzar: process.argv.includes("--forzar"),
            sinImagenes: process.argv.includes("--sin-imagenes"),
          })
        : await runStockSync({ origen, userId });
    printReport(run);
    return run.estado === "fallida" ? 1 : 0;
  } catch (error) {
    if (error instanceof SyncInProgressError) {
      // Programada cada 10 min: chocar con la corrida diaria del catálogo es
      // normal, no un error del job.
      console.log("Omitida: ya hay otra sincronización en curso.");
      return 0;
    }
    throw error;
  }
}

export function runSyncCliFromProcess(): void {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}

if (require.main === module) runSyncCliFromProcess();
