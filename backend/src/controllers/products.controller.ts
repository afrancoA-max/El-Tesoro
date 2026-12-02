import type { NextFunction, Request, Response } from "express";
import { getCategoryFacets, getProductBySlug, listProductsByCategory } from "../services/products.service";
import { parsePagination } from "../utils/pagination";
import { productListQuerySchema } from "../validators/productList.validator";

/// Filtros dinámicos por característica: `?f.Presentación=Caja%20de%2012%20unidades`
/// (un parámetro por característica). Express deja "f.<clave>" como nombre
/// literal del parámetro (qs sin allowDots).
function parseEspecificacionFilters(query: Request["query"]): { clave: string; valor: string }[] {
  const filtros: { clave: string; valor: string }[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (!key.startsWith("f.") || typeof value !== "string") continue;
    const clave = key.slice(2).trim();
    const valor = value.trim();
    if (!clave || !valor || clave.length > 80 || valor.length > 200 || clave.startsWith("_")) continue;
    filtros.push({ clave, valor });
    if (filtros.length >= 10) break;
  }
  return filtros;
}

export async function listProductsByCategoryController(req: Request, res: Response, next: NextFunction) {
  try {
    const query = productListQuerySchema.parse(req.query);
    const pagination = parsePagination(req.query);

    const result = await listProductsByCategory(
      req.params.slug,
      {
        precioMin: query.precioMin,
        precioMax: query.precioMax,
        marca: query.marca,
        material: query.material,
        disponible: query.disponible,
        especificaciones: parseEspecificacionFilters(req.query),
        sort: query.sort,
      },
      pagination,
    );

    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
}

export async function getCategoryFacetsController(req: Request, res: Response, next: NextFunction) {
  try {
    const facets = await getCategoryFacets(req.params.slug);
    res.json({ success: true, data: facets });
  } catch (error) {
    next(error);
  }
}

export async function getProductController(req: Request, res: Response, next: NextFunction) {
  try {
    const product = await getProductBySlug(req.params.slug);
    res.json({ success: true, data: product });
  } catch (error) {
    next(error);
  }
}
