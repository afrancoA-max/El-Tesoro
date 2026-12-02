// Formas de respuesta de la API de catálogo (Módulo 02).
// Reflejan la respuesta real observada en staging — ver backend/src/routes/public/*.ts.

export interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

export interface CategoryNode {
  id: string;
  slug: string;
  nombre: string;
  descripcion: string | null;
  imagenUrl: string | null;
  orden: number;
  children: CategoryNode[];
}

export interface VarianteUnica {
  id: string;
  disponible: boolean;
}

export interface ProductListItem {
  id: string;
  slug: string;
  nombre: string;
  descripcionCorta: string | null;
  marca: string | null;
  categoria: { slug: string; nombre: string };
  // NUEVO-03: texto decimal fijo ("129.99"), igual que `ProductVariant.precio`
  // — antes era `number`, el único campo de precio de la API que no lo era.
  // `null` solo si el producto se quedó sin variantes activas con precio.
  precioDesde: string | null;
  disponible: boolean;
  // Vacío en casi todo el catálogo actual: depende de que el Excel de
  // origen tenga la columna "Material" (ver backend/scripts/import-catalog.ts).
  materiales: string[];
  imagenPrincipal: string | null;
  // Solo presente si el producto tiene exactamente una variante — permite
  // agregar al carrito directo desde la tarjeta (Módulo 05) sin pasar por
  // la ficha, donde sí hay que elegir Talla/Color/etc.
  varianteUnica: VarianteUnica | null;
  createdAt: string;
}

export interface PaginatedProducts {
  items: ProductListItem[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface VariantAttribute {
  tipo: string;
  valor: string;
}

export interface ProductImage {
  url: string;
  textoAlternativo: string | null;
  orden: number;
}

export interface ProductVariant {
  id: string;
  sku: string;
  precio: string;
  precioComparativo: string | null;
  activo: boolean;
  disponible: boolean;
  stockDisponible: number;
  atributos: VariantAttribute[];
  imagenes: ProductImage[];
}

export interface ProductDetail {
  id: string;
  slug: string;
  nombre: string;
  descripcionCorta: string | null;
  descripcionLarga: string | null;
  marca: string | null;
  especificaciones: Record<string, string> | null;
  estado: string;
  /** Venta mínima efectiva (propia del producto o la general). */
  cantidadMinimaVenta?: number;
  categoria: { slug: string; nombre: string };
  imagenes: ProductImage[];
  variantes: ProductVariant[];
  relacionados: ProductListItem[];
}

export interface SearchResultItem {
  slug: string;
  nombre: string;
  descripcionCorta: string | null;
  marca: string | null;
  precioDesde: string | null;
  disponible: boolean;
  imagenPrincipal: string | null;
  varianteUnica: VarianteUnica | null;
}

export interface PaginatedSearch {
  items: SearchResultItem[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface BannerSummary {
  id: string;
  titulo: string;
  subtitulo: string | null;
  imagenUrl: string;
  enlace: string;
  orden: number;
}

/** Filtro dinámico: una característica y sus valores (con cuántos productos tiene cada uno). */
export interface EspecificacionFacet {
  clave: string;
  valores: { valor: string; cantidad: number }[];
}

export interface CategoryFacets {
  marcas: string[];
  materiales: string[];
  /** Filtros dinámicos por características (puede no venir de un backend viejo). */
  especificaciones?: EspecificacionFacet[];
  // NUEVO-03: texto decimal fijo, igual que `precioDesde` del listado.
  precioMin: string | null;
  precioMax: string | null;
}

export interface SitemapEntry {
  slug: string;
  updatedAt: string;
}

export interface SitemapData {
  categorias: SitemapEntry[];
  productos: SitemapEntry[];
}

export interface ProductQueryParams {
  page?: number;
  limit?: number;
  precioMin?: number;
  precioMax?: number;
  marca?: string;
  material?: string;
  disponible?: boolean;
  /** Filtros dinámicos: { "Presentación": "Caja de 12 unidades" } → ?f.Presentación=... */
  especificaciones?: Record<string, string>;
  sort?: "precio_asc" | "precio_desc" | "novedad";
}
