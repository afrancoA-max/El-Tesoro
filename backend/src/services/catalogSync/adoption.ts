import type { AetProduct } from "../../integrations/aet/schemas";
import { normalizeText } from "../../utils/normalizeText";

// Adopción de los productos que entraron por el importador de Excel
// (externalSource "excel_almacen_2026"): en vez de crear duplicados, cada
// uno se re-identifica con su id del API conservando slug (URLs ya
// indexadas), carritos, pedidos y fotos subidas a mano. Decisión aprobada el
// 2026-12-02.
//
// Emparejamiento por "Código" del Excel = sourceCode del ERP. Como sourceCode
// se repite: 1) candidato único; 2) si hay varios, el único activo; 3) si
// sigue habiendo varios, el único con el mismo nombre normalizado. Lo que no
// se resuelve queda como "ambiguo" para resolverlo a mano.
//
// IMPORTANTE: la ambigüedad se decide SIEMPRE sobre todos los productos del
// ERP con ese código, nunca "por eliminación". Si el elegido ya existe en la
// tienda (adoptado o creado en una corrida anterior, o elegido por otra fila
// en esta), el producto del Excel no se toca: es un posible duplicado. Antes
// se descartaban primero los ya existentes, y en la segunda corrida eso dejó
// un único candidato equivocado (un producto inactivo de otra medida) que se
// adoptó por eliminación — incidente del 2026-12-02.

export interface ExcelProductRef {
  productId: string;
  codigo: string;
  nombre: string;
}

export interface AdoptionResult {
  /// productId del Excel → id del API.
  matches: Map<string, number>;
  ambiguous: {
    productId: string;
    codigo: string;
    nombre: string;
    candidatos: number[];
    /// "varios_candidatos": no se pudo elegir uno; "ya_existe": el elegido ya
    /// es un producto de la tienda (posible duplicado del producto del Excel).
    motivo: "varios_candidatos" | "ya_existe";
  }[];
  sinCandidato: { productId: string; codigo: string; nombre: string }[];
}

export function matchExcelProducts(excel: ExcelProductRef[], aet: AetProduct[], yaEnTienda: Set<number>): AdoptionResult {
  const byCode = new Map<string, AetProduct[]>();
  for (const p of aet) {
    if (!p.sourceCode) continue;
    const list = byCode.get(p.sourceCode) ?? [];
    list.push(p);
    byCode.set(p.sourceCode, list);
  }

  const norm = (s: string) => normalizeText(s).replace(/\s+/g, " ");

  function pickFor(e: ExcelProductRef, level: 1 | 2 | 3): AetProduct | null {
    let pick = byCode.get(e.codigo.trim()) ?? [];
    if (level >= 2 && pick.length > 1) {
      const activos = pick.filter((p) => p.status === "active");
      if (activos.length === 1) pick = activos;
    }
    if (level >= 3 && pick.length > 1) {
      const sameName = pick.filter((p) => norm(p.name) === norm(e.nombre));
      if (sameName.length === 1) pick = sameName;
    }
    return pick.length === 1 ? pick[0] : null;
  }

  const matches = new Map<string, number>();
  const claimed = new Set<number>(yaEnTienda);
  const ambiguous: AdoptionResult["ambiguous"] = [];
  const sinCandidato: AdoptionResult["sinCandidato"] = [];
  const decided = new Set<ExcelProductRef>();

  // Pasadas de la regla más segura a la menos segura: un emparejamiento por
  // nombre nunca le gana el candidato a una fila que lo tenía como único.
  for (const level of [1, 2, 3] as const) {
    for (const e of excel) {
      if (decided.has(e)) continue;
      const pick = pickFor(e, level);
      if (!pick) continue;
      decided.add(e);
      if (claimed.has(pick.id)) {
        ambiguous.push({ ...e, candidatos: [pick.id], motivo: "ya_existe" });
      } else {
        matches.set(e.productId, pick.id);
        claimed.add(pick.id);
      }
    }
  }

  for (const e of excel) {
    if (decided.has(e)) continue;
    const candidates = byCode.get(e.codigo.trim()) ?? [];
    if (candidates.length === 0) sinCandidato.push(e);
    else ambiguous.push({ ...e, candidatos: candidates.map((p) => p.id), motivo: "varios_candidatos" });
  }

  return { matches, ambiguous, sinCandidato };
}
