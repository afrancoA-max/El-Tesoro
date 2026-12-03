// Imágenes editadas a mano para el inicio (fondo crema, sin texto ni marcos),
// en public/home/. Reemplazan a las fotos automáticas, que salían de la
// primera foto de producto de cada departamento: fichas del proveedor con
// texto y marcos de colores.
//
// Si un departamento no tiene imagen aquí (por ejemplo, uno nuevo), el
// inicio sigue usando su foto automática.

/** Círculos de "Comprar por categoría" (opción A), por slug de departamento. */
export const CATEGORY_IMAGES: Record<string, string> = {
  "cocina-y-coccion": "/home/categorias/cocina-y-coccion.jpg",
  termos: "/home/categorias/termos.jpg",
  electrodomesticos: "/home/categorias/electrodomesticos.jpg",
  "cristaleria-y-menaje-de-mesa": "/home/categorias/cristaleria-y-menaje-de-mesa.jpg",
  "bar-y-barista": "/home/categorias/bar-y-barista.jpg",
  "reposteria-y-cocina-auxiliar": "/home/categorias/reposteria-y-cocina-auxiliar.jpg",
  "hogar-y-varios": "/home/categorias/hogar-y-varios.jpg",
};

/** Mosaico del hero (opción B), en el orden en que se muestran. */
export const HERO_IMAGES: string[] = [
  "/home/hero/1-cocina-y-coccion.jpg",
  "/home/hero/2-cristaleria-y-menaje-de-mesa.jpg",
  "/home/hero/3-electrodomesticos.jpg",
  "/home/hero/4-hogar-y-varios.jpg",
  "/home/hero/5-termos.jpg",
  "/home/hero/6-bar-y-barista.jpg",
];
