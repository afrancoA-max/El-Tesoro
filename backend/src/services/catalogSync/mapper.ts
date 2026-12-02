import { createHash } from "node:crypto";
import { aetSku } from "../../integrations/aet/constants";
import type { AetImage, AetProduct } from "../../integrations/aet/schemas";
import { labelForAtributo, parseAtributosTecnicos } from "./attributes";
import type { CategoryTree } from "./categoryTree";

// Mapeo puro (sin base de datos) de un producto del API a nuestro modelo.
// Subir MAPPER_VERSION cuando cambie la forma de mapear: cambia el hash de
// todos los productos y la siguiente corrida los reescribe.
// v2 (2026-12-02): reprocesa todo para aplicar la limpieza de fotos viejas
// del mapa del proveedor (ver fotoDuplicadaDelErp en catalogSync.service).
export const MAPPER_VERSION = 2;

/// Clave de `especificaciones` reservada para datos del ERP que no se
/// muestran en la ficha (la API pública y ProductViewer omiten las claves
/// que empiezan con "_").
export const ORIGEN_SPEC_KEY = "_origen";

export interface ProductOrigenSpecs {
  atributosTecnicos: { texto: string; valores: Record<string, string>; lineasSinClave: string[] } | null;
  unidadVenta: { codigo: string | null; nombre: string | null } | null;
  unidadesPorCaja: number | null;
  subcategoria: { id: number; nombre: string } | null;
  linea: { id: number | null; nombre: string | null };
}

export interface MappedProduct {
  aetId: number;
  externalId: string;
  sku: string;
  nombre: string;
  marca: string | null;
  codigoInterno: string | null;
  /// 0 = sin precio asignado (nunca se guarda como precio vendible), salvo
  /// que esté activo el precio temporal (ver `precioTemporal`).
  precio: number;
  /// true si el ERP trae precio 0 y se usó el precio temporal configurado
  /// (ajuste `precio_temporal_sin_precio`): medida provisional mientras el
  /// ERP de pruebas no tenga precios. Se reporta como pendiente.
  precioTemporal: boolean;
  unidadVentaCodigo: string | null;
  erpActivo: boolean;
  categoryKey: string;
  categoriaDetallada: boolean;
  /// Claves visibles en la ficha que escribe el sync.
  especificaciones: Record<string, string>;
  origen: ProductOrigenSpecs;
  images: AetImage[];
  hash: string;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/// Hash sobre el JSON ORIGINAL del proveedor (producto + su entrada de
/// imágenes) más la versión del mapeo: si nada de eso cambió, no hay nada
/// que reescribir.
/// `extra` entra al hash solo cuando aplica (hoy: el precio temporal usado),
/// para que activar, cambiar o apagar el precio temporal reescriba justo los
/// productos afectados.
export function hashProduct(rawProduct: unknown, rawImages: unknown, extra?: Record<string, unknown>): string {
  return createHash("sha256")
    .update(stableStringify({ v: MAPPER_VERSION, product: rawProduct, images: rawImages ?? null, ...(extra ? { extra } : {}) }))
    .digest("hex");
}

/// "REDONDO" → "Redondo", "16 CMS" → "16 cms". Solo para valores escritos
/// todo en mayúsculas; lo demás se deja tal cual (el original queda en
/// `_origen`).
export function displayCase(value: string): string {
  if (!/[A-ZÁÉÍÓÚÑ]/.test(value) || value !== value.toUpperCase()) return value;
  const lower = value.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export function presentacion(unidadVentaCodigo: string | null, unidadesPorCaja: number | null): string | null {
  if (unidadVentaCodigo === "2") return unidadesPorCaja && unidadesPorCaja > 1 ? `Caja de ${unidadesPorCaja} unidades` : "Caja";
  if (unidadVentaCodigo === "1") return "Unidad";
  return null;
}

export interface MapOptions {
  /// Precio a usar cuando el ERP trae 0 (null/0 = apagado).
  precioTemporal?: number | null;
}

export function mapProduct(
  p: AetProduct,
  images: AetImage[],
  tree: CategoryTree,
  raw: { product: unknown; images: unknown } = { product: p, images },
  opts: MapOptions = {},
): MappedProduct {
  const usaPrecioTemporal = !(p.publicPrice > 0) && !!opts.precioTemporal && opts.precioTemporal > 0;
  const { key, detallada } = tree.resolveForProduct(p);
  const atributos = parseAtributosTecnicos(p.specifications?.atributos_tecnicos);
  const unidadVentaCodigo = p.salesUnit?.code ?? null;

  const especificaciones: Record<string, string> = {};
  if (p.sourceCode) especificaciones["Código"] = p.sourceCode;
  const pres = presentacion(unidadVentaCodigo, p.unitsPerBox);
  if (pres) especificaciones["Presentación"] = pres;
  if (p.sub_ncategoria && p.id_sub_categoria) especificaciones["Subcategoría"] = displayCase(p.sub_ncategoria);
  if (atributos) {
    for (const [k, v] of Object.entries(atributos.valores)) {
      const label = labelForAtributo(k);
      if (!especificaciones[label]) especificaciones[label] = displayCase(v);
    }
  }

  return {
    aetId: p.id,
    externalId: String(p.id),
    sku: aetSku(p.id),
    nombre: p.name,
    marca: p.brand?.name ?? null,
    codigoInterno: p.sourceCode,
    precio: usaPrecioTemporal ? (opts.precioTemporal as number) : p.publicPrice,
    precioTemporal: usaPrecioTemporal,
    unidadVentaCodigo,
    erpActivo: p.status === "active",
    categoryKey: key,
    categoriaDetallada: detallada,
    especificaciones,
    origen: {
      atributosTecnicos: atributos,
      unidadVenta: p.salesUnit ? { codigo: p.salesUnit.code, nombre: p.salesUnit.name } : null,
      unidadesPorCaja: p.unitsPerBox,
      subcategoria: p.id_sub_categoria && p.sub_ncategoria ? { id: p.id_sub_categoria, nombre: p.sub_ncategoria } : null,
      linea: { id: p.id_linea, nombre: p.nlinea ?? p.category?.name ?? null },
    },
    images,
    hash: hashProduct(raw.product, raw.images, usaPrecioTemporal ? { precioTemporal: opts.precioTemporal } : undefined),
  };
}

// ---------------------------------------------------------------------------
// "No pisar lo que el admin editó a mano". `valoresOrigen` guarda lo último
// que escribió el sync; si el valor actual ya no coincide, lo cambió una
// persona y se respeta.
// ---------------------------------------------------------------------------

export interface ValoresOrigen {
  nombre?: string;
  marca?: string | null;
  categoriaId?: string;
  estado?: "activo" | "borrador" | "descontinuado";
  especificaciones?: Record<string, string>;
}

/// Valor a escribir en un campo editable: el del ERP, salvo que el actual
/// difiera de lo último que escribió el sync (edición manual).
export function pickOwned<T>(actual: T, ultimoDelSync: T | undefined, siguiente: T): { value: T; conservadoManual: boolean } {
  if (ultimoDelSync === undefined) return { value: siguiente, conservadoManual: false };
  if (stableStringify(actual) === stableStringify(ultimoDelSync)) return { value: siguiente, conservadoManual: false };
  return { value: actual, conservadoManual: true };
}

/// Mezcla especificaciones: conserva claves agregadas por el admin y
/// valores que el admin cambió; reemplaza/quita las demás claves del sync;
/// `_origen` siempre se reescribe.
export function mergeEspecificaciones(
  actual: Record<string, unknown> | null,
  ultimoDelSync: Record<string, string> | undefined,
  siguiente: Record<string, string>,
  origen: ProductOrigenSpecs,
): { especificaciones: Record<string, unknown>; conservadasManual: string[] } {
  const current = actual ?? {};
  const previous = ultimoDelSync ?? {};
  const result: Record<string, unknown> = {};
  const conservadasManual: string[] = [];

  for (const [k, v] of Object.entries(current)) {
    if (k === ORIGEN_SPEC_KEY) continue;
    const eraDelSync = Object.prototype.hasOwnProperty.call(previous, k);
    if (!eraDelSync) {
      // Clave agregada por una persona (o de antes del sync): se conserva,
      // salvo que el sync no la haya escrito nunca y ahora sí la traiga
      // con el mismo nombre — ahí gana el ERP solo si nunca hubo sync.
      if (ultimoDelSync === undefined && k in siguiente) continue;
      result[k] = v;
    } else if (v !== previous[k]) {
      result[k] = v;
      conservadasManual.push(k);
    }
  }
  for (const [k, v] of Object.entries(siguiente)) {
    if (!(k in result)) result[k] = v;
  }
  result[ORIGEN_SPEC_KEY] = origen;
  return { especificaciones: result, conservadasManual };
}
