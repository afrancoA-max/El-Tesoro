import { z } from "zod";
import { cleanOptional, cleanText } from "./normalize";

// Esquemas del API del ERP (contrato confirmado por el proveedor y
// verificado contra el ambiente de pruebas el 2026-12-02). Todos los objetos
// usan `.passthrough()`: un campo nuevo del proveedor nunca rompe el sync.
// Las transformaciones dejan los datos ya normalizados:
//   - niveles de jerarquía: 0, "", null → null (en pruebas "sin grupo" llega
//     como 0 / "", no como NULL como decía el contrato);
//   - precio: no numérico o <= 0 → 0 (0 = "sin precio asignado");
//   - unitsPerBox: <= 0 → null (en pruebas llega 0 en ~3,800 productos).

const numericId = z.union([z.number().int(), z.string().trim().regex(/^\d+$/)]).transform((v) => Number(v));

const levelId = z
  .union([z.number(), z.string()])
  .nullable()
  .optional()
  .transform((v) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : null;
  });

const optionalText = z.unknown().transform((v) => cleanOptional(v));

const codeName = z
  .object({
    code: z.union([z.string(), z.number()]).nullable().optional(),
    name: z.string().nullable().optional(),
  })
  .passthrough()
  .transform((v) => ({ code: cleanOptional(v.code), name: cleanOptional(v.name) }));

const positiveIntOrNull = z.unknown().transform((v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
});

export const aetProductSchema = z
  .object({
    id: numericId,
    sku: z.union([z.string(), z.number()]).nullable().optional(),
    sourceCode: optionalText,
    name: z.string().transform(cleanText).pipe(z.string().min(1, "name vacío")),
    publicPrice: z.unknown().transform((v) => {
      const n = Number(v ?? 0);
      return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
    }),
    currency: optionalText,
    status: z.string().transform((s) => s.trim().toLowerCase()),
    id_linea: levelId,
    nlinea: optionalText,
    id_grupo: levelId,
    ngrupo: optionalText,
    id_categoria: levelId,
    ncategoria: optionalText,
    id_sub_categoria: levelId,
    sub_ncategoria: optionalText,
    category: codeName.nullable().optional(),
    brand: codeName.nullable().optional(),
    salesUnit: codeName.nullable().optional(),
    unitsPerBox: positiveIntOrNull,
    minimumSaleQuantity: positiveIntOrNull,
    longDescription: z.string().nullable().optional(),
    specifications: z
      .object({ atributos_tecnicos: z.string().nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
    wholesaleTiers: z.array(z.unknown()).nullable().optional(),
    modifiedAt: z.string().nullable().optional(),
  })
  .passthrough();

export type AetProduct = z.infer<typeof aetProductSchema>;

export const aetStockSchema = z
  .object({
    id: numericId,
    sku: z.union([z.string(), z.number()]).nullable().optional(),
    availableQuantity: z.unknown().transform((v) => {
      const n = Number(v ?? 0);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    }),
  })
  .passthrough();

export type AetStock = z.infer<typeof aetStockSchema>;

// Formato nuevo: [{ url, primary, order }]. Formato viejo: [{ url }] (o
// incluso ["url"]), donde la primera es la principal.
const imageEntry = z.union([
  z.string().transform((url) => ({ url, primary: undefined as boolean | undefined, order: undefined as number | undefined })),
  z
    .object({
      url: z.string(),
      primary: z.boolean().nullable().optional(),
      order: z.union([z.number(), z.string()]).nullable().optional(),
    })
    .passthrough()
    .transform((v) => ({
      url: v.url,
      primary: v.primary ?? undefined,
      order: v.order === null || v.order === undefined || v.order === "" ? undefined : Number(v.order),
    })),
]);

export interface AetImage {
  url: string;
  primary: boolean;
  order: number;
}

/// Ordena por `order` (o por posición si no viene), descarta URLs que no
/// sean http(s) y las duplicadas, y garantiza exactamente una principal: la
/// marcada `primary`, o la primera si ninguna lo está (formato viejo). La
/// principal queda siempre en la posición 0.
export function normalizeImages(entries: z.infer<typeof imageEntry>[]): AetImage[] {
  const seen = new Set<string>();
  const valid = entries
    .map((e, index) => ({
      url: e.url.trim(),
      primary: e.primary === true,
      order: Number.isFinite(e.order) ? (e.order as number) : index + 1,
      index,
    }))
    .filter((e) => {
      if (!/^https?:\/\//i.test(e.url) || seen.has(e.url)) return false;
      seen.add(e.url);
      return true;
    })
    .sort((a, b) => a.order - b.order || a.index - b.index);

  if (valid.length === 0) return [];
  const primaryIndex = Math.max(0, valid.findIndex((e) => e.primary));
  const [primary] = valid.splice(primaryIndex, 1);
  return [primary, ...valid].map((e, i) => ({ url: e.url, primary: i === 0, order: i + 1 }));
}

export const aetProductImagesSchema = z
  .object({
    id: numericId,
    sku: z.union([z.string(), z.number()]).nullable().optional(),
    images: z
      .array(imageEntry)
      .nullable()
      .optional()
      .transform((v) => normalizeImages(v ?? [])),
  })
  .passthrough();

export type AetProductImages = z.infer<typeof aetProductImagesSchema>;

export const aetCatalogRowSchema = z
  .object({
    id_linea: levelId,
    nlinea: optionalText,
    id_grupo: levelId,
    ngrupo: optionalText,
    id_categoria: levelId,
    ncategoria: optionalText,
    id_sub_categoria: levelId,
    sub_ncategoria: optionalText,
  })
  .passthrough();

export type AetCatalogRow = z.infer<typeof aetCatalogRowSchema>;

export const aetCatalogsSchema = z
  .object({
    data: z
      .object({
        categories: z.array(z.unknown()).default([]),
      })
      .passthrough(),
  })
  .passthrough();

/// Página genérica: los ítems se validan uno por uno (ver client.ts) para
/// que un producto malformado no tumbe la página entera.
export const aetPageSchema = z
  .object({
    data: z.array(z.unknown()).nullable().optional(),
    pagination: z
      .object({ nextAfter: z.union([z.number(), z.string()]).nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

export const aetErrorBodySchema = z
  .object({
    error: z
      .object({ code: z.string().optional(), message: z.string().optional(), requestId: z.string().optional() })
      .passthrough(),
  })
  .passthrough();
