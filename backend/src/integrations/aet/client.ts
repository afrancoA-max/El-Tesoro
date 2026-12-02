import type { z } from "zod";
import { AET_PAGE_LIMIT } from "./constants";
import { aetCatalogRowSchema, aetCatalogsSchema, aetErrorBodySchema, aetPageSchema, type AetCatalogRow } from "./schemas";

// Cliente HTTP del API del ERP (AET Corp). Solo lectura (GET). La llave
// viaja en el header X-API-Key y nunca se registra en logs ni errores.
//
// - Paginación por cursor: ?after=<nextAfter>&limit=500; termina cuando
//   nextAfter viene vacío/null o data viene vacío. En pruebas nextAfter es
//   un número y salta valores (500 → 1003), así que se trata como opaco.
// - Rate limit del proveedor: 300 req/min (headers `ratelimit:
//   limit=300, remaining=N, reset=S`). Se espacian las solicitudes (por
//   defecto 250 ms → máx. 240/min) y, si `remaining` baja de un umbral, se
//   espera a que la ventana se reinicie.
// - Reintentos con backoff exponencial + variación aleatoria ante 429, 5xx,
//   timeouts y errores de red. 401/403/4xx no se reintentan.

export interface AetClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  /// Separación mínima entre solicitudes.
  minIntervalMs?: number;
  /// Con `remaining` <= este valor, se espera al `reset` de la ventana.
  lowRemainingThreshold?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (info: { path: string; attempt: number; waitMs: number; reason: string }) => void;
}

export class AetApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code: string | null,
    readonly requestId: string | null,
    readonly retriable: boolean,
  ) {
    super(message);
    this.name = "AetApiError";
  }
}

export interface InvalidItem {
  ref: string;
  mensaje: string;
  /// id del API si se pudo leer aunque el resto del ítem no validara: sirve
  /// para no desactivar un producto solo porque su payload vino malformado.
  id: number | null;
}

export interface FetchAllResult<T> {
  items: T[];
  /// JSON original de cada ítem válido, en el mismo orden que `items`.
  raws: unknown[];
  invalid: InvalidItem[];
  pages: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function parseRateLimitHeader(value: string | null): { remaining: number | null; resetSeconds: number | null } {
  if (!value) return { remaining: null, resetSeconds: null };
  const remaining = /remaining=(\d+)/i.exec(value);
  const reset = /reset=(\d+)/i.exec(value);
  return { remaining: remaining ? Number(remaining[1]) : null, resetSeconds: reset ? Number(reset[1]) : null };
}

export class AetClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly minIntervalMs: number;
  private readonly lowRemainingThreshold: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private lastRequestAt = 0;
  private waitUntil = 0;
  /// Solicitudes HTTP hechas (incluye reintentos) — para el reporte.
  requestCount = 0;

  constructor(private readonly options: AetClientOptions) {
    if (!options.baseUrl) throw new Error("Falta AET_API_BASE_URL.");
    if (!options.apiKey) throw new Error("Falta AET_API_READ_KEY.");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 5;
    this.minIntervalMs = options.minIntervalMs ?? 250;
    this.lowRemainingThreshold = options.lowRemainingThreshold ?? 10;
    this.sleep = options.sleep ?? defaultSleep;
  }

  private buildUrl(path: string, query: Record<string, string | number | undefined>): string {
    const base = this.options.baseUrl.replace(/\/+$/, "");
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") params.set(k, String(v));
    const qs = params.toString();
    return `${base}${path}${qs ? `?${qs}` : ""}`;
  }

  private async throttle(): Promise<void> {
    const now = Date.now();
    const wait = Math.max(this.waitUntil - now, this.lastRequestAt + this.minIntervalMs - now, 0);
    if (wait > 0) await this.sleep(wait);
    this.lastRequestAt = Date.now();
  }

  private backoffMs(attempt: number): number {
    const base = Math.min(30_000, 1_000 * 2 ** attempt);
    return base + Math.floor(Math.random() * 500);
  }

  async getJson(path: string, query: Record<string, string | number | undefined> = {}): Promise<unknown> {
    const url = this.buildUrl(path, query);
    let attempt = 0;

    for (;;) {
      await this.throttle();
      this.requestCount += 1;

      let response: Response;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        response = await this.fetchImpl(url, {
          headers: { "X-API-Key": this.options.apiKey, Accept: "application/json" },
          signal: controller.signal,
        });
      } catch (error) {
        clearTimeout(timer);
        const reason = (error as Error).name === "AbortError" ? "timeout" : `red: ${(error as Error).message}`;
        if (attempt >= this.maxRetries) {
          throw new AetApiError(`GET ${path} falló tras ${attempt + 1} intentos (${reason})`, null, null, null, true);
        }
        const waitMs = this.backoffMs(attempt);
        this.options.onRetry?.({ path, attempt: attempt + 1, waitMs, reason });
        await this.sleep(waitMs);
        attempt += 1;
        continue;
      }
      clearTimeout(timer);

      const rate = parseRateLimitHeader(response.headers.get("ratelimit"));
      if (rate.remaining !== null && rate.remaining <= this.lowRemainingThreshold && rate.resetSeconds !== null) {
        this.waitUntil = Date.now() + rate.resetSeconds * 1000 + 250;
      }

      if (response.ok) {
        const text = await response.text();
        try {
          return JSON.parse(text);
        } catch {
          throw new AetApiError(`GET ${path}: respuesta no es JSON válido`, response.status, null, null, false);
        }
      }

      const bodyText = await response.text().catch(() => "");
      let code: string | null = null;
      let message = bodyText.slice(0, 200);
      let requestId: string | null = response.headers.get("x-request-id");
      try {
        const parsed = aetErrorBodySchema.safeParse(JSON.parse(bodyText));
        if (parsed.success) {
          code = parsed.data.error.code ?? null;
          message = parsed.data.error.message ?? message;
          requestId = parsed.data.error.requestId ?? requestId;
        }
      } catch {
        // cuerpo no JSON: se conserva el texto recortado
      }

      const retriable = response.status === 429 || response.status >= 500;
      if (!retriable || attempt >= this.maxRetries) {
        const hint =
          response.status === 401
            ? " (llave inválida o ausente: revisa AET_API_READ_KEY)"
            : response.status === 403
              ? " (la llave no tiene permiso para este recurso)"
              : "";
        throw new AetApiError(`GET ${path} → HTTP ${response.status} ${code ?? ""}: ${message}${hint}`.trim(), response.status, code, requestId, retriable);
      }

      let waitMs = this.backoffMs(attempt);
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get("retry-after"));
        const resetMs = rate.resetSeconds !== null ? rate.resetSeconds * 1000 + 250 : Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null;
        if (resetMs !== null) waitMs = Math.max(waitMs, resetMs);
      }
      this.options.onRetry?.({ path, attempt: attempt + 1, waitMs, reason: `HTTP ${response.status}` });
      await this.sleep(waitMs);
      attempt += 1;
    }
  }

  /// Recorre todas las páginas de un recurso, validando ítem por ítem.
  /// Lanza si una página falla después de los reintentos: quien llama debe
  /// tratar eso como "descarga incompleta" (nunca desactivar con datos
  /// parciales).
  async fetchAll<S extends z.ZodTypeAny>(resource: "products" | "stock" | "images", itemSchema: S): Promise<FetchAllResult<z.infer<S>>> {
    const items: z.infer<S>[] = [];
    const raws: unknown[] = [];
    const invalid: InvalidItem[] = [];
    let after: string | undefined;
    let pages = 0;
    const seenCursors = new Set<string>();

    for (;;) {
      const raw = await this.getJson(`/api/v1/${resource}`, { limit: AET_PAGE_LIMIT, after });
      pages += 1;
      const page = aetPageSchema.safeParse(raw);
      if (!page.success) {
        throw new AetApiError(`/${resource}: página ${pages} con formato inesperado (${page.error.issues[0]?.message ?? "?"})`, 200, null, null, false);
      }
      const data = page.data.data ?? [];
      if (data.length === 0) break;

      data.forEach((rawItem, index) => {
        const parsed = itemSchema.safeParse(rawItem);
        if (parsed.success) {
          items.push(parsed.data);
          raws.push(rawItem);
          return;
        }
        const rawId = (rawItem as { id?: unknown } | null)?.id;
        const id = typeof rawId === "number" || (typeof rawId === "string" && /^\d+$/.test(rawId)) ? Number(rawId) : null;
        const issue = parsed.error.issues[0];
        invalid.push({
          ref: id !== null ? `${resource} id ${id}` : `${resource} página ${pages} posición ${index}`,
          mensaje: `No pasó la validación: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim(),
          id,
        });
      });

      const next = page.data.pagination?.nextAfter;
      if (next === null || next === undefined || next === "") break;
      const cursor = String(next);
      if (seenCursors.has(cursor)) {
        throw new AetApiError(`/${resource}: el cursor ${cursor} se repitió (paginación en ciclo)`, 200, null, null, false);
      }
      seenCursors.add(cursor);
      after = cursor;
      if (pages > 2_000) throw new AetApiError(`/${resource}: demasiadas páginas (>2000)`, 200, null, null, false);
    }

    return { items, raws, invalid, pages };
  }

  /// /catalogs no pagina. Devuelve solo la jerarquía (las demás listas —
  /// brands, salesUnits, colors... — no se usan todavía).
  async fetchCatalogs(): Promise<{ rows: AetCatalogRow[]; invalid: InvalidItem[] }> {
    const raw = await this.getJson("/api/v1/catalogs");
    const parsed = aetCatalogsSchema.safeParse(raw);
    if (!parsed.success) throw new AetApiError("/catalogs: formato inesperado", 200, null, null, false);
    const rows: AetCatalogRow[] = [];
    const invalid: InvalidItem[] = [];
    parsed.data.data.categories.forEach((row, index) => {
      const r = aetCatalogRowSchema.safeParse(row);
      if (r.success) rows.push(r.data);
      else invalid.push({ ref: `catalogs fila ${index}`, mensaje: r.error.issues[0]?.message ?? "inválida", id: null });
    });
    return { rows, invalid };
  }
}
