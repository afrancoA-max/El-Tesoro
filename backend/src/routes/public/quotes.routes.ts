import { Router } from "express";
import { optionalAuth } from "../../middlewares/optionalAuth.middleware";
import { quoteRequestRateLimiter } from "../../middlewares/rateLimit.middleware";
import {
  acceptQuoteController,
  createQuoteController,
  getPublicQuoteController,
  getPublicQuotePdfController,
} from "../../controllers/quote.controller";

// Módulo 10 — Cotizaciones, lado del cliente. Invitado permitido (mismo
// criterio que /cart): `optionalAuth` solo liga la cotización a la cuenta si
// hay sesión. La consulta/aceptación pública va por token, no por sesión.
export const quotesRouter = Router();

quotesRouter.use(optionalAuth);

quotesRouter.post("/", quoteRequestRateLimiter, createQuoteController);
quotesRouter.get("/:numero", getPublicQuoteController);
quotesRouter.get("/:numero/pdf", getPublicQuotePdfController);
quotesRouter.post("/:numero/accept", acceptQuoteController);
