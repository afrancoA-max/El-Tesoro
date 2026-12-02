// Fixtures del API del ERP (AET Corp) y un servidor falso para las pruebas
// del sync. Los productos base copian la forma EXACTA que devolvió el
// ambiente de pruebas del proveedor el 2026-12-02 (incluidos sus defectos:
// "sin grupo" como 0/"", espacios dobles en nombres, CRLF en
// atributos_tecnicos, unitsPerBox 0, salesUnit "0" con name null).
import { AetClient } from "../../../src/integrations/aet/client";

export interface RawProduct {
  id: number;
  sku: string;
  sourceCode: string;
  name: string;
  publicPrice: number;
  currency: string;
  id_linea: number;
  nlinea: string;
  id_grupo: number;
  ngrupo: string;
  id_categoria: number;
  ncategoria: string;
  id_sub_categoria: number;
  sub_ncategoria: string;
  wholesaleTiers: unknown[];
  category: { code: string; name: string };
  brand: { code: string; name: string | null };
  salesUnit: { code: string; name: string | null };
  unitsPerBox: number | null;
  minimumSaleQuantity: null;
  status: "active" | "inactive";
  familyId: null;
  longDescription: string;
  specifications: { atributos_tecnicos: string };
  modifiedAt: null;
  [extra: string]: unknown;
}

/// Producto real #1 del ambiente de pruebas (línea ALUMINIO, sin grupo).
export function rawProduct(overrides: Partial<RawProduct> & { id: number }): RawProduct {
  return {
    sku: String(overrides.id),
    sourceCode: "1001",
    name: "Jarro no. 6 (18 vasos) maya con aro y oreja (4.5 litros) (16 uni x caja)",
    publicPrice: 84.75,
    currency: "GTQ",
    id_linea: 15,
    nlinea: "ALUMINIO",
    id_grupo: 0,
    ngrupo: "",
    id_categoria: 0,
    ncategoria: "",
    id_sub_categoria: 0,
    sub_ncategoria: "",
    wholesaleTiers: [],
    category: { code: "15", name: "ALUMINIO" },
    brand: { code: "8", name: "MAYA" },
    salesUnit: { code: "2", name: "Caja" },
    unitsPerBox: 16,
    minimumSaleQuantity: null,
    status: "active",
    familyId: null,
    longDescription: "",
    specifications: { atributos_tecnicos: "" },
    modifiedAt: null,
    ...overrides,
  };
}

/// Producto real #24596 (HIELERAS > TELA > CHILLER > subcategoría CHILLER),
/// con atributos técnicos en CRLF y un valor vacío.
export function rawProductFullCategory(id: number, overrides: Partial<RawProduct> = {}): RawProduct {
  return rawProduct({
    id,
    sourceCode: "HT-16",
    name: "Hielera  flexible de tela 16 latas coleman gris ",
    publicPrice: 245,
    id_linea: 12,
    nlinea: "HIELERAS",
    id_grupo: 1,
    ngrupo: "TELA",
    id_categoria: 1,
    ncategoria: "CHILLER",
    id_sub_categoria: 1,
    sub_ncategoria: "CHILLER",
    category: { code: "12", name: "HIELERAS" },
    brand: { code: "40", name: "COLEMAN" },
    salesUnit: { code: "1", name: "Unidad" },
    unitsPerBox: 1,
    specifications: { atributos_tecnicos: "MEDIDA: 20.07x31.75c30.48 cm\r\nCAPACIDAD:16 latas\r\nUNI. EMPAQUE: \r\nMATERIAL: tela" },
    ...overrides,
  });
}

/// Filas de /catalogs: CHINA > PLATOS > PLANO (id_grupo 1) y ALUMINIO >
/// OLLAS (también id_grupo 1: los ids son relativos al padre), HIELERAS >
/// TELA > CHILLER, y líneas sin grupo como en el API real.
export const catalogRows = [
  { id_linea: 1, nlinea: "CHINA", id_grupo: 1, ngrupo: "PLATOS", id_categoria: 1, ncategoria: "PLANO", id_sub_categoria: 1, sub_ncategoria: "REDONDO" },
  { id_linea: 1, nlinea: "CHINA", id_grupo: 1, ngrupo: "PLATOS", id_categoria: 1, ncategoria: "PLANO", id_sub_categoria: 2, sub_ncategoria: "CUADRADO" },
  { id_linea: 15, nlinea: "ALUMINIO", id_grupo: 1, ngrupo: "OLLAS", id_categoria: 0, ncategoria: "", id_sub_categoria: 0, sub_ncategoria: "" },
  { id_linea: 12, nlinea: "HIELERAS", id_grupo: 1, ngrupo: "TELA", id_categoria: 1, ncategoria: "CHILLER", id_sub_categoria: 1, sub_ncategoria: "CHILLER" },
  { id_linea: 17, nlinea: "VARIOS", id_grupo: 0, ngrupo: "", id_categoria: 0, ncategoria: "", id_sub_categoria: 0, sub_ncategoria: "" },
];

export interface FakeApiData {
  products: RawProduct[];
  /// id → imágenes en formato nuevo [{url, primary, order}] o viejo [{url}].
  images: Record<number, unknown[]>;
  stock: Record<number, number>;
  catalogs?: unknown[];
}

export function imageUrl(id: number, n = 1): string {
  return `https://almaceneltesoro-aetcorp.com/imagenes/${id}-${n}.jpg`;
}

/// Imagen en formato nuevo para cada producto dado.
export function newFormatImages(ids: number[]): Record<number, unknown[]> {
  return Object.fromEntries(ids.map((id) => [id, [{ url: imageUrl(id), primary: true, order: 1 }]]));
}

export interface FakeServerOptions {
  /// Ítems por página (el servidor ignora `limit`, para forzar varias páginas).
  pageSize?: number;
  /// Devuelve una respuesta para interceptar una URL (ej. simular un 500).
  intercept?: (url: URL, callIndex: number) => Response | null;
}

/// fetch falso que implementa el contrato del API: cursor `after` = último
/// id entregado, `pagination.nextAfter` numérico (null al final), header
/// `ratelimit` como el real.
export function fakeAetFetch(data: FakeApiData, opts: FakeServerOptions = {}): typeof fetch & { calls: string[] } {
  const pageSize = opts.pageSize ?? 500;
  const calls: string[] = [];

  const fn = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url.pathname + url.search);
    const intercepted = opts.intercept?.(url, calls.length - 1);
    if (intercepted) return intercepted;

    const headers = { "content-type": "application/json", ratelimit: "limit=300, remaining=250, reset=40" };
    const resource = url.pathname.split("/").pop();

    if (resource === "catalogs") {
      return new Response(JSON.stringify({ data: { categories: data.catalogs ?? catalogRows, brands: [], salesUnits: [] }, meta: {} }), { status: 200, headers });
    }

    const ids = data.products.map((p) => p.id).sort((a, b) => a - b);
    let rows: unknown[];
    if (resource === "products") rows = [...data.products].sort((a, b) => a.id - b.id);
    else if (resource === "stock") rows = ids.map((id) => ({ id, sku: String(id), availableQuantity: data.stock[id] ?? 0 }));
    else if (resource === "images") rows = ids.map((id) => ({ id, sku: String(id), images: data.images[id] ?? [] }));
    else return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Ruta inexistente", requestId: "x" } }), { status: 404, headers });

    const after = Number(url.searchParams.get("after") ?? 0);
    const pending = rows.filter((r) => (r as { id: number }).id > after);
    const page = pending.slice(0, pageSize);
    const nextAfter = pending.length > pageSize ? (page[page.length - 1] as { id: number }).id : null;
    return new Response(JSON.stringify({ data: page, pagination: { limit: pageSize, nextAfter }, meta: { environment: "test" } }), { status: 200, headers });
  }) as typeof fetch & { calls: string[] };
  fn.calls = calls;
  return fn;
}

export function fakeClient(data: FakeApiData, opts: FakeServerOptions = {}): { client: AetClient; fetch: ReturnType<typeof fakeAetFetch>; sleeps: number[] } {
  const fetchImpl = fakeAetFetch(data, opts);
  const sleeps: number[] = [];
  const client = new AetClient({
    baseUrl: "https://api.test.local/integraciones/eltesoro",
    apiKey: "llave-de-prueba",
    fetchImpl,
    minIntervalMs: 0,
    maxRetries: 2,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { client, fetch: fetchImpl, sleeps };
}

/// ImageStore falso: registra cada subida y devuelve una URL "del bucket".
export function fakeImageStore(fail: (url: string) => boolean = () => false) {
  const uploads: { sourceUrl: string; destPath: string }[] = [];
  return {
    uploads,
    async upload(sourceUrl: string, destPath: string) {
      if (fail(sourceUrl)) throw new Error("HTTP 404 al descargar");
      uploads.push({ sourceUrl, destPath });
      return `https://storage.googleapis.com/bucket-de-prueba/${destPath}`;
    },
  };
}
