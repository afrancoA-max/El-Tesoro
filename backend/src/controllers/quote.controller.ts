import type { NextFunction, Request, Response } from "express";
import { createQuoteSchema } from "../validators/quote.validator";
import * as quoteService from "../services/quote.service";
import { assertHumanRequest } from "../services/turnstile.service";
import { resolveClientIp } from "../middlewares/rateLimit.middleware";
import { getCartCookieName } from "../utils/cookies";

// Módulo 10 — endpoints públicos de cotización (invitado permitido).

function tokenOf(req: Request): string | undefined {
  return typeof req.query.token === "string" ? req.query.token : undefined;
}

export async function createQuoteController(req: Request, res: Response, next: NextFunction) {
  try {
    const input = createQuoteSchema.parse(req.body);
    await assertHumanRequest(input.turnstileToken, resolveClientIp(req));
    const created = await quoteService.createQuote(
      { userId: req.user?.id, rawCartToken: req.cookies?.[getCartCookieName()] },
      req.user?.id,
      input,
    );
    res.status(201).json({ success: true, data: { quote: created } });
  } catch (error) {
    next(error);
  }
}

export async function getPublicQuoteController(req: Request, res: Response, next: NextFunction) {
  try {
    const quote = await quoteService.getPublicQuote(req.params.numero, tokenOf(req));
    res.json({ success: true, data: { quote } });
  } catch (error) {
    next(error);
  }
}

export async function acceptQuoteController(req: Request, res: Response, next: NextFunction) {
  try {
    const quote = await quoteService.acceptQuotePublic(req.params.numero, tokenOf(req));
    res.json({ success: true, data: { quote } });
  } catch (error) {
    next(error);
  }
}

export async function getPublicQuotePdfController(req: Request, res: Response, next: NextFunction) {
  try {
    const { filename, pdf } = await quoteService.getPublicQuotePdf(req.params.numero, tokenOf(req));
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(pdf);
  } catch (error) {
    next(error);
  }
}
