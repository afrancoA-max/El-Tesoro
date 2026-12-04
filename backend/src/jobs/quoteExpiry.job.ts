import { env } from "../config/env";
import { logger } from "../config/logger";
import { expireDueQuotes } from "../services/quote.service";

/// Módulo 10: barrido que pasa a `vencida` las cotizaciones cuya vigencia
/// terminó sin pago (además, cada consulta revisa la suya antes de
/// responder). Mismo esquema en memoria que stockReservation.job.ts.
export function startQuoteExpirySweep(): NodeJS.Timeout {
  const timer = setInterval(() => {
    expireDueQuotes().catch((error) => {
      logger.error({ err: error }, "Falló el barrido de cotizaciones vencidas");
    });
  }, env.quoteExpirySweepIntervalMs);

  timer.unref();
  return timer;
}
