import { describe, expect, it } from "vitest";
import { AetApiError, AetClient, parseRateLimitHeader } from "../src/integrations/aet/client";
import { aetProductImagesSchema, aetProductSchema, aetStockSchema } from "../src/integrations/aet/schemas";
import { fakeClient, imageUrl, rawProduct } from "./fixtures/aet";

// Pruebas puras del cliente del API del ERP (sin base de datos).

describe("Cliente AET — paginación por cursor", () => {
  it("recorre varias páginas siguiendo nextAfter hasta que viene null", async () => {
    const products = Array.from({ length: 7 }, (_, i) => rawProduct({ id: (i + 1) * 10 }));
    const { client, fetch } = fakeClient({ products, images: {}, stock: {} }, { pageSize: 3 });

    const result = await client.fetchAll("products", aetProductSchema);

    expect(result.items.map((p) => p.id)).toEqual([10, 20, 30, 40, 50, 60, 70]);
    expect(result.pages).toBe(3);
    expect(fetch.calls).toEqual([
      "/integraciones/eltesoro/api/v1/products?limit=500",
      "/integraciones/eltesoro/api/v1/products?limit=500&after=30",
      "/integraciones/eltesoro/api/v1/products?limit=500&after=60",
    ]);
    expect(result.raws).toHaveLength(7);
  });

  it("termina cuando data viene vacío aunque nextAfter tenga valor", async () => {
    const { client } = fakeClient(
      { products: [rawProduct({ id: 1 })], images: {}, stock: {} },
      {
        intercept: (url) =>
          url.searchParams.get("after") === "1"
            ? new Response(JSON.stringify({ data: [], pagination: { nextAfter: 99 } }), { status: 200 })
            : url.searchParams.get("after") === null
              ? new Response(JSON.stringify({ data: [rawProduct({ id: 1 })], pagination: { nextAfter: 1 } }), { status: 200 })
              : null,
      },
    );
    const result = await client.fetchAll("products", aetProductSchema);
    expect(result.items).toHaveLength(1);
    expect(result.pages).toBe(2);
  });

  it("detecta un cursor que se repite en vez de quedarse en ciclo", async () => {
    const { client } = fakeClient(
      { products: [], images: {}, stock: {} },
      { intercept: () => new Response(JSON.stringify({ data: [rawProduct({ id: 1 })], pagination: { nextAfter: 5 } }), { status: 200 }) },
    );
    await expect(client.fetchAll("products", aetProductSchema)).rejects.toThrow(/se repitió/);
  });

  it("un producto malformado no tumba la página: queda en `invalid` con su id", async () => {
    const malo = { ...rawProduct({ id: 2 }), name: "   " };
    const { client } = fakeClient({ products: [rawProduct({ id: 1 }), malo as never, rawProduct({ id: 3 })], images: {}, stock: {} });
    const result = await client.fetchAll("products", aetProductSchema);
    expect(result.items.map((p) => p.id)).toEqual([1, 3]);
    expect(result.invalid).toEqual([expect.objectContaining({ id: 2, ref: "products id 2" })]);
  });

  it("tolera campos nuevos del proveedor y normaliza el texto", async () => {
    const parsed = aetProductSchema.parse({ ...rawProduct({ id: 1, name: "  Olla   baja  no. 36 " }), campoNuevo: { x: 1 } });
    expect(parsed.name).toBe("Olla baja no. 36");
    expect((parsed as Record<string, unknown>).campoNuevo).toEqual({ x: 1 });
    // "sin grupo" llega como 0/"" en pruebas: se normaliza a null.
    expect(parsed.id_grupo).toBeNull();
    expect(parsed.ngrupo).toBeNull();
  });
});

describe("Cliente AET — reintentos y rate limit", () => {
  it("ante 429 espera el reset que indica el header y reintenta", async () => {
    let calls = 0;
    const { client, sleeps } = fakeClient(
      { products: [rawProduct({ id: 1 })], images: {}, stock: {} },
      {
        intercept: () => {
          calls += 1;
          return calls === 1
            ? new Response(JSON.stringify({ error: { code: "RATE_LIMITED", message: "Demasiadas solicitudes" } }), {
                status: 429,
                headers: { ratelimit: "limit=300, remaining=0, reset=7" },
              })
            : null;
        },
      },
    );
    const result = await client.fetchAll("products", aetProductSchema);
    expect(result.items).toHaveLength(1);
    expect(sleeps.some((ms) => ms >= 7000)).toBe(true);
  });

  it("reintenta 5xx con backoff y falla tras agotar los intentos", async () => {
    const { client, sleeps } = fakeClient(
      { products: [], images: {}, stock: {} },
      { intercept: () => new Response("Bad gateway", { status: 502 }) },
    );
    await expect(client.fetchAll("products", aetProductSchema)).rejects.toMatchObject({ status: 502, retriable: true });
    expect(sleeps).toHaveLength(2); // maxRetries = 2
    expect(sleeps[1]).toBeGreaterThan(sleeps[0] - 500);
  });

  it("401 no se reintenta y el error trae el código del proveedor (nunca la llave)", async () => {
    const { client, sleeps } = fakeClient(
      { products: [], images: {}, stock: {} },
      {
        intercept: () =>
          new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "API key inválida o ausente", requestId: "req-1" } }), { status: 401 }),
      },
    );
    const error = (await client.fetchAll("products", aetProductSchema).catch((e) => e)) as AetApiError;
    expect(error).toBeInstanceOf(AetApiError);
    expect(error.code).toBe("UNAUTHORIZED");
    expect(error.requestId).toBe("req-1");
    expect(error.message).toMatch(/AET_API_READ_KEY/);
    expect(error.message).not.toContain("llave-de-prueba");
    expect(sleeps).toHaveLength(0);
  });

  it("403 INSUFFICIENT_SCOPE no se reintenta", async () => {
    const { client, sleeps } = fakeClient(
      { products: [], images: {}, stock: {} },
      { intercept: () => new Response(JSON.stringify({ error: { code: "INSUFFICIENT_SCOPE", message: "Sin permiso" } }), { status: 403 }) },
    );
    await expect(client.fetchAll("stock", aetStockSchema)).rejects.toMatchObject({ status: 403, code: "INSUFFICIENT_SCOPE" });
    expect(sleeps).toHaveLength(0);
  });

  it("con pocas solicitudes restantes, pausa hasta el reset de la ventana", async () => {
    const { client, sleeps } = fakeClient(
      { products: [rawProduct({ id: 1 }), rawProduct({ id: 2 })], images: {}, stock: {} },
      {
        pageSize: 1,
        intercept: (url) =>
          url.searchParams.get("after") === null
            ? new Response(JSON.stringify({ data: [rawProduct({ id: 1 })], pagination: { nextAfter: 1 } }), {
                status: 200,
                headers: { ratelimit: "limit=300, remaining=3, reset=20" },
              })
            : null,
      },
    );
    await client.fetchAll("products", aetProductSchema);
    expect(sleeps.some((ms) => ms >= 20_000)).toBe(true);
  });

  it("lee el header ratelimit del proveedor", () => {
    expect(parseRateLimitHeader("limit=300, remaining=226, reset=42")).toEqual({ remaining: 226, resetSeconds: 42 });
    expect(parseRateLimitHeader(null)).toEqual({ remaining: null, resetSeconds: null });
  });

  it("exige URL base y llave", () => {
    expect(() => new AetClient({ baseUrl: "", apiKey: "x" })).toThrow(/AET_API_BASE_URL/);
    expect(() => new AetClient({ baseUrl: "https://x", apiKey: "" })).toThrow(/AET_API_READ_KEY/);
  });
});

describe("Imágenes — formato nuevo y viejo", () => {
  it("formato nuevo: ordena por `order` y pone la `primary` primero", () => {
    const parsed = aetProductImagesSchema.parse({
      id: 320,
      sku: "320",
      images: [
        { url: imageUrl(320, 3), primary: false, order: 3 },
        { url: imageUrl(320, 2), primary: true, order: 2 },
        { url: imageUrl(320, 1), primary: false, order: 1 },
      ],
    });
    expect(parsed.images).toEqual([
      { url: imageUrl(320, 2), primary: true, order: 1 },
      { url: imageUrl(320, 1), primary: false, order: 2 },
      { url: imageUrl(320, 3), primary: false, order: 3 },
    ]);
  });

  it("formato viejo [{url}]: la primera es la principal", () => {
    const parsed = aetProductImagesSchema.parse({ id: 5, images: [{ url: imageUrl(5, 1) }, { url: imageUrl(5, 2) }] });
    expect(parsed.images.map((i) => [i.url, i.primary])).toEqual([
      [imageUrl(5, 1), true],
      [imageUrl(5, 2), false],
    ]);
  });

  it("descarta URLs inválidas o duplicadas y acepta lista de strings", () => {
    const parsed = aetProductImagesSchema.parse({ id: 6, images: [imageUrl(6, 1), "ftp://x/y.jpg", imageUrl(6, 1), "", imageUrl(6, 2)] });
    expect(parsed.images.map((i) => i.url)).toEqual([imageUrl(6, 1), imageUrl(6, 2)]);
  });

  it("sin imágenes o images null → lista vacía", () => {
    expect(aetProductImagesSchema.parse({ id: 7, images: null }).images).toEqual([]);
    expect(aetProductImagesSchema.parse({ id: 8 }).images).toEqual([]);
  });
});
