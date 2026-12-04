import { describe, it, expect, beforeEach, afterAll } from "vitest";
import express from "express";
import supertest from "supertest";
import { createTestApp } from "./helpers/app";
import { resetDb, disconnectDb } from "./helpers/db";
import { createInternalUser, createSellableVariant } from "./helpers/factories";
import { prisma } from "../src/config/prisma";
import { signAccessToken } from "../src/utils/tokens";
import { expireDueQuotes } from "../src/services/quote.service";
import { createQuoteRequestRateLimiter } from "../src/middlewares/rateLimit.middleware";
import type { Role } from "@el-tesoro/shared";

// Módulo 10 — Cotizaciones: un test por criterio del "Listo cuando…" de
// docs/plan/10-cotizaciones.md que se puede comprobar sin servicios externos.

let app: ReturnType<typeof createTestApp>;

beforeEach(async () => {
  await resetDb();
  app = createTestApp();
});

afterAll(async () => {
  await disconnectDb();
});

async function authCookie(role: Role, nombre = "Personal de prueba") {
  const user = await createInternalUser(role, nombre);
  return { user, cookie: `eltesoro_at=${signAccessToken({ sub: user.id, role })}` };
}

const solicitud = {
  contacto: { nombre: "Ana López", empresa: "Restaurante La Fonda", nit: "1234567-8", telefono: "5512-3456", email: "ana@example.com" },
  recogerEnTienda: false,
  entrega: { departamento: "Guatemala", municipio: "Mixco", direccion: "6a avenida 10-20 zona 1", referencia: "Portón negro" },
  comentarios: "Necesito factura a nombre de la empresa.",
};

async function requestQuote(opts: { stock?: number; precio?: string; cantidad?: number } = {}) {
  const variant = await createSellableVariant({ stock: opts.stock ?? 10, precio: opts.precio ?? "100.00" });
  const agent = supertest.agent(app);
  await agent.post("/api/cart/items").send({ variantId: variant.id, cantidad: opts.cantidad ?? 2 });
  const res = await agent.post("/api/quotes").send(solicitud);
  expect(res.status).toBe(201);
  const quote = await prisma.quote.findUniqueOrThrow({ where: { numero: res.body.data.quote.numero }, include: { items: true } });
  return { variant, agent, res, quote, token: res.body.data.quote.accessToken as string };
}

async function sendQuote(quoteId: string, cookie: string, opts: { costoEnvio?: string; precio?: string } = {}) {
  const detail = await supertest(app).get(`/api/admin/quotes/${quoteId}`).set("Cookie", [cookie]);
  const items = detail.body.data.items.map((i: { id: string; cantidad: number; precioUnitario: string }) => ({
    id: i.id,
    cantidad: i.cantidad,
    precioUnitario: opts.precio ?? i.precioUnitario,
  }));
  const updated = await supertest(app)
    .put(`/api/admin/quotes/${quoteId}`)
    .set("Cookie", [cookie])
    .send({ items, costoEnvio: opts.costoEnvio ?? "35.00", vigenciaDias: 8 });
  expect(updated.status).toBe(200);
  const sent = await supertest(app).post(`/api/admin/quotes/${quoteId}/send`).set("Cookie", [cookie]).send({});
  expect(sent.status).toBe(200);
  return sent.body.data;
}

function payment(total: string, extra: Record<string, string> = {}) {
  return { metodo: "transferencia", referencia: "TRF-998877", monto: total, fechaPago: "2026-12-03", confirmacion: "true", totalConfirmado: total, ...extra };
}

describe("Módulo 10 — solicitud de cotización", () => {
  it("un invitado solicita cotización: queda `recibida`, con snapshot, bitácora y carrito vacío", async () => {
    const { res, quote, agent, token } = await requestQuote({ precio: "100.00", cantidad: 2 });

    expect(res.body.data.quote.numero).toMatch(/^COT-\d{4}-\d{5}$/);
    expect(token).toBeTruthy();
    expect(quote.estado).toBe("recibida");
    expect(quote.subtotal.toFixed(2)).toBe("200.00");
    expect(quote.costoEnvio).toBeNull();
    expect(quote.vigenciaDias).toBe(8);
    expect(quote.contactoNit).toBe("1234567-8");

    const cart = await agent.get("/api/cart");
    expect(cart.body.data.items).toHaveLength(0);

    const logs = await prisma.quoteAuditLog.findMany({ where: { quoteId: quote.id } });
    expect(logs).toHaveLength(1);
    expect(logs[0].actor).toBe("cliente");
  });

  it("cotizar NO reserva stock: la disponibilidad no cambia", async () => {
    const { variant } = await requestQuote({ stock: 5, cantidad: 3 });
    const inv = await prisma.inventory.findUniqueOrThrow({ where: { variantId: variant.id } });
    expect(inv.cantidadDisponible).toBe(5);
    expect(inv.cantidadReservada).toBe(0);
  });

  it("con el pago en línea apagado, POST /orders se rechaza (el canal es la cotización)", async () => {
    const variant = await createSellableVariant({ stock: 5 });
    const agent = supertest.agent(app);
    await agent.post("/api/cart/items").send({ variantId: variant.id, cantidad: 1 });
    const res = await agent.post("/api/orders").send({
      contacto: { email: "x@example.com", telefono: "5512-3456" },
      facturacion: { nit: "CF", nombre: "Consumidor Final" },
      metodoEnvioCodigo: "recoger_tienda",
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ONLINE_PAYMENTS_DISABLED");
  });

  it("con el pago en línea encendido conviven ambos caminos", async () => {
    await prisma.setting.create({ data: { clave: "pagos_en_linea_habilitado", valor: "true" } });
    const { quote } = await requestQuote();
    expect(quote.estado).toBe("recibida");

    const variant = await createSellableVariant({ stock: 5 });
    const agent = supertest.agent(app);
    await agent.post("/api/cart/items").send({ variantId: variant.id, cantidad: 1 });
    const order = await agent.post("/api/orders").send({
      contacto: { email: "x@example.com", telefono: "5512-3456" },
      facturacion: { nit: "CF", nombre: "Consumidor Final" },
      metodoEnvioCodigo: "recoger_tienda",
    });
    expect(order.status).toBe(201);
  });

  it("exige dirección o recoger en tienda", async () => {
    const variant = await createSellableVariant({ stock: 5 });
    const agent = supertest.agent(app);
    await agent.post("/api/cart/items").send({ variantId: variant.id, cantidad: 1 });
    const res = await agent.post("/api/quotes").send({ ...solicitud, entrega: undefined });
    expect(res.status).toBe(400);
  });

  it("el rate limit por IP bloquea el exceso de solicitudes", async () => {
    const mini = express();
    mini.use(createQuoteRequestRateLimiter({ limit: 2, skipInTests: false }));
    mini.post("/", (_req, res) => res.json({ ok: true }));
    expect((await supertest(mini).post("/")).status).toBe(200);
    expect((await supertest(mini).post("/")).status).toBe(200);
    const blocked = await supertest(mini).post("/");
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("TOO_MANY_ATTEMPTS");
  });
});

describe("Módulo 10 — página pública por token", () => {
  it("muestra el detalle solo con el token correcto", async () => {
    const { quote, token } = await requestQuote();
    const ok = await supertest(app).get(`/api/quotes/${quote.numero}?token=${token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.quote.estado).toBe("recibida");
    expect(ok.body.data.quote.costoEnvio).toBeNull();

    const bad = await supertest(app).get(`/api/quotes/${quote.numero}?token=otro`);
    expect(bad.status).toBe(404);
  });
});

describe("Módulo 10 — ciclo completo hasta pedido", () => {
  it("revisión → envío con PDF → aceptación → pago → pedido con stock descontado, todo auditado", async () => {
    const { cookie } = await authCookie("servicio_cliente", "Sofía Servicio");
    const { quote, token, variant } = await requestQuote({ stock: 10, precio: "100.00", cantidad: 2 });

    // Edita precio (descuento negociado) y agrega envío.
    const sent = await sendQuote(quote.id, cookie, { costoEnvio: "35.00", precio: "90.00" });
    expect(sent.estado).toBe("cotizada");
    expect(sent.subtotal).toBe("180.00");
    expect(sent.total).toBe("215.00");
    expect(sent.vigenteHasta).toBeTruthy();

    // El cliente ve la cotización enviada, descarga el PDF y la acepta.
    const pub = await supertest(app).get(`/api/quotes/${quote.numero}?token=${token}`);
    expect(pub.body.data.quote.puedeAceptar).toBe(true);
    const pdf = await supertest(app).get(`/api/quotes/${quote.numero}/pdf?token=${token}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    const accepted = await supertest(app).post(`/api/quotes/${quote.numero}/accept?token=${token}`);
    expect(accepted.body.data.quote.estado).toBe("aceptada");

    // Antes del pago el stock sigue intacto.
    let inv = await prisma.inventory.findUniqueOrThrow({ where: { variantId: variant.id } });
    expect(inv.cantidadDisponible).toBe(10);

    // Registro manual del pago.
    const paid = await supertest(app)
      .post(`/api/admin/quotes/${quote.id}/payment`)
      .set("Cookie", [cookie])
      .field(payment("215.00"))
      .attach("boleta", Buffer.from("%PDF-1.4 boleta"), { filename: "boleta.pdf", contentType: "application/pdf" });
    expect(paid.status).toBe(200);
    expect(paid.body.data.estado).toBe("pagada");
    expect(paid.body.data.pedido.numero).toMatch(/^AET-\d{4}-\d{5}$/);
    expect(paid.body.data.pago.boletas).toHaveLength(1);

    inv = await prisma.inventory.findUniqueOrThrow({ where: { variantId: variant.id } });
    expect(inv.cantidadDisponible).toBe(8);
    expect(inv.cantidadReservada).toBe(0);

    const order = await prisma.order.findUniqueOrThrow({ where: { numero: paid.body.data.pedido.numero }, include: { items: true } });
    expect(order.estado).toBe("pagado");
    expect(order.total.toFixed(2)).toBe("215.00");
    expect(order.costoEnvio.toFixed(2)).toBe("35.00");
    expect(order.items[0].precioUnitario.toFixed(2)).toBe("90.00");
    expect(order.felEstado).toBe("pendiente");
    expect(order.facturacionNombre).toBe("Restaurante La Fonda");

    // Entra al flujo de despacho del 08 y la cotización lo sigue.
    for (const guia of [undefined, "CAEX-123", undefined]) {
      const adv = await supertest(app).post(`/api/admin/orders/${order.id}/advance`).set("Cookie", [cookie]).send({ guiaEnvio: guia });
      expect(adv.status).toBe(200);
    }
    const final = await supertest(app).get(`/api/admin/quotes/${quote.id}`).set("Cookie", [cookie]);
    expect(final.body.data.estado).toBe("cerrada");
    expect(final.body.data.pedido.estado).toBe("entregado");

    // Bitácora: quién, cuándo y nota en cada paso.
    const bitacora = final.body.data.bitacora as { tipo: string; estadoNuevo: string | null; autor: string; nota: string | null }[];
    const estados = bitacora.filter((b) => b.estadoNuevo).map((b) => b.estadoNuevo);
    expect(estados).toEqual(["recibida", "en_revision", "cotizada", "aceptada", "pagada", "despachada", "cerrada"]);
    expect(bitacora.find((b) => b.tipo === "pago")?.autor).toBe("Sofía Servicio");
    expect(bitacora.find((b) => b.tipo === "pago")?.nota).toContain("TRF-998877");
    expect(bitacora.find((b) => b.tipo === "edicion")?.nota).toContain("precio Q100.00 → Q90.00");
    expect(bitacora.find((b) => b.estadoNuevo === "aceptada")?.autor).toBe("Cliente");

    // El enlace público muestra el pedido.
    const pubFinal = await supertest(app).get(`/api/quotes/${quote.numero}?token=${token}`);
    expect(pubFinal.body.data.quote.pedido.guiaEnvio).toBe("CAEX-123");
  });

  it("no se puede enviar sin costo de envío definido", async () => {
    const { cookie } = await authCookie("admin");
    const { quote } = await requestQuote();
    const res = await supertest(app).post(`/api/admin/quotes/${quote.id}/send`).set("Cookie", [cookie]).send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("SHIPPING_COST_REQUIRED");
  });

  it("el pago exige la doble confirmación y que el monto coincida con el total", async () => {
    const { cookie } = await authCookie("admin");
    const { quote } = await requestQuote({ precio: "100.00", cantidad: 1 });
    await sendQuote(quote.id, cookie, { costoEnvio: "0.00" });

    const sinConfirmar = await supertest(app).post(`/api/admin/quotes/${quote.id}/payment`).set("Cookie", [cookie]).field({ ...payment("100.00"), confirmacion: "false" });
    expect(sinConfirmar.status).toBe(400);

    const montoDistinto = await supertest(app).post(`/api/admin/quotes/${quote.id}/payment`).set("Cookie", [cookie]).field(payment("100.00", { monto: "50.00" }));
    expect(montoDistinto.status).toBe(409);
    expect(montoDistinto.body.error.code).toBe("PAYMENT_AMOUNT_MISMATCH");

    const after = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
    expect(after.estado).toBe("cotizada");
    expect(after.orderId).toBeNull();
  });

  it("un depósito exige adjuntar la boleta", async () => {
    const { cookie } = await authCookie("admin");
    const { quote } = await requestQuote({ precio: "100.00", cantidad: 1 });
    await sendQuote(quote.id, cookie, { costoEnvio: "0.00" });
    const res = await supertest(app).post(`/api/admin/quotes/${quote.id}/payment`).set("Cookie", [cookie]).field(payment("100.00", { metodo: "deposito" }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("RECEIPT_REQUIRED");
  });

  it("sin stock al convertir: alerta y no deja nada a medias (ni pago, ni pedido, ni stock)", async () => {
    const { cookie } = await authCookie("admin");
    const { quote, variant } = await requestQuote({ stock: 3, precio: "100.00", cantidad: 3 });
    await sendQuote(quote.id, cookie, { costoEnvio: "0.00" });
    await prisma.inventory.update({ where: { variantId: variant.id }, data: { cantidadDisponible: 1 } });

    const res = await supertest(app).post(`/api/admin/quotes/${quote.id}/payment`).set("Cookie", [cookie]).field(payment("300.00"));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("INSUFFICIENT_STOCK");
    expect(res.body.error.message).toContain("hay 1");

    const after = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
    expect(after.estado).toBe("cotizada");
    expect(after.pagoReferencia).toBeNull();
    expect(after.orderId).toBeNull();
    expect(await prisma.order.count()).toBe(0);
    const inv = await prisma.inventory.findUniqueOrThrow({ where: { variantId: variant.id } });
    expect(inv.cantidadDisponible).toBe(1);
  });

  it("operador (sin permiso de cotizaciones) no puede registrar pagos", async () => {
    const { cookie: admin } = await authCookie("admin");
    const { cookie: operador } = await authCookie("operador");
    const { quote } = await requestQuote({ precio: "100.00", cantidad: 1 });
    await sendQuote(quote.id, admin, { costoEnvio: "0.00" });
    const res = await supertest(app).post(`/api/admin/quotes/${quote.id}/payment`).set("Cookie", [operador]).field(payment("100.00"));
    expect(res.status).toBe(403);
  });
});

describe("Módulo 10 — vencimiento", () => {
  it("una cotización vencida pasa a `vencida`, su enlace lo indica y no se paga sin reactivarla", async () => {
    const { cookie } = await authCookie("admin");
    const { quote, token } = await requestQuote({ precio: "100.00", cantidad: 1 });
    await sendQuote(quote.id, cookie, { costoEnvio: "0.00" });
    await prisma.quote.update({ where: { id: quote.id }, data: { vigenteHasta: new Date(Date.now() - 60_000) } });

    expect(await expireDueQuotes()).toBe(1);

    const pub = await supertest(app).get(`/api/quotes/${quote.numero}?token=${token}`);
    expect(pub.body.data.quote.estado).toBe("vencida");
    expect(pub.body.data.quote.puedeAceptar).toBe(false);
    expect(pub.body.data.quote.cuentasBancarias).toEqual([]);

    const pagar = await supertest(app).post(`/api/admin/quotes/${quote.id}/payment`).set("Cookie", [cookie]).field(payment("100.00"));
    expect(pagar.status).toBe(409);
    expect(pagar.body.error.code).toBe("QUOTE_EXPIRED");

    const reactivada = await supertest(app)
      .post(`/api/admin/quotes/${quote.id}/reactivate`)
      .set("Cookie", [cookie])
      .send({ vigenciaDias: 3, nota: "El cliente confirmó que paga hoy" });
    expect(reactivada.body.data.estado).toBe("cotizada");

    const pagada = await supertest(app).post(`/api/admin/quotes/${quote.id}/payment`).set("Cookie", [cookie]).field(payment("100.00"));
    expect(pagada.status).toBe(200);
    expect(pagada.body.data.estado).toBe("pagada");
  });

  it("vencimiento perezoso: consultar una cotización con vigencia pasada ya la muestra vencida", async () => {
    const { cookie } = await authCookie("admin");
    const { quote, token } = await requestQuote();
    await sendQuote(quote.id, cookie, { costoEnvio: "0.00" });
    await prisma.quote.update({ where: { id: quote.id }, data: { vigenteHasta: new Date(Date.now() - 1000) } });
    const pub = await supertest(app).get(`/api/quotes/${quote.numero}?token=${token}`);
    expect(pub.body.data.quote.estado).toBe("vencida");
  });
});

describe("Módulo 10 — ajustes (datos bancarios y vigencia)", () => {
  it("el admin guarda cuentas bancarias y vigencia por defecto; servicio al cliente no puede cambiarlas", async () => {
    const { cookie: admin } = await authCookie("admin");
    const { cookie: sc } = await authCookie("servicio_cliente");
    const body = {
      vigenciaDiasPorDefecto: 10,
      cuentasBancarias: [{ banco: "Banco Industrial", tipoCuenta: "Monetaria", numeroCuenta: "000-000000-0", nombreCuenta: "Almacén El Tesoro" }],
      instruccionesPago: "Envía tu boleta por WhatsApp.",
    };
    expect((await supertest(app).put("/api/admin/quotes/settings").set("Cookie", [sc]).send(body)).status).toBe(403);
    const saved = await supertest(app).put("/api/admin/quotes/settings").set("Cookie", [admin]).send(body);
    expect(saved.status).toBe(200);
    expect(saved.body.data.cuentasBancarias).toHaveLength(1);

    const { quote } = await requestQuote();
    expect(quote.vigenciaDias).toBe(10);
  });
});
