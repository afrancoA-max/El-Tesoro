import { describe, it, expect, beforeEach, afterAll } from "vitest";
import supertest from "supertest";
import { createTestApp } from "./helpers/app";
import { resetDb, disconnectDb } from "./helpers/db";
import { createInternalUser, createSellableVariant } from "./helpers/factories";
import { signAccessToken } from "../src/utils/tokens";
import { getOcultarSinExistencia, setOcultarSinExistencia } from "../src/services/storefrontVisibility.service";

let app: ReturnType<typeof createTestApp>;

beforeEach(async () => {
  await resetDb();
  app = createTestApp();
});

afterAll(async () => {
  await disconnectDb();
});

async function adminCookie() {
  const user = await createInternalUser("admin");
  return `eltesoro_at=${signAccessToken({ sub: user.id, role: "admin" })}`;
}

describe("Ocultar productos sin existencia en la tienda", () => {
  it("apagado (por defecto): los productos sin existencia se muestran como agotados", async () => {
    const agotado = await createSellableVariant({ stock: 0 });

    expect(await getOcultarSinExistencia()).toBe(false);
    const listado = await supertest(app).get(`/api/categories/${agotado.categorySlug}/products`);
    expect(listado.body.data.items).toHaveLength(1);
    expect(listado.body.data.items[0].disponible).toBe(false);
    expect((await supertest(app).get(`/api/products/${agotado.productSlug}`)).status).toBe(200);
  });

  it("encendido: no salen en listado, búsqueda, ficha ni conteo de categorías; los que tienen existencia sí", async () => {
    const conStock = await createSellableVariant({ stock: 5 });
    const agotado = await createSellableVariant({ stock: 0 });
    const reservado = await createSellableVariant({ stock: 3, cantidadReservada: 3 });
    await setOcultarSinExistencia(true);

    expect((await supertest(app).get(`/api/categories/${conStock.categorySlug}/products`)).body.data.items).toHaveLength(1);
    expect((await supertest(app).get(`/api/categories/${agotado.categorySlug}/products`)).body.data.items).toHaveLength(0);
    expect((await supertest(app).get(`/api/categories/${reservado.categorySlug}/products`)).body.data.items).toHaveLength(0);
    // El filtro "agotados" del cliente no puede volver a mostrarlos.
    const filtrado = await supertest(app).get(`/api/categories/${agotado.categorySlug}/products`).query({ disponible: "false" });
    expect(filtrado.body.data?.items ?? []).toHaveLength(0);

    expect((await supertest(app).get(`/api/products/${conStock.productSlug}`)).status).toBe(200);
    expect((await supertest(app).get(`/api/products/${agotado.productSlug}`)).status).toBe(404);

    const busqueda = await supertest(app).get("/api/search").query({ q: "Producto de prueba" });
    expect(busqueda.body.data.total).toBe(1);
    expect(busqueda.body.data.items.map((i: { slug: string }) => i.slug)).toEqual([conStock.productSlug]);
  });

  it("el producto vuelve a aparecer solo cuando recibe existencia", async () => {
    const agotado = await createSellableVariant({ stock: 0 });
    await setOcultarSinExistencia(true);
    expect((await supertest(app).get(`/api/products/${agotado.productSlug}`)).status).toBe(404);

    const { prisma } = await import("../src/config/prisma");
    await prisma.inventory.update({ where: { variantId: agotado.id }, data: { cantidadDisponible: 4 } });

    expect((await supertest(app).get(`/api/products/${agotado.productSlug}`)).status).toBe(200);
  });

  it("el panel lo prende y apaga, y el estado de la sincronización lo reporta", async () => {
    const cookie = await adminCookie();

    const on = await supertest(app).put("/api/admin/sync/ocultar-sin-existencia").set("Cookie", cookie).send({ valor: true });
    expect(on.status).toBe(200);
    expect(on.body.data.valor).toBe(true);
    expect((await supertest(app).get("/api/admin/sync/status").set("Cookie", cookie)).body.data.ocultarSinExistencia).toBe(true);

    const off = await supertest(app).put("/api/admin/sync/ocultar-sin-existencia").set("Cookie", cookie).send({ valor: false });
    expect(off.body.data.valor).toBe(false);
    expect(await getOcultarSinExistencia()).toBe(false);
  });
});
