import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";

// Ocultar en la tienda los productos sin existencia (decisión del
// 2026-12-02): mientras el ERP de pruebas no tenga existencias reales ni las
// fotos estén definidas, la tienda muestra solo lo que se puede vender.
//  - vive en la tabla settings (clave `ocultar_sin_existencia`), no en
//    código: se prende/apaga desde el panel (Sincronización ERP) o con
//    `sync-aet ocultar-sin-existencia on|off`, sin desplegar;
//  - no toca los productos: siguen "activo" en el panel. Solo cambia qué
//    devuelve la API pública (listados, búsqueda, ficha, colecciones,
//    conteos de categorías, sitemap). En cuanto un producto recibe
//    existencia vuelve a aparecer solo;
//  - "sin existencia" = `Product.disponible` falso (stock vendible 0 en
//    todas sus variantes, mantenido por triggers — ver schema.prisma).
// Sin caché a propósito: es una búsqueda por llave primaria y así el cambio
// se ve al instante en todas las instancias.

export const OCULTAR_SIN_EXISTENCIA_KEY = "ocultar_sin_existencia";

export async function getOcultarSinExistencia(): Promise<boolean> {
  const setting = await prisma.setting.findUnique({ where: { clave: OCULTAR_SIN_EXISTENCIA_KEY } });
  return setting?.valor === "true";
}

export async function setOcultarSinExistencia(valor: boolean): Promise<boolean> {
  if (!valor) {
    await prisma.setting.deleteMany({ where: { clave: OCULTAR_SIN_EXISTENCIA_KEY } });
    return false;
  }
  await prisma.setting.upsert({
    where: { clave: OCULTAR_SIN_EXISTENCIA_KEY },
    update: { valor: "true" },
    create: { clave: OCULTAR_SIN_EXISTENCIA_KEY, valor: "true" },
  });
  return true;
}

/// Condición de "visible en la tienda" para consultas Prisma.
export async function visibleProductWhere(): Promise<{ estado: "activo"; disponible?: true }> {
  return (await getOcultarSinExistencia()) ? { estado: "activo", disponible: true } : { estado: "activo" };
}

/// La misma condición para SQL crudo, sobre la tabla `products` con el alias
/// dado (ej. "p"; vacío = sin alias).
export async function visibleProductSql(alias = ""): Promise<Prisma.Sql> {
  const col = (name: string) => Prisma.raw(alias ? `${alias}."${name}"` : `"${name}"`);
  return (await getOcultarSinExistencia())
    ? Prisma.sql`${col("estado")} = 'activo' AND ${col("disponible")}`
    : Prisma.sql`${col("estado")} = 'activo'`;
}
