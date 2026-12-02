import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { AetClient } from "./client";

export * from "./client";
export * from "./constants";
export * from "./schemas";
export * from "./normalize";

export function createAetClientFromEnv(): AetClient {
  return new AetClient({
    baseUrl: env.aetApiBaseUrl,
    apiKey: env.aetApiReadKey,
    onRetry: (info) => logger.warn(info, "AET API: reintentando solicitud"),
  });
}
