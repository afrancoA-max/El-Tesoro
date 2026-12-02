import { Prisma, type ProductStatus, type SyncTrigger } from "@prisma/client";
import type { MotivoPendiente, SyncRunView } from "@el-tesoro/shared";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { prisma } from "../../config/prisma";
import {
  AET_SOURCE,
  aetProductImagesSchema,
  aetProductSchema,
  aetStockSchema,
  createAetClientFromEnv,
  type AetClient,
  type AetImage,
  type AetProduct,
  type AetStock,
} from "../../integrations/aet";
import { normalizeText } from "../../utils/normalizeText";
import { ensureUniqueCategorySlug, ensureUniqueProductSlug, slugify } from "../../utils/slug";
import { matchExcelProducts } from "./adoption";
import { CategoryTree, type CategoryNode } from "./categoryTree";
import { createGcsImageStore, imageDestPath, mapWithConcurrency, type ImageStore } from "./imageStore";
import { displayCase, mapProduct, mergeEspecificaciones, pickOwned, type MappedProduct, type ValoresOrigen } from "./mapper";
import { getPrecioTemporal } from "./precioTemporal";
import { decideEstado, evaluatePublication, type Estado } from "./publicationRule";
import { applyStock } from "./stockSync.service";
import { finishRun, RunReport, startRun } from "./syncRuns";

// Sincronización completa del catálogo desde el API del ERP (AET Corp):
// /catalogs + /products + /images (+ /stock para nacer con existencias).
//
//   1. DESCARGA todo. Si cualquier recurso falla tras los reintentos, la
//      corrida se aborta sin aplicar NADA (así jamás se desactiva con datos
//      parciales).
//   2. PLAN en memoria contra la base: crear / actualizar / sin cambios /
//      descontinuar, y el estado resultante de cada producto.
//   3. FRENO: si se fueran a despublicar (descontinuar o bajar a borrador)
//      más del 10% de los productos publicados, no se aplica nada y queda la
//      alerta en el reporte — salvo corrida "forzada" (autorizada a mano).
//   4. APLICA: categorías, fotos (descarga + bucket), productos (una
//      transacción cada uno) y existencias.
//
// Con `dryRun` se detiene después del paso 3: el reporte dice qué haría.

export const EXCEL_SOURCE = "excel_almacen_2026";

/// Fotos que subió el importador de Excel: `productos/{fila}-{n}.{ext}`.
const EXCEL_IMAGE_PATH = /\/productos\/\d+-\d+\.[a-z]+$/i;

/// Fotos viejas que no se deben mostrar junto a las del ERP:
///  - las del importador de Excel (solo al adoptar, si el ERP trae foto);
///  - las de la carga por mapa del proveedor (`productos-aet/{id}_N.*` o
///    `productos-aet/{id}.*`). Revisión del 2026-12-02 (40 + 70 fotos): la
///    primera es byte por byte la foto del API; las demás son la MISMA imagen
///    en otra resolución (~2/3) o la foto de OTRO producto de la familia,
///    otro color o modelo (~1/3). Ninguna aporta, así que:
///      · si el ERP trae foto → se quitan todas las del mapa;
///      · si el ERP no trae foto → se deja solo la primera (`_1` o sin número).
export function fotoDuplicadaDelErp(url: string, aetId: number, adopting: boolean, erpTieneFotos: boolean): boolean {
  if (erpTieneFotos && adopting && EXCEL_IMAGE_PATH.test(url)) return true;
  const m = new RegExp(`/productos-aet/${aetId}(?:_(\\d+))?\\.[a-z0-9]+$`, "i").exec(url);
  if (!m) return false;
  if (erpTieneFotos) return true;
  return Number(m[1] ?? 1) > 1;
}

export interface CatalogSyncOptions {
  origen: SyncTrigger;
  userId?: string | null;
  dryRun?: boolean;
  /// Autoriza pasar el freno del 10% (primera carga, limpieza masiva).
  forzar?: boolean;
  /// No descarga ni sube fotos (útil en local sin credenciales de GCS). Para
  /// la regla de publicación cuenta como "tiene foto" si el API dice que hay.
  sinImagenes?: boolean;
  client?: AetClient;
  imageStore?: ImageStore;
  maxUnpublishRatio?: number;
}

interface Downloaded {
  catalogRows: Awaited<ReturnType<AetClient["fetchCatalogs"]>>["rows"];
  products: AetProduct[];
  productRaws: unknown[];
  invalidProductIds: Set<number>;
  imagesById: Map<number, { images: AetImage[]; raw: unknown }>;
  stock: AetStock[];
}

const productSelect = {
  id: true,
  slug: true,
  externalId: true,
  externalSource: true,
  estado: true,
  nombre: true,
  marca: true,
  categoriaId: true,
  especificaciones: true,
  hashOrigen: true,
  valoresOrigen: true,
  motivosPendientes: true,
  rawPayload: true,
  variants: {
    select: { id: true, sku: true, precio: true, activo: true, externalId: true, inventory: { select: { variantId: true } } },
    orderBy: { createdAt: "asc" as const },
  },
  images: { select: { id: true, url: true, urlOrigen: true, orden: true }, orderBy: { orden: "asc" as const } },
} satisfies Prisma.ProductSelect;

type CurrentProduct = Prisma.ProductGetPayload<{ select: typeof productSelect }>;

interface PlannedChange {
  mapped: MappedProduct;
  raw: unknown;
  current: CurrentProduct | null;
  adopting: boolean;
  estado: Estado;
  /// Estado que se guarda en valoresOrigen.estado (el decidido por reglas,
  /// o el anterior si una persona pausó el producto a mano).
  estadoOrigen: Estado;
  motivos: MotivoPendiente[];
}

interface Plan {
  creates: PlannedChange[];
  updates: PlannedChange[];
  unchanged: CurrentProduct[];
  deactivations: CurrentProduct[];
  categoryNodes: CategoryNode[];
  publicados: number;
  despublicar: number;
}

async function download(client: AetClient, report: RunReport): Promise<Downloaded> {
  const catalogs = await client.fetchCatalogs();
  const products = await client.fetchAll("products", aetProductSchema);
  const images = await client.fetchAll("images", aetProductImagesSchema);
  const stock = await client.fetchAll("stock", aetStockSchema);

  for (const inv of [...catalogs.invalid, ...products.invalid, ...images.invalid, ...stock.invalid]) report.error(inv.ref, inv.mensaje);

  report.resumen.productosDescargados = products.items.length;
  report.resumen.filasCatalogo = catalogs.rows.length;
  report.resumen.paginas = products.pages + images.pages + stock.pages;
  report.resumen.solicitudesApi = client.requestCount;

  const imagesById = new Map<number, { images: AetImage[]; raw: unknown }>();
  images.items.forEach((item, i) => imagesById.set(item.id, { images: item.images, raw: images.raws[i] }));

  return {
    catalogRows: catalogs.rows,
    products: products.items,
    productRaws: products.raws,
    invalidProductIds: new Set(products.invalid.map((i) => i.id).filter((id): id is number => id !== null)),
    imagesById,
    stock: stock.items,
  };
}

function countMotivos(target: Partial<Record<MotivoPendiente, number>>, motivos: Iterable<string>): void {
  for (const m of motivos) target[m as MotivoPendiente] = (target[m as MotivoPendiente] ?? 0) + 1;
}

async function buildPlan(
  data: Downloaded,
  report: RunReport,
  opts: CatalogSyncOptions,
  precioTemporal: number | null,
): Promise<{ plan: Plan; tree: CategoryTree }> {
  const tree = CategoryTree.fromCatalogRows(data.catalogRows);

  const existing = await prisma.product.findMany({ where: { externalSource: AET_SOURCE }, select: productSelect });
  const existingByExt = new Map(existing.map((p) => [p.externalId as string, p]));

  // Adopción (una sola vez) de los productos del importador de Excel.
  const excelProducts = await prisma.product.findMany({ where: { externalSource: EXCEL_SOURCE }, select: productSelect });
  const adoptedByAetId = new Map<number, CurrentProduct>();
  if (excelProducts.length > 0) {
    const refs = excelProducts.map((p) => ({
      productId: p.id,
      codigo: String((p.rawPayload as Record<string, unknown> | null)?.["Código"] ?? "").trim(),
      nombre: p.nombre,
    }));
    const alreadyAet = new Set(existing.map((p) => Number(p.externalId)));
    const result = matchExcelProducts(refs, data.products, alreadyAet);
    const byId = new Map(excelProducts.map((p) => [p.id, p]));
    for (const [productId, aetId] of result.matches) adoptedByAetId.set(aetId, byId.get(productId)!);
    report.resumen.excelAdoptados = result.matches.size;
    if (result.ambiguous.length + result.sinCandidato.length > 0) {
      report.alertas.push(
        `${result.ambiguous.length + result.sinCandidato.length} productos del Excel no se pudieron emparejar con el ERP y quedaron como estaban: revísalos en el panel (filtra por origen Excel) y descontinúalos si ya existen como producto del ERP.`,
      );
      for (const a of result.ambiguous) {
        report.error(
          `excel ${a.codigo}`,
          a.motivo === "ya_existe"
            ? `Posible duplicado: "${a.nombre}" corresponde al id ${a.candidatos[0]} del ERP, que ya existe en la tienda`
            : `Ambiguo: "${a.nombre}" coincide con los ids ${a.candidatos.join(", ")} del ERP`,
        );
      }
      for (const a of result.sinCandidato) report.error(`excel ${a.codigo}`, `Sin producto del ERP con ese código: "${a.nombre}"`);
    }
  }

  const plan: Plan = { creates: [], updates: [], unchanged: [], deactivations: [], categoryNodes: [], publicados: 0, despublicar: 0 };
  const seen = new Set<number>(data.invalidProductIds);
  const neededKeys = new Set<string>();
  let inactivosIgnorados = 0;

  data.products.forEach((p, index) => {
    seen.add(p.id);
    const img = data.imagesById.get(p.id);
    const images = img?.images ?? [];
    const mapped = mapProduct(p, images, tree, { product: data.productRaws[index], images: img?.raw ?? null }, { precioTemporal });
    const current = existingByExt.get(mapped.externalId) ?? adoptedByAetId.get(p.id) ?? null;

    if (!current) {
      // Decisión del 2026-12-02: un inactivo del ERP que nunca tuvimos no se
      // crea (son ~23,500 en pruebas).
      if (!mapped.erpActivo) {
        inactivosIgnorados += 1;
        return;
      }
      const evaluation = evaluatePublication({
        erpActivo: true,
        precio: mapped.precio,
        precioTemporal: mapped.precioTemporal,
        unidadVentaCodigo: mapped.unidadVentaCodigo,
        tieneFoto: images.length > 0,
        categoriaDetallada: mapped.categoriaDetallada,
      });
      const estado = decideEstado({ erpActivo: true, publicable: evaluation.publicable, actual: null, ultimoDelSync: null });
      plan.creates.push({ mapped, raw: data.productRaws[index], current: null, adopting: false, estado, estadoOrigen: estado, motivos: evaluation.motivos });
      neededKeys.add(mapped.categoryKey);
      return;
    }

    const adopting = current.externalSource !== AET_SOURCE;
    if (current.estado === "activo") plan.publicados += 1;
    if (!adopting && current.hashOrigen === mapped.hash) {
      plan.unchanged.push(current);
      return;
    }

    const valores = (current.valoresOrigen as ValoresOrigen | null) ?? {};
    const manualImages = current.images.filter((i) => !i.urlOrigen && !fotoDuplicadaDelErp(i.url, p.id, adopting, images.length > 0));
    const evaluation = evaluatePublication({
      erpActivo: mapped.erpActivo,
      precio: mapped.precio,
      precioTemporal: mapped.precioTemporal,
      unidadVentaCodigo: mapped.unidadVentaCodigo,
      tieneFoto: images.length > 0 || manualImages.length > 0,
      categoriaDetallada: mapped.categoriaDetallada,
    });
    const estado = decideEstado({ erpActivo: mapped.erpActivo, publicable: evaluation.publicable, actual: current.estado, ultimoDelSync: valores.estado ?? null });
    const reglas = mapped.erpActivo ? (evaluation.publicable ? "activo" : "borrador") : "descontinuado";
    const pausado = estado !== reglas;
    plan.updates.push({
      mapped,
      raw: data.productRaws[index],
      current,
      adopting,
      estado,
      estadoOrigen: pausado ? (valores.estado ?? estado) : estado,
      motivos: evaluation.motivos,
    });
    neededKeys.add(mapped.categoryKey);
    if (current.estado === "activo" && estado !== "activo") plan.despublicar += 1;
  });

  // Productos que teníamos y ya no vienen en el API → descontinuado.
  for (const p of existing) {
    if (seen.has(Number(p.externalId))) continue;
    if (p.estado !== "activo") {
      if (p.estado !== "descontinuado") plan.deactivations.push(p);
      continue;
    }
    plan.publicados += 1;
    plan.despublicar += 1;
    plan.deactivations.push(p);
  }

  plan.categoryNodes = tree.nodesNeededFor(neededKeys);
  report.resumen.inactivosErpIgnorados = inactivosIgnorados;
  if (opts.sinImagenes) report.resumen.sinImagenes = true;
  return { plan, tree };
}

// ---------------------------------------------------------------------------
// Categorías
// ---------------------------------------------------------------------------

interface CategoryRef {
  id: string;
  nombre: string;
  slug: string;
}

async function ensureCategories(nodes: CategoryNode[], report: RunReport, dryRun: boolean): Promise<Map<string, CategoryRef>> {
  const refs = new Map<string, CategoryRef>();
  const existing = await prisma.category.findMany({ where: { externalSource: AET_SOURCE } });
  const byKey = new Map(existing.map((c) => [c.externalKey as string, c]));

  for (const node of nodes) {
    const display = displayCase(node.nombre);
    const found = byKey.get(node.key);
    if (found) {
      // Renombrar solo si el admin no cambió el nombre visible.
      const adminEdited = found.nombreOrigen !== null && found.nombre !== displayCase(found.nombreOrigen);
      if (found.nombreOrigen !== node.nombre && !adminEdited) {
        if (!dryRun) await prisma.category.update({ where: { id: found.id }, data: { nombre: display, nombreOrigen: node.nombre } });
        report.count("categoriasRenombradas");
        refs.set(node.key, { id: found.id, nombre: display, slug: found.slug });
      } else {
        if (found.nombreOrigen !== node.nombre && !dryRun) await prisma.category.update({ where: { id: found.id }, data: { nombreOrigen: node.nombre } });
        refs.set(node.key, { id: found.id, nombre: found.nombre, slug: found.slug });
      }
      continue;
    }

    // Una línea del ERP cuyo nombre coincide con una categoría que ya existe
    // (las del seed: "Aluminio", "Teflon"...) se adopta: conserva su slug,
    // nombre, imagen, orden y departamento.
    if (node.nivel === "linea") {
      const match = await prisma.category.findFirst({ where: { slug: slugify(node.nombre), externalSource: null } });
      if (match) {
        if (!dryRun) await prisma.category.update({ where: { id: match.id }, data: { externalSource: AET_SOURCE, externalKey: node.key, nombreOrigen: node.nombre } });
        report.count("categoriasAdoptadas");
        refs.set(node.key, { id: match.id, nombre: match.nombre, slug: match.slug });
        continue;
      }
    }

    const parent = node.parentKey ? refs.get(node.parentKey) : undefined;
    const baseSlug = slugify(parent ? `${parent.slug}-${node.nombre}` : node.nombre);
    report.count("categoriasCreadas");
    if (node.nivel === "linea") {
      report.alertas.push(`Línea "${display}" creada en la raíz del menú: muévela a su departamento desde el panel (Catálogo › Categorías).`);
    }
    if (dryRun) {
      refs.set(node.key, { id: `dry-${node.key}`, nombre: display, slug: baseSlug });
      continue;
    }
    const slug = await ensureUniqueCategorySlug(baseSlug);
    const created = await prisma.category.create({
      data: { slug, nombre: display, parentId: parent?.id ?? null, externalSource: AET_SOURCE, externalKey: node.key, nombreOrigen: node.nombre },
    });
    refs.set(node.key, { id: created.id, nombre: created.nombre, slug: created.slug });
  }
  return refs;
}

// ---------------------------------------------------------------------------
// Fotos: se suben antes de escribir los productos (en paralelo, máx. 6).
// ---------------------------------------------------------------------------

async function uploadImages(changes: PlannedChange[], store: ImageStore, report: RunReport): Promise<Map<string, string | Error>> {
  const jobs: { aetId: number; url: string }[] = [];
  const seen = new Set<string>();
  for (const change of changes) {
    const already = new Set((change.current?.images ?? []).map((i) => i.urlOrigen).filter(Boolean));
    for (const img of change.mapped.images) {
      if (already.has(img.url) || seen.has(img.url)) continue;
      seen.add(img.url);
      jobs.push({ aetId: change.mapped.aetId, url: img.url });
    }
  }

  const uploaded = new Map<string, string | Error>();
  await mapWithConcurrency(jobs, 6, async (job) => {
    try {
      uploaded.set(job.url, await store.upload(job.url, imageDestPath(job.aetId, job.url)));
      report.count("imagenesSubidas");
    } catch (error) {
      uploaded.set(job.url, error as Error);
      report.error(`producto ${job.aetId}`, `No se pudo copiar la foto ${job.url}: ${(error as Error).message}`);
    }
  });
  return uploaded;
}

// ---------------------------------------------------------------------------
// Productos
// ---------------------------------------------------------------------------

function precioDecimal(precio: number): string {
  return precio.toFixed(2);
}

function busquedaDe(nombre: string, marca: string | null, categoria: string, codigo: string | null): string {
  return normalizeText(`${nombre} ${marca ?? ""} ${categoria} ${codigo ?? ""}`).replace(/\s+/g, " ");
}

/// Fotos finales del producto según lo que se pudo subir. Devuelve si hubo
/// alguna foto del ERP que no se pudo copiar (para no guardar el hash y
/// reintentar en la siguiente corrida).
function resolveImages(change: PlannedChange, uploaded: Map<string, string | Error> | null) {
  const currentByOrigen = new Map((change.current?.images ?? []).filter((i) => i.urlOrigen).map((i) => [i.urlOrigen as string, i]));
  const desired: { urlOrigen: string; url: string; existingId: string | null }[] = [];
  let failed = false;
  for (const img of change.mapped.images) {
    const existing = currentByOrigen.get(img.url);
    if (existing) {
      desired.push({ urlOrigen: img.url, url: existing.url, existingId: existing.id });
      continue;
    }
    const result = uploaded?.get(img.url);
    if (typeof result === "string") desired.push({ urlOrigen: img.url, url: result, existingId: null });
    else failed = true;
  }
  return { desired, failed };
}

async function writeImages(
  tx: Prisma.TransactionClient,
  productId: string,
  variantId: string,
  nombre: string,
  current: CurrentProduct | null,
  desired: ReturnType<typeof resolveImages>["desired"],
  esDuplicada: (url: string) => boolean,
): Promise<number> {
  const currentImages = current?.images ?? [];
  const keepOrigen = new Set(desired.map((d) => d.urlOrigen));
  const toDelete = currentImages.filter((i) => (i.urlOrigen && !keepOrigen.has(i.urlOrigen)) || (!i.urlOrigen && esDuplicada(i.url)));
  if (toDelete.length > 0) await tx.productImage.deleteMany({ where: { id: { in: toDelete.map((i) => i.id) } } });
  const deleted = new Set(toDelete.map((i) => i.id));

  const ids: string[] = [];
  for (let i = 0; i < desired.length; i += 1) {
    const d = desired[i];
    if (d.existingId) {
      await tx.productImage.update({ where: { id: d.existingId }, data: { orden: i } });
      ids.push(d.existingId);
    } else {
      const created = await tx.productImage.create({ data: { productId, url: d.url, urlOrigen: d.urlOrigen, orden: i, textoAlternativo: nombre } });
      ids.push(created.id);
    }
  }
  // Fotos subidas a mano: se conservan, después de las del ERP.
  const manual = currentImages.filter((i) => !i.urlOrigen && !deleted.has(i.id));
  for (let i = 0; i < manual.length; i += 1) {
    await tx.productImage.update({ where: { id: manual[i].id }, data: { orden: desired.length + i } });
    ids.push(manual[i].id);
  }
  await tx.productVariant.update({ where: { id: variantId }, data: { imagenPrincipalId: ids[0] ?? null } });
  return ids.length;
}

async function applyChange(
  change: PlannedChange,
  categories: Map<string, CategoryRef>,
  uploaded: Map<string, string | Error> | null,
  stockById: Map<number, number>,
  sinImagenes: boolean,
): Promise<{ estado: Estado; motivos: MotivoPendiente[] }> {
  const { mapped, current } = change;
  const categoria = categories.get(mapped.categoryKey);
  if (!categoria) throw new Error(`categoría ${mapped.categoryKey} no resuelta`);

  const images = sinImagenes ? null : resolveImages(change, uploaded);
  const esDuplicada = (url: string) => fotoDuplicadaDelErp(url, mapped.aetId, change.adopting, mapped.images.length > 0);
  const manualCount = (current?.images ?? []).filter((i) => !i.urlOrigen && !esDuplicada(i.url)).length;
  const tieneFoto = images ? images.desired.length + manualCount > 0 : mapped.images.length > 0 || manualCount > 0;

  const valores = (current?.valoresOrigen as ValoresOrigen | null) ?? {};
  const evaluation = evaluatePublication({
    erpActivo: mapped.erpActivo,
    precio: mapped.precio,
    precioTemporal: mapped.precioTemporal,
    unidadVentaCodigo: mapped.unidadVentaCodigo,
    tieneFoto,
    categoriaDetallada: mapped.categoriaDetallada,
  });
  const estado = decideEstado({ erpActivo: mapped.erpActivo, publicable: evaluation.publicable, actual: current?.estado ?? null, ultimoDelSync: valores.estado ?? null });
  const reglas: Estado = mapped.erpActivo ? (evaluation.publicable ? "activo" : "borrador") : "descontinuado";
  const estadoOrigen = estado !== reglas ? (valores.estado ?? estado) : estado;

  const nombre = pickOwned(current?.nombre ?? mapped.nombre, valores.nombre, mapped.nombre).value;
  const marca = pickOwned(current?.marca ?? mapped.marca, valores.marca, mapped.marca).value;
  const categoriaId = pickOwned(current?.categoriaId ?? categoria.id, valores.categoriaId, categoria.id).value;
  const categoriaNombre = categoriaId === categoria.id ? categoria.nombre : ((await prisma.category.findUnique({ where: { id: categoriaId } }))?.nombre ?? "");
  const specs = mergeEspecificaciones(
    (current?.especificaciones as Record<string, unknown> | null) ?? null,
    current && !change.adopting ? valores.especificaciones : undefined,
    mapped.especificaciones,
    mapped.origen,
  );

  const nuevosValores: ValoresOrigen = {
    nombre: mapped.nombre,
    marca: mapped.marca,
    categoriaId: categoria.id,
    estado: estadoOrigen,
    especificaciones: mapped.especificaciones,
  };
  const hasPrice = mapped.precio > 0;
  const stock = stockById.get(mapped.aetId) ?? 0;

  const data = {
    nombre,
    marca,
    categoriaId,
    codigoInterno: mapped.codigoInterno,
    especificaciones: specs.especificaciones as Prisma.InputJsonValue,
    estado: estado as ProductStatus,
    busqueda: busquedaDe(nombre, marca, categoriaNombre, mapped.codigoInterno),
    rawPayload: change.raw as Prisma.InputJsonValue,
    syncedAt: new Date(),
    // Si alguna foto no se pudo copiar — o la corrida fue --sin-imagenes y
    // no se intentó — no se guarda el hash: la próxima corrida con fotos
    // vuelve a procesar el producto aunque el ERP no lo haya cambiado.
    hashOrigen: images && !images.failed ? mapped.hash : null,
    valoresOrigen: nuevosValores as Prisma.InputJsonValue,
    motivosPendientes: evaluation.motivos,
  };

  await prisma.$transaction(
    async (tx) => {
      let productId: string;
      let variantId: string;

      if (!current) {
        const slug = await ensureUniqueProductSlug(slugify(mapped.nombre));
        const product = await tx.product.create({ data: { ...data, slug, externalSource: AET_SOURCE, externalId: mapped.externalId } });
        productId = product.id;
        const variant = await tx.productVariant.create({
          data: {
            productId,
            sku: mapped.sku,
            externalId: mapped.externalId,
            precio: hasPrice ? precioDecimal(mapped.precio) : "0.00",
            activo: hasPrice,
            inventory: { create: { cantidadDisponible: stock, umbralStockBajo: 5 } },
          },
        });
        variantId = variant.id;
      } else {
        productId = current.id;
        await tx.product.update({
          where: { id: productId },
          data: { ...data, ...(change.adopting ? { externalSource: AET_SOURCE, externalId: mapped.externalId } : {}) },
        });
        const variant =
          current.variants.find((v) => v.externalId === mapped.externalId && v.sku === mapped.sku) ??
          current.variants.find((v) => v.sku === mapped.sku) ??
          current.variants.find((v) => v.externalId === mapped.externalId) ??
          current.variants[0];
        if (variant) {
          // Precio 0 nunca se guarda como vendible: se desactiva la variante
          // y se conserva el último precio real.
          await tx.productVariant.update({
            where: { id: variant.id },
            data: {
              sku: mapped.sku,
              externalId: mapped.externalId,
              activo: hasPrice,
              ...(hasPrice ? { precio: precioDecimal(mapped.precio) } : {}),
            },
          });
          if (!variant.inventory) await tx.inventory.create({ data: { variantId: variant.id, cantidadDisponible: stock, umbralStockBajo: 5 } });
          variantId = variant.id;
        } else {
          const created = await tx.productVariant.create({
            data: {
              productId,
              sku: mapped.sku,
              externalId: mapped.externalId,
              precio: hasPrice ? precioDecimal(mapped.precio) : "0.00",
              activo: hasPrice,
              inventory: { create: { cantidadDisponible: stock, umbralStockBajo: 5 } },
            },
          });
          variantId = created.id;
        }
      }

      if (images) await writeImages(tx, productId, variantId, nombre, current, images.desired, esDuplicada);
    },
    { timeout: 30_000 },
  );

  return { estado, motivos: evaluation.motivos };
}

// ---------------------------------------------------------------------------
// Orquestación
// ---------------------------------------------------------------------------

export async function runCatalogSync(opts: CatalogSyncOptions): Promise<SyncRunView> {
  const run = await startRun("catalogo", opts.origen, { dryRun: opts.dryRun, forzada: opts.forzar, userId: opts.userId });
  return executeCatalogSync(run.id, opts);
}

export async function executeCatalogSync(runId: string, opts: CatalogSyncOptions): Promise<SyncRunView> {
  const report = new RunReport();
  const client = opts.client ?? createAetClientFromEnv();
  const started = Date.now();

  let data: Downloaded;
  try {
    data = await download(client, report);
  } catch (error) {
    report.alertas.push(`Descarga incompleta: ${(error as Error).message}. No se aplicó ningún cambio (ni altas ni desactivaciones).`);
    logger.error({ err: error }, "Sync catálogo: descarga incompleta");
    return finishRun(runId, report, "abortada", { descargaCompleta: false });
  }

  try {
    // Precio temporal (settings): provisional mientras el ERP no tenga precios.
    const precioTemporal = await getPrecioTemporal();
    if (precioTemporal) {
      report.resumen.precioTemporal = precioTemporal.toFixed(2);
      report.alertas.push(
        `Precio temporal ACTIVO: los productos que el ERP trae con precio 0 se venden a Q${precioTemporal.toFixed(2)}. Apágalo en cuanto el ERP tenga precios reales.`,
      );
    }
    const { plan } = await buildPlan(data, report, opts, precioTemporal);
    const dryRun = opts.dryRun ?? false;

    // Freno de seguridad.
    const ratio = opts.maxUnpublishRatio ?? env.aetMaxUnpublishRatio;
    report.resumen.publicadosAntes = plan.publicados;
    report.resumen.porDespublicar = plan.despublicar;
    if (plan.publicados > 0 && plan.despublicar > plan.publicados * ratio) {
      const pct = Math.round((plan.despublicar / plan.publicados) * 100);
      const msg = `Freno de seguridad: esta corrida despublicaría ${plan.despublicar} de ${plan.publicados} productos publicados (${pct}%, límite ${Math.round(ratio * 100)}%).`;
      if (dryRun && !opts.forzar) {
        // Una vista previa nunca aplica nada: se avisa que la corrida real
        // se frenaría, pero el reporte de "qué haría" se completa igual.
        report.alertas.push(`${msg} Al aplicarla se detendría y necesitaría autorización ("Aplicar de todos modos").`);
      } else if (!opts.forzar) {
        report.alertas.push(`${msg} No se aplicó ningún cambio. Si es correcto (ej. primera carga), autorízalo con "Aplicar de todos modos".`);
        fillPlanCounts(report, plan);
        report.resumen.duracionSegundos = Math.round((Date.now() - started) / 1000);
        return finishRun(runId, report, "abortada", { descargaCompleta: true });
      } else {
        report.alertas.push(`${msg} ${dryRun ? "Vista previa autorizada" : "Aplicado porque la corrida fue autorizada a mano"}.`);
      }
    }

    if (dryRun) {
      await ensureCategories(plan.categoryNodes, report, true);
      fillPlanCounts(report, plan);
      report.resumen.duracionSegundos = Math.round((Date.now() - started) / 1000);
      return finishRun(runId, report, "completada", { descargaCompleta: true });
    }

    const categories = await ensureCategories(plan.categoryNodes, report, false);
    const changes = [...plan.creates, ...plan.updates];
    const uploaded = opts.sinImagenes
      ? null
      : await uploadImages(changes, opts.imageStore ?? createGcsImageStore(env.productImagesBucket, env.aetImageHosts), report);
    const stockById = new Map(data.stock.map((s) => [s.id, s.availableQuantity]));

    for (const change of changes) {
      try {
        const result = await applyChange(change, categories, uploaded, stockById, opts.sinImagenes ?? false);
        if (change.current) {
          report.actualizados += 1;
          if (change.adopting) report.count("adoptadosAplicados");
          if (change.current.estado === "activo" && result.estado === "descontinuado") report.desactivados += 1;
          else if (change.current.estado === "activo" && result.estado === "borrador") report.despublicados += 1;
          else if (change.current.estado !== "descontinuado" && result.estado === "descontinuado") report.desactivados += 1;
        } else {
          report.creados += 1;
        }
      } catch (error) {
        report.error(`producto ${change.mapped.aetId}`, (error as Error).message);
        logger.error({ err: error, aetId: change.mapped.aetId }, "Sync catálogo: falló un producto");
      }
    }
    report.sinCambios = plan.unchanged.length;

    for (const p of plan.deactivations) {
      try {
        const valores = (p.valoresOrigen as ValoresOrigen | null) ?? {};
        await prisma.product.update({
          where: { id: p.id },
          data: {
            estado: "descontinuado",
            motivosPendientes: [...new Set([...p.motivosPendientes, "inactivo_en_erp"])],
            valoresOrigen: { ...valores, estado: "descontinuado" } as Prisma.InputJsonValue,
            syncedAt: new Date(),
          },
        });
        report.desactivados += 1;
      } catch (error) {
        report.error(`producto ${p.externalId}`, `No se pudo descontinuar: ${(error as Error).message}`);
      }
    }

    const stock = await applyStock(data.stock);
    report.resumen.existenciasActualizadas = stock.actualizados;

    const pendientes = await prisma.$queryRaw<{ motivo: string; total: bigint }[]>`
      SELECT unnest("motivosPendientes") AS motivo, COUNT(*) AS total
      FROM products WHERE "externalSource" = ${AET_SOURCE} AND estado <> 'descontinuado'
      GROUP BY 1`;
    report.pendientesPorMotivo = Object.fromEntries(pendientes.map((r) => [r.motivo, Number(r.total)]));
    report.resumen.publicadosDespues = await prisma.product.count({ where: { externalSource: AET_SOURCE, estado: "activo" } });
    report.resumen.solicitudesApi = client.requestCount;
    report.resumen.duracionSegundos = Math.round((Date.now() - started) / 1000);
    return finishRun(runId, report, "completada", { descargaCompleta: true });
  } catch (error) {
    report.error("corrida", (error as Error).message);
    logger.error({ err: error }, "Sync catálogo: falló");
    return finishRun(runId, report, "fallida", { descargaCompleta: true });
  }
}

/// Conteos "lo que haría" para vista previa y para corridas frenadas.
function fillPlanCounts(report: RunReport, plan: Plan): void {
  report.creados = plan.creates.length;
  report.actualizados = plan.updates.length;
  report.sinCambios = plan.unchanged.length;
  let desactivados = plan.deactivations.length;
  let despublicados = 0;
  for (const u of plan.updates) {
    if (u.current?.estado !== "descontinuado" && u.estado === "descontinuado") desactivados += 1;
    else if (u.current?.estado === "activo" && u.estado === "borrador") despublicados += 1;
  }
  report.desactivados = desactivados;
  report.despublicados = despublicados;
  const motivos: Partial<Record<MotivoPendiente, number>> = {};
  for (const c of [...plan.creates, ...plan.updates]) if (c.estado !== "descontinuado") countMotivos(motivos, c.motivos);
  for (const u of plan.unchanged) if (u.estado !== "descontinuado") countMotivos(motivos, u.motivosPendientes);
  report.pendientesPorMotivo = motivos;
  report.resumen.publicadosEstimados =
    [...plan.creates, ...plan.updates].filter((c) => c.estado === "activo").length + plan.unchanged.filter((u) => u.estado === "activo").length;
  // Los conteos son "lo que haría" (vista previa o corrida frenada).
  report.resumen.conteosEstimados = true;
}
