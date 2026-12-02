import { afterAll, beforeEach, describe, expect, it } from "vitest";
import supertest from "supertest";
import { prisma } from "../src/config/prisma";
import { runCatalogSync } from "../src/services/catalogSync/catalogSync.service";
import { setPrecioTemporal } from "../src/services/catalogSync/precioTemporal";
import { runStockSync } from "../src/services/catalogSync/stockSync.service";
import { createTestApp } from "./helpers/app";
import { disconnectDb, resetDb } from "./helpers/db";
import { createPaidOrder } from "./helpers/factories";
import { fakeClient, fakeImageStore, imageUrl, newFormatImages, rawProduct, rawProductFullCategory, type FakeApiData, type RawProduct } from "./fixtures/aet";

// Integración del sync del catálogo contra Postgres real (base de pruebas),
// con el API del ERP y el bucket simulados.

const PUBLISHABLE = Array.from({ length: 11 }, (_, i) => 101 + i); // 101..111

function baseData(): FakeApiData {
  const products: RawProduct[] = [
    ...PUBLISHABLE.map((id) => rawProduct({ id, sourceCode: `S${id}`, name: `Olla de aluminio no. ${id}` })),
    rawProductFullCategory(201),
    rawProduct({ id: 301, sourceCode: "S301", name: "Comal sin precio", publicPrice: 0 }),
    rawProduct({ id: 302, sourceCode: "S302", name: "Paila unidad invalida", salesUnit: { code: "0", name: null } }),
    rawProduct({ id: 303, sourceCode: "S303", name: "Sarten sin foto" }),
    rawProduct({ id: 304, sourceCode: "S304", name: "Inactivo que nunca tuvimos", status: "inactive" }),
    rawProduct({ id: 305, sourceCode: "3", name: "Vaso repetido A" }),
    rawProduct({ id: 306, sourceCode: "3", name: "Vaso repetido B" }),
    rawProduct({ id: 401, sourceCode: "S401", name: "Molino barista", id_linea: 25, nlinea: "BARISTA", category: { code: "25", name: "BARISTA" } }),
    rawProduct({ id: 501, sourceCode: "S501", name: "Taza formato viejo" }),
  ];
  const withNewImages = [...PUBLISHABLE, 201, 301, 302, 304, 305, 306, 401];
  return {
    products,
    images: { ...newFormatImages(withNewImages), 501: [{ url: imageUrl(501, 1) }, { url: imageUrl(501, 2) }] },
    stock: Object.fromEntries(products.map((p) => [p.id, 10])),
  };
}

const PUBLISHED_AFTER_FIRST_RUN = PUBLISHABLE.length + 5; // + 201, 305, 306, 401, 501

async function sync(data: FakeApiData, opts: { forzar?: boolean; dryRun?: boolean; pageSize?: number; store?: ReturnType<typeof fakeImageStore> } = {}) {
  const { client, fetch } = fakeClient(data, { pageSize: opts.pageSize ?? 4 });
  const store = opts.store ?? fakeImageStore();
  const run = await runCatalogSync({ origen: "cli", client, imageStore: store, forzar: opts.forzar, dryRun: opts.dryRun });
  return { run, store, fetch };
}

const byExt = (id: number) =>
  prisma.product.findUniqueOrThrow({
    where: { externalSource_externalId: { externalSource: "aet", externalId: String(id) } },
    include: { variants: { include: { inventory: true } }, images: { orderBy: { orden: "asc" } }, categoria: { include: { parent: { include: { parent: true } } } } },
  });

beforeEach(async () => {
  await resetDb();
  // Categoría del seed con el mismo nombre que la línea 15 del ERP: debe
  // adoptarse (conserva slug), no duplicarse.
  await prisma.category.create({ data: { slug: "aluminio", nombre: "Aluminio" } });
});

afterAll(async () => {
  await disconnectDb();
});

describe("Sync del catálogo AET — primera carga", () => {
  it("crea productos, categorías, variantes, inventario y fotos según la regla de publicación", async () => {
    const { run, store, fetch } = await sync(baseData());

    expect(run.estado).toBe("completada");
    expect(run.descargaCompleta).toBe(true);
    expect(run.creados).toBe(19); // todos menos el inactivo 304
    expect(run.resumen.inactivosErpIgnorados).toBe(1);
    // Paginación con varias páginas (4 por página, 20 productos).
    expect(fetch.calls.filter((c) => c.includes("/products")).length).toBe(5);

    expect(await prisma.product.count({ where: { externalId: "304" } })).toBe(0);
    expect(await prisma.product.count({ where: { externalSource: "aet", estado: "activo" } })).toBe(PUBLISHED_AFTER_FIRST_RUN);

    const olla = await byExt(101);
    expect(olla).toMatchObject({ estado: "activo", codigoInterno: "S101", marca: "MAYA", motivosPendientes: ["sin_categoria_detallada"] });
    expect(olla.variants).toHaveLength(1);
    expect(olla.variants[0]).toMatchObject({ sku: "AET-101", externalId: "101", activo: true });
    expect(olla.variants[0].precio.toFixed(2)).toBe("84.75");
    expect(olla.variants[0].inventory?.cantidadDisponible).toBe(10);
    expect(olla.variants[0].inventory?.cantidadReservada).toBe(0);
    expect(olla.categoria.slug).toBe("aluminio"); // línea adoptada
    expect(olla.images).toHaveLength(1);
    expect(olla.images[0]).toMatchObject({ urlOrigen: imageUrl(101), orden: 0 });
    expect(olla.variants[0].imagenPrincipalId).toBe(olla.images[0].id);
    expect((olla.especificaciones as Record<string, unknown>)["Presentación"]).toBe("Caja de 16 unidades");
    expect(olla.rawPayload).toMatchObject({ id: 101, id_grupo: 0, ngrupo: "" }); // respuesta original
    expect(olla.hashOrigen).toMatch(/^[a-f0-9]{64}$/);

    // Categoría completa: HIELERAS > TELA > CHILLER; la subcategoría va a especificaciones.
    const hielera = await byExt(201);
    expect(hielera.categoria.nombre).toBe("Chiller");
    expect(hielera.categoria.parent?.nombre).toBe("Tela");
    expect(hielera.categoria.parent?.parent?.nombre).toBe("Hieleras");
    expect(hielera.motivosPendientes).toEqual([]);
    expect((hielera.especificaciones as Record<string, unknown>)["Subcategoría"]).toBe("Chiller");
    expect((hielera.especificaciones as { _origen: { atributosTecnicos: { texto: string } } })._origen.atributosTecnicos.texto).toContain("CAPACIDAD:16 latas");

    // Línea que no viene en /catalogs → creada en la raíz con alerta.
    const barista = await byExt(401);
    expect(barista.categoria).toMatchObject({ nombre: "Barista", parentId: null, externalKey: "L25" });
    expect(run.alertas.some((a) => a.includes('"Barista"'))).toBe(true);

    // Precio 0: borrador, variante inactiva, nunca vendible.
    const comal = await byExt(301);
    expect(comal.estado).toBe("borrador");
    expect(comal.motivosPendientes).toContain("sin_precio");
    expect(comal.variants[0].activo).toBe(false);

    expect((await byExt(302)).motivosPendientes).toContain("unidad_venta_invalida");
    expect((await byExt(303))).toMatchObject({ estado: "borrador" });
    expect((await byExt(303)).motivosPendientes).toContain("sin_foto");

    // sourceCode repetido: dos productos distintos, mismo código interno.
    const [a, b] = await Promise.all([byExt(305), byExt(306)]);
    expect(a.codigoInterno).toBe("3");
    expect(b.codigoInterno).toBe("3");
    expect(a.variants[0].sku).not.toBe(b.variants[0].sku);

    // Imágenes formato viejo: la primera es la principal, en orden.
    const taza = await byExt(501);
    expect(taza.images.map((i) => i.urlOrigen)).toEqual([imageUrl(501, 1), imageUrl(501, 2)]);
    expect(store.uploads.find((u) => u.sourceUrl === imageUrl(501, 1))?.destPath).toMatch(/^productos\/aet\/501\//);

    expect(run.pendientesPorMotivo).toMatchObject({ sin_precio: 1, sin_foto: 1, unidad_venta_invalida: 1 });
  });

  it("la API pública no expone `_origen` en especificaciones", async () => {
    await sync(baseData());
    const olla = await byExt(201);
    const res = await supertest(createTestApp()).get(`/api/products/${olla.slug}`);
    expect(res.status).toBe(200);
    expect(res.body.data.especificaciones).not.toHaveProperty("_origen");
    expect(res.body.data.especificaciones["Medida"]).toBe("20.07x31.75c30.48 cm");
    expect(res.body.data.cantidadMinimaVenta).toBe(1);
  });

  it("vista previa (dry run) calcula el reporte sin escribir nada", async () => {
    const { run } = await sync(baseData(), { dryRun: true });
    expect(run).toMatchObject({ estado: "completada", dryRun: true, creados: 19 });
    expect(await prisma.product.count()).toBe(0);
  });
});

describe("Sync del catálogo AET — corridas siguientes", () => {
  it("si el hash no cambió no reescribe nada ni vuelve a subir fotos", async () => {
    await sync(baseData());
    const before = await byExt(101);
    const { run, store } = await sync(baseData());
    expect(run).toMatchObject({ creados: 0, actualizados: 0, sinCambios: 19 });
    expect(store.uploads).toHaveLength(0);
    expect((await byExt(101)).updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it("respeta el nombre editado a mano en el panel aunque el ERP lo cambie", async () => {
    await sync(baseData());
    const olla = await byExt(101);
    await prisma.product.update({ where: { id: olla.id }, data: { nombre: "Olla mediana de aluminio (editado)" } });

    const data = baseData();
    data.products = data.products.map((p) => (p.id === 101 ? { ...p, name: "OLLA NUEVO NOMBRE ERP", brand: { code: "9", name: "IMUSA" } } : p));
    const { run } = await sync(data);

    expect(run.actualizados).toBe(1);
    const after = await byExt(101);
    expect(after.nombre).toBe("Olla mediana de aluminio (editado)");
    expect(after.marca).toBe("IMUSA");
  });

  it("si el precio pasa a 0: borrador, variante inactiva y se conserva el último precio real", async () => {
    await sync(baseData());
    const data = baseData();
    data.products = data.products.map((p) => (p.id === 101 ? { ...p, publicPrice: 0 } : p));
    const { run } = await sync(data);

    expect(run).toMatchObject({ estado: "completada", despublicados: 1 });
    const olla = await byExt(101);
    expect(olla.estado).toBe("borrador");
    expect(olla.variants[0].activo).toBe(false);
    expect(olla.variants[0].precio.toFixed(2)).toBe("84.75");
  });

  it("cambia una foto: sube solo la nueva y quita la vieja", async () => {
    await sync(baseData());
    const data = baseData();
    data.images[101] = [{ url: imageUrl(101, 9), primary: true, order: 1 }];
    const { store } = await sync(data);
    expect(store.uploads.map((u) => u.sourceUrl)).toEqual([imageUrl(101, 9)]);
    expect((await byExt(101)).images.map((i) => i.urlOrigen)).toEqual([imageUrl(101, 9)]);
  });

  it("una corrida --sin-imagenes no guarda el hash: la siguiente corrida con fotos sí las sube", async () => {
    const { client } = fakeClient(baseData(), { pageSize: 4 });
    await runCatalogSync({ origen: "cli", client, sinImagenes: true });
    expect((await byExt(101)).hashOrigen).toBeNull();
    expect((await byExt(101)).images).toHaveLength(0);

    const { run, store } = await sync(baseData());
    expect(run.actualizados).toBe(19);
    expect(store.uploads.some((u) => u.sourceUrl === imageUrl(101))).toBe(true);
    expect((await byExt(101)).images).toHaveLength(1);
  });

  it("si una foto no se pudo copiar, no guarda el hash para reintentar la próxima vez", async () => {
    const { run } = await sync(baseData(), { store: fakeImageStore((url) => url === imageUrl(101)) });
    expect(run.errores.some((e) => e.ref === "producto 101")).toBe(true);
    const olla = await byExt(101);
    expect(olla.hashOrigen).toBeNull();
    expect(olla.estado).toBe("borrador");
    expect(olla.motivosPendientes).toContain("sin_foto");

    const retry = await sync(baseData());
    expect(retry.run.actualizados).toBe(1);
    expect((await byExt(101)).estado).toBe("activo");
  });
});

describe("Sync del catálogo AET — desactivaciones y freno del 10%", () => {
  it("un producto que ya no viene pasa a descontinuado (nunca se borra)", async () => {
    await sync(baseData());
    const data = baseData();
    data.products = data.products.filter((p) => p.id !== 102);
    const { run } = await sync(data);

    expect(run).toMatchObject({ estado: "completada", desactivados: 1 });
    const prod = await byExt(102);
    expect(prod.estado).toBe("descontinuado");
    expect(prod.motivosPendientes).toContain("inactivo_en_erp");
  });

  it("un producto que viene inactivo pasa a descontinuado", async () => {
    await sync(baseData());
    const data = baseData();
    data.products = data.products.map((p) => (p.id === 103 ? { ...p, status: "inactive" as const } : p));
    const { run } = await sync(data);
    expect(run.desactivados).toBe(1);
    expect((await byExt(103)).estado).toBe("descontinuado");
  });

  it("si se fuera a despublicar más del 10%, no aplica NADA y deja la alerta; forzada sí aplica", async () => {
    await sync(baseData());
    const data = baseData();
    data.products = data.products
      .filter((p) => ![102, 103, 104].includes(p.id)) // 3 de 16 publicados = 19%
      .map((p) => (p.id === 101 ? { ...p, name: "Cambio que tampoco debe aplicarse" } : p));
    const frenada = await sync(data);

    expect(frenada.run.estado).toBe("abortada");
    expect(frenada.run.descargaCompleta).toBe(true);
    expect(frenada.run.alertas.join(" ")).toMatch(/Freno de seguridad: esta corrida despublicaría 3 de 16/);
    expect((await byExt(102)).estado).toBe("activo");
    expect((await byExt(101)).nombre).toBe("Olla de aluminio no. 101");

    const forzada = await sync(data, { forzar: true });
    expect(forzada.run).toMatchObject({ estado: "completada", forzada: true, desactivados: 3 });
    expect((await byExt(102)).estado).toBe("descontinuado");
  });

  it("descarga incompleta (un recurso falla tras los reintentos): no aplica nada", async () => {
    const { client } = fakeClient(baseData(), {
      pageSize: 4,
      intercept: (url) => (url.pathname.endsWith("/images") && url.searchParams.get("after") ? new Response("Error", { status: 503 }) : null),
    });
    const run = await runCatalogSync({ origen: "cli", client, imageStore: fakeImageStore() });

    expect(run).toMatchObject({ estado: "abortada", descargaCompleta: false, creados: 0 });
    expect(run.alertas[0]).toMatch(/Descarga incompleta/);
    expect(await prisma.product.count()).toBe(0);
  });

  it("no permite dos corridas reales a la vez", async () => {
    await prisma.syncRun.create({ data: { tipo: "existencias", origen: "programada" } });
    const { client } = fakeClient(baseData());
    await expect(runCatalogSync({ origen: "cli", client, imageStore: fakeImageStore() })).rejects.toMatchObject({ code: "SYNC_IN_PROGRESS" });
  });
});

describe("Sync del catálogo AET — precio temporal", () => {
  it("publica a Q150 los productos con precio 0 mientras está activo y los regresa a borrador al apagarlo", async () => {
    await setPrecioTemporal(150);
    const { run } = await sync(baseData());
    expect(run.resumen.precioTemporal).toBe("150.00");
    expect(run.alertas.some((a) => a.includes("Precio temporal ACTIVO"))).toBe(true);
    const comal = await byExt(301);
    expect(comal.estado).toBe("activo");
    expect(comal.motivosPendientes).toContain("precio_temporal");
    expect(comal.motivosPendientes).not.toContain("sin_precio");
    expect(comal.variants[0]).toMatchObject({ activo: true });
    expect(comal.variants[0].precio.toFixed(2)).toBe("150.00");
    // Un producto con precio real no se toca.
    expect((await byExt(101)).variants[0].precio.toFixed(2)).toBe("84.75");

    await setPrecioTemporal(null);
    const off = await sync(baseData());
    expect(off.run.actualizados).toBe(1); // solo el comal
    const despues = await byExt(301);
    expect(despues.estado).toBe("borrador");
    expect(despues.motivosPendientes).toContain("sin_precio");
    expect(despues.variants[0].activo).toBe(false);
  });
});

describe("Sync del catálogo AET — adopción de productos del Excel", () => {
  it("re-identifica el producto del Excel conservando id y slug en vez de duplicarlo", async () => {
    const categoria = await prisma.category.findUniqueOrThrow({ where: { slug: "aluminio" } });
    const excel = await prisma.product.create({
      data: {
        slug: "olla-de-aluminio-s101",
        nombre: "Olla de aluminio no. 101",
        estado: "activo",
        categoriaId: categoria.id,
        externalSource: "excel_almacen_2026",
        externalId: "7",
        rawPayload: { Código: "S101", Descripción: "Olla de aluminio no. 101" },
        variants: { create: { sku: "IMP-S101-7", precio: "80.00", inventory: { create: { cantidadDisponible: 3 } } } },
      },
    });

    const { run } = await sync(baseData());

    expect(run.resumen.excelAdoptados).toBe(1);
    expect(run.creados).toBe(18);
    const adopted = await byExt(101);
    expect(adopted.id).toBe(excel.id);
    expect(adopted.slug).toBe("olla-de-aluminio-s101");
    expect(adopted.variants).toHaveLength(1);
    expect(adopted.variants[0]).toMatchObject({ sku: "AET-101", externalId: "101" });
    expect(adopted.variants[0].precio.toFixed(2)).toBe("84.75");
    expect(await prisma.product.count({ where: { externalSource: "excel_almacen_2026" } })).toBe(0);
  });

  it("al adoptar, deja solo la foto del ERP; sin foto del ERP, deja solo la primera foto vieja", async () => {
    const categoria = await prisma.category.findUniqueOrThrow({ where: { slug: "aluminio" } });
    const bucket = "https://storage.googleapis.com/diginet-eltesoro-stg-media/productos-aet";
    await prisma.product.create({
      data: {
        slug: "olla-s102",
        nombre: "Olla de aluminio no. 102",
        estado: "activo",
        categoriaId: categoria.id,
        externalSource: "excel_almacen_2026",
        externalId: "8",
        rawPayload: { Código: "S102" },
        variants: { create: { sku: "IMP-S102-8", precio: "100.00", inventory: { create: { cantidadDisponible: 1 } } } },
        images: {
          create: [
            { url: `${bucket}/102_1.jpg`, orden: 0 },
            { url: `${bucket}/102_2.png`, orden: 1 },
          ],
        },
      },
    });

    // 303 viene del ERP sin foto: conserva solo su primera foto vieja.
    await prisma.product.create({
      data: {
        slug: "sarten-s303",
        nombre: "Sarten sin foto",
        estado: "activo",
        categoriaId: categoria.id,
        externalSource: "excel_almacen_2026",
        externalId: "9",
        rawPayload: { Código: "S303" },
        variants: { create: { sku: "IMP-S303-9", precio: "100.00", inventory: { create: { cantidadDisponible: 1 } } } },
        images: {
          create: [
            { url: `${bucket}/303_1.jpg`, orden: 0 },
            { url: `${bucket}/303_2.png`, orden: 1 },
          ],
        },
      },
    });

    await sync(baseData());

    const olla = await byExt(102);
    expect(olla.images.map((i) => i.urlOrigen ?? i.url)).toEqual([imageUrl(102)]);
    expect(olla.variants[0].imagenPrincipalId).toBe(olla.images[0].id);

    const sarten = await byExt(303);
    expect(sarten.images.map((i) => i.url)).toEqual([`${bucket}/303_1.jpg`]);
    expect(sarten.estado).toBe("activo"); // tiene foto (la vieja), así que se publica
  });

  it("el importador de Excel queda deshabilitado una vez que hay productos del ERP", async () => {
    await sync(baseData());
    const { importCatalogFromWorkbook } = await import("../src/services/catalogImport.service");
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ Código: "1", Descripción: "x", "Precio (Q)": 1 }]), "Hoja1");
    await expect(importCatalogFromWorkbook(wb, { bucket: "b", skipImages: true, externalSource: "excel_almacen_2026" })).rejects.toMatchObject({
      code: "EXCEL_IMPORT_DISABLED",
    });
  });
});

describe("Sync de existencias AET", () => {
  it("solo actualiza cantidadDisponible de productos existentes; nunca toca cantidadReservada", async () => {
    await sync(baseData());
    const olla = await byExt(101);
    await prisma.inventory.update({ where: { variantId: olla.variants[0].id }, data: { cantidadReservada: 2 } });

    const data = baseData();
    data.stock = { ...data.stock, 101: 40, 999: 5 };
    data.products.push(rawProduct({ id: 999, sourceCode: "S999" })); // en el ERP pero no en la tienda
    const { client } = fakeClient(data, { pageSize: 4 });
    const run = await runStockSync({ origen: "cli", client });

    expect(run.estado).toBe("completada");
    expect(run.actualizados).toBe(1);
    expect(run.resumen.sinProductoEnTienda).toBe(2); // 999 y el inactivo 304 (nunca creado)
    const inv = (await byExt(101)).variants[0].inventory!;
    expect(inv.cantidadDisponible).toBe(40);
    expect(inv.cantidadReservada).toBe(2);
    expect(await prisma.product.count({ where: { externalId: "999" } })).toBe(0);
    expect((await byExt(101)).disponible).toBe(true); // trigger de Postgres
  });

  it("resta las unidades de pedidos web pagados recientemente (el ERP aún no las registra)", async () => {
    await sync(baseData());
    const olla = await byExt(101);
    await createPaidOrder({ variantId: olla.variants[0].id, cantidad: 3, pagadoEn: new Date() });
    await createPaidOrder({ variantId: olla.variants[0].id, cantidad: 5, pagadoEn: new Date(Date.now() - 48 * 3600 * 1000) });

    const data = baseData();
    data.stock[101] = 20;
    const { client } = fakeClient(data);
    await runStockSync({ origen: "cli", client });

    expect((await byExt(101)).variants[0].inventory!.cantidadDisponible).toBe(17);
  });

  it("si la descarga de existencias falla, no cambia nada", async () => {
    await sync(baseData());
    const { client } = fakeClient(baseData(), { intercept: () => new Response("x", { status: 500 }) });
    const run = await runStockSync({ origen: "cli", client });
    expect(run).toMatchObject({ estado: "abortada", descargaCompleta: false, actualizados: 0 });
  });
});

describe("Filtros dinámicos por características", () => {
  it("las facetas salen de especificaciones y el filtro f.<clave> funciona", async () => {
    const data = baseData();
    data.products = data.products.map((p) => (p.id === 105 || p.id === 106 ? { ...p, unitsPerBox: 6 } : p));
    await sync(data);
    const app = createTestApp();

    const facets = await supertest(app).get("/api/categories/aluminio/facets");
    expect(facets.status).toBe(200);
    const presentacion = facets.body.data.especificaciones.find((f: { clave: string }) => f.clave === "Presentación");
    expect(presentacion.valores).toEqual(
      expect.arrayContaining([
        { valor: "Caja de 6 unidades", cantidad: 2 },
        expect.objectContaining({ valor: "Caja de 16 unidades" }),
      ]),
    );
    // "Código" identifica un solo producto: nunca es filtro.
    expect(facets.body.data.especificaciones.some((f: { clave: string }) => f.clave === "Código")).toBe(false);

    const filtrado = await supertest(app).get("/api/categories/aluminio/products").query({ "f.Presentación": "Caja de 6 unidades" });
    expect(filtrado.status).toBe(200);
    expect(filtrado.body.data.total).toBe(2);
    expect(filtrado.body.data.items.map((i: { nombre: string }) => i.nombre).sort()).toEqual(["Olla de aluminio no. 105", "Olla de aluminio no. 106"]);
  });
});

describe("Venta mínima", () => {
  it("el carrito rechaza menos de la venta mínima del producto", async () => {
    await sync(baseData());
    const olla = await byExt(101);
    await prisma.product.update({ where: { id: olla.id }, data: { cantidadMinimaVenta: 3 } });
    const app = createTestApp();

    const below = await supertest(app).post("/api/cart/items").send({ variantId: olla.variants[0].id, cantidad: 2 });
    expect(below.status).toBe(400);
    expect(below.body.error.code).toBe("BELOW_SALE_MINIMUM");

    const ok = await supertest(app).post("/api/cart/items").send({ variantId: olla.variants[0].id, cantidad: 3 });
    expect(ok.status).toBeLessThan(300);
  });
});
