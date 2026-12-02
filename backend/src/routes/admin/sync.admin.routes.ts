import { Router } from "express";
import { requirePermission } from "../../middlewares/permission.middleware";
import {
  getSaleMinimumController,
  getSyncRunController,
  getSyncStatusController,
  listSyncRunsController,
  setOcultarSinExistenciaController,
  setPrecioTemporalController,
  setSaleMinimumController,
  triggerSyncController,
} from "../../controllers/syncAdmin.controller";

// Sincronización con el API del ERP. Ver el reporte: quien ve el catálogo
// (admin y gerente). Disparar: permiso propio `catalog:sync` (solo admin),
// porque una corrida puede tocar cientos de productos a la vez.
export const syncAdminRouter = Router();

const read = requirePermission("catalog:read");

syncAdminRouter.get("/status", read, getSyncStatusController);
syncAdminRouter.get("/runs", read, listSyncRunsController);
syncAdminRouter.get("/runs/:id", read, getSyncRunController);
syncAdminRouter.post("/run", requirePermission("catalog:sync"), triggerSyncController);

// Venta mínima por defecto (el ERP no la tiene). Cada producto puede tener
// la suya desde su ficha en el panel.
syncAdminRouter.get("/venta-minima", read, getSaleMinimumController);
syncAdminRouter.put("/venta-minima", requirePermission("catalog:write"), setSaleMinimumController);

// Precio temporal (provisional) para productos sin precio en el ERP: solo
// quien puede sincronizar (admin). El valor actual viene en GET /status.
syncAdminRouter.put("/precio-temporal", requirePermission("catalog:sync"), setPrecioTemporalController);

// Ocultar en la tienda los productos sin existencia (no los despublica: solo
// cambia lo que ve el cliente). El valor actual viene en GET /status.
syncAdminRouter.put("/ocultar-sin-existencia", requirePermission("catalog:write"), setOcultarSinExistenciaController);
