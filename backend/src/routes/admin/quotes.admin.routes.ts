import { Router } from "express";
import { requirePermission } from "../../middlewares/permission.middleware";
import { uploadQuoteReceipt } from "../../middlewares/upload.middleware";
import {
  changeStatusController,
  getQuoteController,
  getQuoteSettingsController,
  listQuotesController,
  paymentLinkController,
  quoteAttachmentController,
  quotePdfController,
  reactivateQuoteController,
  registerPaymentController,
  rejectQuoteController,
  sendQuoteController,
  updateQuoteController,
  updateQuoteSettingsController,
} from "../../controllers/quoteAdmin.controller";

export const quotesAdminRouter = Router();

const read = requirePermission("quotes:read");
const manage = requirePermission("quotes:manage");

// Ajustes (vigencia por defecto, cuentas bancarias del PDF): leer con
// `settings:read`, cambiar solo con `settings:write` (admin).
quotesAdminRouter.get("/settings", requirePermission("settings:read"), getQuoteSettingsController);
quotesAdminRouter.put("/settings", requirePermission("settings:write"), updateQuoteSettingsController);

quotesAdminRouter.get("/", read, listQuotesController);
quotesAdminRouter.get("/:id", read, getQuoteController);
quotesAdminRouter.get("/:id/pdf", read, quotePdfController);
quotesAdminRouter.get("/:id/attachments/:attachmentId", read, quoteAttachmentController);
quotesAdminRouter.put("/:id", manage, updateQuoteController);
quotesAdminRouter.post("/:id/send", manage, sendQuoteController);
quotesAdminRouter.post("/:id/status", manage, changeStatusController);
quotesAdminRouter.put("/:id/payment-link", manage, paymentLinkController);
quotesAdminRouter.post("/:id/reject", manage, rejectQuoteController);
quotesAdminRouter.post("/:id/reactivate", manage, reactivateQuoteController);
quotesAdminRouter.post("/:id/payment", requirePermission("quotes:register_payment"), uploadQuoteReceipt, registerPaymentController);
