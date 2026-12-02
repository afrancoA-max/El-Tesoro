import { Prisma } from "@prisma/client";
import { minMoney, stockVendible } from "@el-tesoro/shared";
import { prisma } from "../config/prisma";
import { AppError } from "../utils/AppError";
import { getCategoryWithDescendantIds } from "./categories.service";
import { effectiveSaleMinimum, getDefaultSaleMinimum, publicEspecificaciones } from "./saleMinimum.service";
import { visibleProductSql, visibleProductWhere } from "./storefrontVisibility.service";
import { buildPaginatedResult, PaginatedResult, PaginationParams } from "../utils/pagination";

export type ProductSort = "precio_asc" | "precio_desc" | "novedad";

export interface ProductListFilters {
  precioMin?: number;
  precioMax?: number;
  marca?: string;
  material?: string;
  disponible?: boolean;
  /// Filtros dinámicos por características (`Product.especificaciones`):
  /// [{ clave: "Presentación", valor: "Caja de 12 unidades" }]. Todos deben
  /// cumplirse (AND).
  especificaciones?: { clave: string; valor: string }[];
  sort: ProductSort;
}

const productWithVariants = Prisma.validator<Prisma.ProductDefaultArgs>()({
  include: {
    variants: {
      where: { activo: true },
      include: { inventory: true, images: true, atributos: { include: { attributeValue: { include: { attributeType: true } } } } },
    },
    images: { orderBy: { orden: "asc" } },
    categoria: true,
  },
});
type ProductWithVariants = Prisma.ProductGetPayload<typeof productWithVariants>;

function toSummary(product: ProductWithVariants) {
  // NUEVO-03: texto decimal fijo ("129.99"), igual que el resto de la API de
  // dinero (carrito, ficha) — antes salía como `number` (Math.min sobre
  // Number(precio)), el único endpoint de catálogo que rompía esa regla.
  const precioDesde = minMoney(product.variants.map((v) => v.precio.toString()));
  // NUEVO-02: stock vendible, no cantidadDisponible sola — ver
  // shared/src/inventory.ts.
  const disponible = product.variants.some((v) => stockVendible(v.inventory) > 0);
  const materiales = Array.from(
    new Set(
      product.variants.flatMap((v) =>
        v.atributos
          .filter((a) => a.attributeValue.attributeType.nombre === "Material")
          .map((a) => a.attributeValue.valor),
      ),
    ),
  );

  // Solo cuando el producto tiene exactamente una variante (sin selector de
  // Talla/Color/etc.) se puede agregar al carrito directo desde la tarjeta,
  // sin pasar por la ficha — ver docs/plan/05-carrito.md punto 2. Con más de
  // una variante, la tarjeta no tiene forma de saber cuál eligió el cliente.
  const varianteUnica =
    product.variants.length === 1
      ? { id: product.variants[0].id, disponible: stockVendible(product.variants[0].inventory) > 0 }
      : null;

  return {
    id: product.id,
    slug: product.slug,
    nombre: product.nombre,
    descripcionCorta: product.descripcionCorta,
    marca: product.marca,
    categoria: { slug: product.categoria.slug, nombre: product.categoria.nombre },
    precioDesde,
    disponible,
    // Vacío hoy para casi todo el catálogo: el importador de Excel (Módulo
    // 02) recién empezó a leer una columna "Material" opcional — ver
    // import-catalog.ts. El campo existe para que el filtro de material del
    // frontend funcione en cuanto haya datos, sin otro cambio de API.
    materiales,
    imagenPrincipal: product.images[0]?.url ?? product.variants[0]?.images?.[0]?.url ?? null,
    varianteUnica,
    createdAt: product.createdAt,
  };
}

// CAT-02: `precioDesde`/`disponible` son las columnas desnormalizadas en
// `products` (mantenidas por el importador, ver import-catalog.ts) — permiten
// filtrar, ordenar y paginar en SQL sin cargar el catálogo completo de la
// categoría en memoria en cada request.
function buildProductListWhere(
  categoryId: string,
  descendantIds: string[],
  filters: ProductListFilters,
): Prisma.ProductWhereInput {
  const variantConditions: Prisma.ProductWhereInput[] = [];

  if (filters.material) {
    variantConditions.push({
      variants: {
        some: {
          activo: true,
          atributos: {
            some: {
              attributeValue: {
                valor: { equals: filters.material, mode: "insensitive" },
                attributeType: { nombre: "Material" },
              },
            },
          },
        },
      },
    });
  }

  return {
    estado: "activo",
    categoriaId: { in: [categoryId, ...descendantIds] },
    ...(filters.marca ? { marca: { equals: filters.marca, mode: "insensitive" } } : {}),
    ...(filters.disponible !== undefined ? { disponible: filters.disponible } : {}),
    ...(filters.precioMin !== undefined || filters.precioMax !== undefined
      ? {
          precioDesde: {
            ...(filters.precioMin !== undefined ? { gte: filters.precioMin } : {}),
            ...(filters.precioMax !== undefined ? { lte: filters.precioMax } : {}),
          },
        }
      : {}),
    ...(variantConditions.length > 0 || (filters.especificaciones?.length ?? 0) > 0
      ? {
          AND: [
            ...variantConditions,
            ...(filters.especificaciones ?? []).map((f) => ({ especificaciones: { path: [f.clave], equals: f.valor } })),
          ],
        }
      : {}),
  };
}

export async function listProductsByCategory(
  categorySlug: string,
  filters: ProductListFilters,
  pagination: PaginationParams,
): Promise<PaginatedResult<ReturnType<typeof toSummary>>> {
  const { categoryId, descendantIds } = await getCategoryWithDescendantIds(categorySlug);
  // AND (no spread): el filtro "disponible" del cliente no debe poder
  // anular "ocultar sin existencia".
  const where: Prisma.ProductWhereInput = { AND: [await visibleProductWhere(), buildProductListWhere(categoryId, descendantIds, filters)] };

  const orderBy: Prisma.ProductOrderByWithRelationInput =
    filters.sort === "precio_asc"
      ? { precioDesde: "asc" }
      : filters.sort === "precio_desc"
        ? { precioDesde: "desc" }
        : { createdAt: "desc" }; // novedad

  const [items, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy,
      skip: pagination.skip,
      take: pagination.limit,
      ...productWithVariants,
    }),
    prisma.product.count({ where }),
  ]);

  return buildPaginatedResult(items.map(toSummary), total, pagination);
}

/// Filtro dinámico: una característica de los productos de la categoría con
/// sus valores y cuántos productos tienen cada uno.
export interface EspecificacionFacet {
  clave: string;
  valores: { valor: string; cantidad: number }[];
}

export interface CategoryFacets {
  marcas: string[];
  materiales: string[];
  /// Filtros dinámicos: salen solos de `especificaciones` (lo que trae el ERP:
  /// Presentación hoy; Material, Capacidad, Medida... cuando el ERP los llene).
  especificaciones: EspecificacionFacet[];
  // NUEVO-03: texto decimal fijo, igual que `precioDesde` en el listado —
  // antes salían como `number` (único rincón de las facetas con ese tipo).
  precioMin: string | null;
  precioMax: string | null;
}

// CAT-02/CAT-03: antes las facetas (marcas, materiales) se calculaban en el
// frontend a partir de los primeros 100 productos del listado paginado — si
// la categoría tenía más, faltaban marcas. Este endpoint las calcula con
// `groupBy`/`aggregate` sobre TODOS los productos activos de la categoría
// (y sus subcategorías), independiente de la paginación.
export async function getCategoryFacets(categorySlug: string): Promise<CategoryFacets> {
  const { categoryId, descendantIds } = await getCategoryWithDescendantIds(categorySlug);
  const categoriaId = { in: [categoryId, ...descendantIds] };
  const visible = await visibleProductWhere();

  const [marcasGroup, materiales, precioAgg, especificaciones] = await Promise.all([
    prisma.product.groupBy({
      by: ["marca"],
      where: { ...visible, categoriaId, marca: { not: null } },
    }),
    prisma.attributeValue.findMany({
      where: {
        attributeType: { nombre: "Material" },
        variants: { some: { variant: { activo: true, product: { ...visible, categoriaId } } } },
      },
      select: { valor: true },
      distinct: ["valor"],
    }),
    prisma.product.aggregate({
      where: { ...visible, categoriaId },
      _min: { precioDesde: true },
      _max: { precioDesde: true },
    }),
    getEspecificacionFacets([categoryId, ...descendantIds]),
  ]);

  return {
    marcas: marcasGroup.map((g) => g.marca).filter((m): m is string => Boolean(m)).sort(),
    materiales: materiales.map((m) => m.valor).sort(),
    especificaciones,
    // .toFixed(2), no .toString(): decimal.js recorta ceros de cola.
    precioMin: precioAgg._min.precioDesde?.toFixed(2) ?? null,
    precioMax: precioAgg._max.precioDesde?.toFixed(2) ?? null,
  };
}

// Características que nunca sirven como filtro (identifican un solo producto).
const ESPECIFICACIONES_NO_FILTRABLES = new Set(["Código"]);
// Orden preferido; las demás van después, en orden alfabético.
const ORDEN_FACETAS = ["Presentación", "Material", "Color", "Capacidad", "Medida", "Unidades por empaque", "Subcategoría"];
const MAX_VALORES_POR_FACETA = 40;

const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });

/// Filtros dinámicos de una categoría: cada clave de `especificaciones`
/// (texto, no interna) se vuelve filtro si tiene al menos 2 valores y alguno
/// se repite en 2+ productos (si cada producto tiene un valor distinto, no
/// filtra nada útil). Se calcula en SQL sobre todos los productos activos.
export async function getEspecificacionFacets(categoryIds: string[]): Promise<EspecificacionFacet[]> {
  const visible = await visibleProductSql("p");
  const rows = await prisma.$queryRaw<{ clave: string; valor: string; cantidad: number }[]>`
    SELECT kv.key AS clave, kv.value #>> '{}' AS valor, COUNT(*)::int AS cantidad
    FROM products p, jsonb_each(p.especificaciones) AS kv
    WHERE ${visible}
      AND p."categoriaId" = ANY(${categoryIds})
      AND jsonb_typeof(p.especificaciones) = 'object'
      AND jsonb_typeof(kv.value) = 'string'
      AND left(kv.key, 1) <> '_'
    GROUP BY 1, 2`;

  const porClave = new Map<string, { valor: string; cantidad: number }[]>();
  for (const r of rows) {
    if (ESPECIFICACIONES_NO_FILTRABLES.has(r.clave) || !r.valor.trim()) continue;
    const list = porClave.get(r.clave) ?? [];
    list.push({ valor: r.valor, cantidad: r.cantidad });
    porClave.set(r.clave, list);
  }

  const facets: EspecificacionFacet[] = [];
  for (const [clave, valores] of porClave) {
    if (valores.length < 2 || valores.length > MAX_VALORES_POR_FACETA) continue;
    if (!valores.some((v) => v.cantidad >= 2)) continue;
    facets.push({ clave, valores: valores.sort((a, b) => collator.compare(a.valor, b.valor)) });
  }
  const rank = (c: string) => {
    const i = ORDEN_FACETAS.indexOf(c);
    return i === -1 ? ORDEN_FACETAS.length : i;
  };
  return facets.sort((a, b) => rank(a.clave) - rank(b.clave) || collator.compare(a.clave, b.clave));
}

export async function getProductBySlug(slug: string) {
  // CAT-01: un slug en borrador/descontinuado no debe responder 200 (Google
  // lo indexaría y la ficha mostraría variantes que luego fallan al
  // agregarlas al carrito) — findFirst en vez de findUnique porque
  // necesitamos combinar el slug con el filtro de estado.
  const visible = await visibleProductWhere();
  const product = await prisma.product.findFirst({
    where: { slug, ...visible },
    include: {
      categoria: true,
      images: { orderBy: { orden: "asc" } },
      variants: {
        where: { activo: true },
        include: {
          images: { orderBy: { orden: "asc" } },
          inventory: true,
          atributos: { include: { attributeValue: { include: { attributeType: true } } } },
        },
      },
      relatedFrom: {
        where: { relatedProduct: visible },
        include: { relatedProduct: { ...productWithVariants } },
      },
    },
  });

  if (!product) {
    throw AppError.notFound("PRODUCT_NOT_FOUND", `No existe el producto con slug '${slug}'.`);
  }

  // Nadie ha curado relaciones todavía (tabla ProductRelation vacía en la
  // práctica — no hay panel admin para eso, ver Módulo 08), así que caemos a
  // "otros productos de la misma categoría" para que la sección de
  // relacionados no quede vacía mientras tanto. Misma forma que el listado
  // de categoría (toSummary) para que ProductCard los renderice igual.
  const RELACIONADOS_MAX = 7;
  const relacionados =
    product.relatedFrom.length > 0
      ? product.relatedFrom.slice(0, RELACIONADOS_MAX).map((r) => toSummary(r.relatedProduct))
      : (
          await prisma.product.findMany({
            where: { ...visible, categoriaId: product.categoriaId, id: { not: product.id } },
            take: RELACIONADOS_MAX,
            orderBy: { createdAt: "desc" },
            ...productWithVariants,
          })
        ).map(toSummary);

  return {
    id: product.id,
    slug: product.slug,
    nombre: product.nombre,
    descripcionCorta: product.descripcionCorta,
    descripcionLarga: product.descripcionLarga,
    marca: product.marca,
    // Sin claves internas ("_origen" del sync del ERP, etc.).
    especificaciones: publicEspecificaciones(product.especificaciones),
    estado: product.estado,
    // Venta mínima efectiva (propia del producto o el ajuste general): la
    // ficha arranca el selector de cantidad aquí y el carrito la exige.
    cantidadMinimaVenta: effectiveSaleMinimum(product.cantidadMinimaVenta, await getDefaultSaleMinimum()),
    categoria: { slug: product.categoria.slug, nombre: product.categoria.nombre },
    imagenes: product.images.map((img) => ({ url: img.url, textoAlternativo: img.textoAlternativo, orden: img.orden })),
    variantes: product.variants.map((v) => ({
      id: v.id,
      sku: v.sku,
      // .toFixed(2), no la Decimal cruda: su toJSON usa toString(), que
      // recorta ceros de cola ("150" en vez de "150.00").
      precio: v.precio.toFixed(2),
      precioComparativo: v.precioComparativo?.toFixed(2) ?? null,
      activo: v.activo,
      disponible: stockVendible(v.inventory) > 0,
      // CAR-03/NUEVO-02: la ficha necesita el stock VENDIBLE real (no solo
      // el booleano `disponible`, y no cantidadDisponible sola una vez que
      // existan reservas) para el selector de cantidad de 1 a min(stock, 99).
      stockDisponible: stockVendible(v.inventory),
      atributos: v.atributos.map((a) => ({
        tipo: a.attributeValue.attributeType.nombre,
        valor: a.attributeValue.valor,
      })),
      imagenes: v.images.map((img) => img.url),
    })),
    relacionados,
  };
}
