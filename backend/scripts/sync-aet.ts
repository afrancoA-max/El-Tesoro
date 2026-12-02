// Atajo local: `npm run sync:catalogo` / `npm run sync:existencias`.
// La lógica vive en src/jobs/syncAet.cli.ts para que también exista
// compilada en la imagen de producción (Cloud Run Job).
import { runSyncCliFromProcess } from "../src/jobs/syncAet.cli";

runSyncCliFromProcess();
