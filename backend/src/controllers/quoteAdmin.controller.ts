import type { NextFunction, Request, Response } from "express";
import type { QuoteStatus } from "@prisma/client";
import { z } from "zod";
import * as quoteService from "../services/quote.service";
import * as quoteSettingsService from "../services/quoteSettings.service";
import { parsePagination } from "../utils/pagination";
import {
  paymentLinkSchema,
  quoteListQuerySchema,
  quoteNoteSchema,
  quoteSettingsSchema,
  reactivateQuoteSchema,
  registerPaymentSchema,
  rejectQuoteSchema,
  updateQuoteSchema,
} from "../validators/quote.validator";

// Módulo 10 — gestión de cotizaciones en el panel admin.

type Handler = (req: Request, res: Response) => Promise<unknown>;

function json(handler: Handler) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({ success: true, data: await handler(req, res) });
    } catch (error) {
      next(error);
    }
  };
}

export const listQuotesController = json(async (req) => {
  const query = quoteListQuerySchema.parse(req.query);
  return quoteService.listQuotesAdmin(
    {
      estado: query.estado as QuoteStatus | undefined,
      desde: query.desde ? new Date(query.desde) : undefined,
      hasta: query.hasta ? new Date(`${query.hasta}T23:59:59.999-06:00`) : undefined,
      q: query.q,
    },
    parsePagination(req.query),
  );
});

export const getQuoteController = json((req) => quoteService.getQuoteAdminDetail(req.params.id));

export const updateQuoteController = json((req) => quoteService.updateQuote(req.params.id, updateQuoteSchema.parse(req.body), req.user!.id));

export const sendQuoteController = json((req) => quoteService.sendQuote(req.params.id, req.user!.id, quoteNoteSchema.parse(req.body ?? {}).nota));

const statusChangeSchema = z.object({
  estado: z.enum(["en_revision", "aceptada", "pago_pendiente"]),
  nota: z.string().trim().max(500).optional(),
});

export const changeStatusController = json((req) => {
  const { estado, nota } = statusChangeSchema.parse(req.body);
  return quoteService.changeQuoteStatus(req.params.id, estado, req.user!.id, nota || undefined);
});

export const paymentLinkController = json((req) => {
  const { linkPagoUrl, nota } = paymentLinkSchema.parse(req.body);
  return quoteService.setPaymentLink(req.params.id, linkPagoUrl, req.user!.id, nota);
});

export const rejectQuoteController = json((req) => quoteService.rejectQuote(req.params.id, rejectQuoteSchema.parse(req.body).motivo, req.user!.id));

export const reactivateQuoteController = json((req) => {
  const { vigenciaDias, nota } = reactivateQuoteSchema.parse(req.body);
  return quoteService.reactivateQuote(req.params.id, vigenciaDias, nota, req.user!.id);
});

export const registerPaymentController = json((req) => {
  const input = registerPaymentSchema.parse(req.body);
  return quoteService.registerPayment(req.params.id, input, req.file ?? undefined, req.user!.id);
});

export async function quotePdfController(req: Request, res: Response, next: NextFunction) {
  try {
    const { filename, pdf } = await quoteService.getQuotePdfAdmin(req.params.id);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(pdf);
  } catch (error) {
    next(error);
  }
}

export async function quoteAttachmentController(req: Request, res: Response, next: NextFunction) {
  try {
    const attachment = await quoteService.getQuoteAttachment(req.params.id, req.params.attachmentId);
    res.setHeader("Content-Type", attachment.contentType);
    res.setHeader("Content-Disposition", `inline; filename="${attachment.nombreArchivo.replace(/"/g, "")}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(Buffer.from(attachment.datos));
  } catch (error) {
    next(error);
  }
}

export const getQuoteSettingsController = json(() => quoteSettingsService.getQuoteSettings());

export const updateQuoteSettingsController = json((req) => quoteSettingsService.updateQuoteSettings(quoteSettingsSchema.parse(req.body)));
