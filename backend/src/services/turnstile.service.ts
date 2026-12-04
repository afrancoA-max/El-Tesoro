import { env } from "../config/env";
import { logger } from "../config/logger";
import { AppError } from "../utils/AppError";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/// Módulo 10 — anti-spam del formulario de solicitud de cotización
/// (Cloudflare Turnstile, captcha invisible). Sin TURNSTILE_SECRET_KEY no se
/// verifica (desarrollo / cuenta de Cloudflare pendiente) y queda solo el
/// rate limit por IP. Con la llave, un envío sin token válido se rechaza.
export async function assertHumanRequest(token: string | undefined, remoteIp: string | undefined): Promise<void> {
  if (!env.turnstileSecretKey) return;

  if (!token) {
    throw AppError.badRequest("CAPTCHA_REQUIRED", "No pudimos verificar que no eres un robot. Recarga la página e intenta de nuevo.");
  }

  const body = new URLSearchParams({ secret: env.turnstileSecretKey, response: token });
  if (remoteIp) body.set("remoteip", remoteIp);

  let ok = false;
  try {
    const response = await fetch(SITEVERIFY_URL, { method: "POST", body });
    const result = (await response.json()) as { success?: boolean; "error-codes"?: string[] };
    ok = result.success === true;
    if (!ok) logger.warn({ codes: result["error-codes"] }, "Turnstile rechazó una solicitud de cotización.");
  } catch (error) {
    logger.error({ err: error }, "No se pudo contactar a Cloudflare Turnstile.");
    throw AppError.badRequest("CAPTCHA_UNAVAILABLE", "No pudimos verificar el formulario. Intenta de nuevo en un momento.");
  }

  if (!ok) {
    throw AppError.badRequest("CAPTCHA_FAILED", "No pudimos verificar que no eres un robot. Recarga la página e intenta de nuevo.");
  }
}
