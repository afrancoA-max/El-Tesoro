import type { AetCatalogRow, AetProduct } from "../../integrations/aet/schemas";

// Árbol Línea > Grupo > Categoría a partir de /catalogs. Los ids de grupo y
// categoría del ERP son RELATIVOS a su padre (id_grupo 1 es PLATOS en CHINA y
// OLLAS en ALUMINIO), así que la clave de cada nodo es siempre la
// combinación completa: "L15", "L1-G1", "L1-G1-C1". La subcategoría NO es
// nodo del menú: se guarda como especificación del producto (son medidas o
// presentaciones).

export type CategoryLevel = "linea" | "grupo" | "categoria";

export interface CategoryNode {
  key: string;
  nombre: string;
  nivel: CategoryLevel;
  parentKey: string | null;
  /// "catalogs" si vino de /catalogs; "producto" si se dedujo de un producto
  /// porque /catalogs no lo trae (ej. una línea nueva).
  origen: "catalogs" | "producto";
}

export const lineKey = (l: number) => `L${l}`;
export const groupKey = (l: number, g: number) => `L${l}-G${g}`;
export const categoryKey = (l: number, g: number, c: number) => `L${l}-G${g}-C${c}`;

/// Línea de respaldo para un producto sin línea reconocible (no ocurre en
/// los datos de prueba, pero `categoriaId` es obligatorio).
export const FALLBACK_KEY = "L0";
const FALLBACK_NAME = "SIN CLASIFICAR";

export class CategoryTree {
  readonly nodes = new Map<string, CategoryNode>();

  private add(node: CategoryNode): void {
    const existing = this.nodes.get(node.key);
    // /catalogs gana sobre lo deducido de un producto; entre dos filas de
    // /catalogs se queda el primer nombre no vacío.
    if (!existing || (existing.origen === "producto" && node.origen === "catalogs")) this.nodes.set(node.key, node);
  }

  static fromCatalogRows(rows: AetCatalogRow[]): CategoryTree {
    const tree = new CategoryTree();
    for (const row of rows) {
      if (!row.id_linea || !row.nlinea) continue;
      const l = row.id_linea;
      tree.add({ key: lineKey(l), nombre: row.nlinea, nivel: "linea", parentKey: null, origen: "catalogs" });
      if (!row.id_grupo || !row.ngrupo) continue;
      const g = row.id_grupo;
      tree.add({ key: groupKey(l, g), nombre: row.ngrupo, nivel: "grupo", parentKey: lineKey(l), origen: "catalogs" });
      if (!row.id_categoria || !row.ncategoria) continue;
      tree.add({ key: categoryKey(l, g, row.id_categoria), nombre: row.ncategoria, nivel: "categoria", parentKey: groupKey(l, g), origen: "catalogs" });
    }
    return tree;
  }

  /// Nodo donde va el producto: la categoría si la trae completa, si no el
  /// grupo, si no la línea. Si algún nivel no existe en /catalogs se crea
  /// con los nombres del propio producto (la línea, con `category.code/name`
  /// si hace falta). Devuelve si quedó en un nivel más fino que la línea.
  resolveForProduct(p: AetProduct): { key: string; detallada: boolean } {
    const lineaId = p.id_linea ?? (p.category?.code && /^\d+$/.test(p.category.code) ? Number(p.category.code) : null);
    if (!lineaId || lineaId <= 0) {
      this.add({ key: FALLBACK_KEY, nombre: FALLBACK_NAME, nivel: "linea", parentKey: null, origen: "producto" });
      return { key: FALLBACK_KEY, detallada: false };
    }

    const lk = lineKey(lineaId);
    if (!this.nodes.has(lk)) {
      const nombre = p.nlinea ?? p.category?.name ?? `LÍNEA ${lineaId}`;
      this.add({ key: lk, nombre, nivel: "linea", parentKey: null, origen: "producto" });
    }

    if (!p.id_grupo) return { key: lk, detallada: false };
    const gk = groupKey(lineaId, p.id_grupo);
    if (!this.nodes.has(gk)) {
      if (!p.ngrupo) return { key: lk, detallada: false };
      this.add({ key: gk, nombre: p.ngrupo, nivel: "grupo", parentKey: lk, origen: "producto" });
    }

    if (!p.id_categoria) return { key: gk, detallada: true };
    const ck = categoryKey(lineaId, p.id_grupo, p.id_categoria);
    if (!this.nodes.has(ck)) {
      if (!p.ncategoria) return { key: gk, detallada: true };
      this.add({ key: ck, nombre: p.ncategoria, nivel: "categoria", parentKey: gk, origen: "producto" });
    }
    return { key: ck, detallada: true };
  }

  /// La clave más sus ancestros, de la raíz hacia abajo.
  pathTo(key: string): CategoryNode[] {
    const path: CategoryNode[] = [];
    let current = this.nodes.get(key);
    while (current) {
      path.unshift(current);
      current = current.parentKey ? this.nodes.get(current.parentKey) : undefined;
    }
    return path;
  }

  /// Solo los nodos que usa al menos un producto guardado (y sus
  /// ancestros), ordenados padre antes que hijo. Así el menú no se llena de
  /// los ~100 grupos vacíos que trae /catalogs.
  nodesNeededFor(keys: Iterable<string>): CategoryNode[] {
    const needed = new Map<string, CategoryNode>();
    for (const key of keys) for (const node of this.pathTo(key)) needed.set(node.key, node);
    const depth = (n: CategoryNode) => (n.nivel === "linea" ? 0 : n.nivel === "grupo" ? 1 : 2);
    return [...needed.values()].sort((a, b) => depth(a) - depth(b) || a.key.localeCompare(b.key));
  }
}
