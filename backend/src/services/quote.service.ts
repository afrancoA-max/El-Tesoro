import crypto from "crypto";
import { Prisma, QuoteStatus, OrderStatus } from "@prisma/client";
import type {
  AdminQuoteDetailView,
  AdminQuoteSummaryView,
  OrderAddressSnapshot,
  QuoteCreatedView,
  QuoteDeliveryAddress,
  QuotePublicView,
} from "@el-tesoro/shared";
import {
  fromCents,
  multiplyMoney,
  QUOTE_EDITABLE_STATUSES,
  QUOTE_PAYABLE_STATUSES,
  QUOTE_PAYMENT_METHOD_LABEL,
  QUOTE_STATUS_LABEL,
  stockVendible,
  sumMoney,
  toCents,
} from "@el-tesoro/shared";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { AppError } from "../utils/AppError";
import { nextOrderNumber } from "../utils/orderNumber";
import { buildPaginatedResult, PaginatedResult, PaginationParams } from "../utils/pagination";
import { getCartForCheckout } from "./cart.service";
import type { CartContext } from "./cart.service";
import { assertSaleMinimum } from "./saleMinimum.service";
import { getQuoteSettings } from "./quoteSettings.service";
import { renderQuotePdf } from "./quotePdf.service";
import {
  sendQuoteAcceptedAlertEmail,
  sendQuoteAlertEmail,
  sendQuoteEmail,
  sendQuotePaidEmail,
  sendQuoteReceivedEmail,
} from "./email.service";
import type { CreateQuoteInput, RegisterPaymentInput, UpdateQuoteInput } from "../validators/quote.validator";

// Módulo 10 — Cotizaciones (docs/plan/10-cotizaciones.md). Reglas que este
// archivo garantiza:
//  - Solicitar o gestionar una cotización NUNCA toca `inventory`.
//  - El stock se descuenta solo en `registerPayment`, en la MISMA
//    transacción que pasa la cotización a `pagada` y crea el `Order`; si
//    alguna línea no tiene stock, no se guarda nada (ni el pago).
//  - Todo cambio (estado, edición, envío, pago) deja fila en
//    `quote_audit_logs` con quién, cuándo y nota.
//  - Una cotización vencida no se puede pagar sin reactivarla.

type Tx = Prisma.TransactionClient;

const EXPIRABLE_STATUSES: QuoteStatus[] = ["cotizada", "aceptada", "pago_pendiente"];
const REJECTABLE_STATUSES: QuoteStatus[] = ["recibida", "en_revision", "cotizada", "aceptada", "pago_pendiente", "vencida"];
const REOPENABLE_STATUSES: QuoteStatus[] = ["cotizada", "aceptada", "pago_pendiente"];
const RESENDABLE_STATUSES: QuoteStatus[] = ["cotizada", "aceptada", "pago_pendiente"];
/// Estados en los que el cliente ya recibió la cotización formal (puede
/// descargar el PDF desde su enlace).
const SENT_STATUSES: QuoteStatus[] = ["cotizada", "aceptada", "pago_pendiente", "pagada", "despachada", "cerrada", "vencida"];

const DAY_MS = 24 * 60 * 60 * 1000;

const adminQuoteInclude = {
  items: { orderBy: { orden: "asc" as const }, include: { variant: { include: { inventory: true } } } },
  auditLogs: { orderBy: { createdAt: "asc" as const }, include: { adminUser: true } },
  attachments: { select: { id: true, nombreArchivo: true, contentType: true, tamanoBytes: true, createdAt: true } },
  order: { select: { id: true, numero: true, estado: true, guiaEnvio: true } },
} satisfies Prisma.QuoteInclude;

type AdminQuoteRow = Prisma.QuoteGetPayload<{ include: typeof adminQuoteInclude }>;
type QuoteWithItems = Prisma.QuoteGetPayload<{ include: { items: true; order: { select: { numero: true; estado: true; guiaEnvio: true } } } }>;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

async function nextQuoteNumber(tx: Tx, now: Date = new Date()): Promise<string> {
  const anio = now.getFullYear();
  await tx.quoteCounter.upsert({ where: { anio }, create: { anio, ultimo: 1 }, update: { ultimo: { increment: 1 } } });
  const counter = await tx.quoteCounter.findUniqueOrThrow({ where: { anio } });
  return `COT-${anio}-${String(counter.ultimo).padStart(5, "0")}`;
}

export function publicQuoteUrl(numero: string, token: string): string {
  return `${env.frontendUrl}/cotizacion/${encodeURIComponent(numero)}?token=${encodeURIComponent(token)}`;
}

function adminQuoteUrl(id: string): string {
  return `${env.frontendUrl}/admin/cotizaciones/${id}`;
}

function toMoney(value: Prisma.Decimal | null): string | null {
  return value === null ? null : value.toFixed(2);
}

function computeTotals(lineSubtotals: string[], costoEnvio: string | null): { subtotal: string; total: string } {
  const subtotal = sumMoney(lineSubtotals);
  return { subtotal, total: sumMoney([subtotal, costoEnvio ?? "0.00"]) };
}

function formatQ(value: string): string {
  return `Q${value}`;
}

function formatFecha(date: Date): string {
  return date.toLocaleDateString("es-GT", { day: "2-digit", month: "long", year: "numeric", timeZone: "America/Guatemala" });
}

interface AuditInput {
  tipo: "solicitud" | "cambio_estado" | "edicion" | "envio" | "pago" | "conversion" | "nota";
  estadoAnterior?: QuoteStatus | null;
  estadoNuevo?: QuoteStatus | null;
  nota?: string | null;
  adminUserId?: string | null;
  actor?: "cliente" | "sistema";
}

async function audit(tx: Tx | typeof prisma, quoteId: string, entry: AuditInput): Promise<void> {
  await tx.quoteAuditLog.create({
    data: {
      quoteId,
      tipo: entry.tipo,
      estadoAnterior: entry.estadoAnterior ?? null,
      estadoNuevo: entry.estadoNuevo ?? null,
      nota: entry.nota ?? null,
      adminUserId: entry.adminUserId ?? null,
      actor: entry.adminUserId ? null : (entry.actor ?? "sistema"),
    },
  });
}

/// Cambia de estado solo si la cotización sigue en uno de `from` (guarda
/// contra dos personas actuando a la vez sobre la misma cotización).
async function transitionGuarded(
  tx: Tx,
  quoteId: string,
  from: QuoteStatus[],
  to: QuoteStatus,
  data: Prisma.QuoteUpdateManyMutationInput = {},
): Promise<void> {
  const { count } = await tx.quote.updateMany({ where: { id: quoteId, estado: { in: from } }, data: { ...data, estado: to } });
  if (count === 0) {
    throw AppError.conflict("QUOTE_STATE_CHANGED", "La cotización cambió de estado mientras la editabas. Recarga e intenta de nuevo.");
  }
}

function assertState(estado: QuoteStatus, allowed: QuoteStatus[], accion: string): void {
  if (!allowed.includes(estado)) {
    throw AppError.conflict(
      "INVALID_TRANSITION",
      `No se puede ${accion}: la cotización está "${QUOTE_STATUS_LABEL[estado]}".`,
    );
  }
}

// ---------------------------------------------------------------------------
// Vencimiento
// ---------------------------------------------------------------------------

/// Pasa a `vencida` toda cotización por pagar cuya vigencia terminó. Corre
/// en un barrido periódico (jobs/quoteExpiry.job.ts) y también antes de
/// leer/actuar sobre una cotización, para que nunca se vea "vigente" una que
/// ya venció entre barridos.
export async function expireDueQuotes(now: Date = new Date(), onlyId?: string): Promise<number> {
  const due = await prisma.quote.findMany({
    where: { estado: { in: EXPIRABLE_STATUSES }, vigenteHasta: { lt: now }, ...(onlyId ? { id: onlyId } : {}) },
    select: { id: true, numero: true, estado: true, vigenteHasta: true },
  });

  let expired = 0;
  for (const quote of due) {
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.quote.updateMany({
        where: { id: quote.id, estado: { in: EXPIRABLE_STATUSES }, vigenteHasta: { lt: now } },
        data: { estado: "vencida" },
      });
      if (count === 0) return;
      expired += 1;
      await audit(tx, quote.id, {
        tipo: "cambio_estado",
        estadoAnterior: quote.estado,
        estadoNuevo: "vencida",
        nota: `Vigencia terminada (${quote.vigenteHasta ? formatFecha(quote.vigenteHasta) : "sin fecha"}).`,
        actor: "sistema",
      });
    });
    logger.info({ quoteId: quote.id, numero: quote.numero }, "Cotización vencida.");
  }
  return expired;
}

// ---------------------------------------------------------------------------
// Público: solicitar, consultar, aceptar
// ---------------------------------------------------------------------------

export async function createQuote(ctx: CartContext, authUserId: string | undefined, input: CreateQuoteInput): Promise<QuoteCreatedView> {
  const cart = await getCartForCheckout(ctx);
  if (!cart || cart.items.length === 0) {
    throw AppError.badRequest("EMPTY_CART", "Tu carrito está vacío.");
  }

  const noDisponibles = cart.items.filter((item) => !item.disponible);
  if (noDisponibles.length > 0) {
    throw AppError.conflict(
      "ITEM_UNAVAILABLE",
      `"${noDisponibles[0].nombreProducto}" ya no está disponible. Elimínalo del carrito para continuar.`,
    );
  }
  // Sin chequeo de stock aquí a propósito: la cotización no reserva, y el
  // panel muestra el stock vendible de cada línea antes de cobrar.
  for (const item of cart.items) await assertSaleMinimum(item.variantId, item.cantidad);

  const settings = await getQuoteSettings();
  const lineas = cart.items.map((item, index) => ({
    variantId: item.variantId,
    nombreProducto: item.nombreProducto,
    sku: item.sku,
    imagenUrl: item.imagen,
    atributos: item.atributos as unknown as Prisma.InputJsonValue,
    cantidad: item.cantidad,
    precioCatalogo: item.precio,
    precioUnitario: item.precio,
    subtotal: multiplyMoney(item.precio, item.cantidad),
    orden: index,
  }));
  const { subtotal, total } = computeTotals(
    lineas.map((l) => l.subtotal),
    null,
  );
  const publicToken = crypto.randomBytes(24).toString("base64url");

  const direccion: QuoteDeliveryAddress | null =
    input.recogerEnTienda || !input.entrega
      ? null
      : {
          departamento: input.entrega.departamento,
          municipio: input.entrega.municipio,
          direccion: input.entrega.direccion,
          referencia: input.entrega.referencia ?? null,
        };

  const created = await prisma.$transaction(async (tx) => {
    const numero = await nextQuoteNumber(tx);
    const quote = await tx.quote.create({
      data: {
        numero,
        userId: authUserId ?? null,
        contactoNombre: input.contacto.nombre,
        contactoEmpresa: input.contacto.empresa ?? null,
        contactoNit: input.contacto.nit ?? null,
        contactoTelefono: input.contacto.telefono,
        contactoEmail: input.contacto.email.toLowerCase(),
        recogerEnTienda: input.recogerEnTienda,
        direccionEntrega: direccion ? (direccion as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
        comentarios: input.comentarios ?? null,
        subtotal,
        total,
        vigenciaDias: settings.vigenciaDiasPorDefecto,
        publicToken,
        items: { create: lineas },
      },
    });
    await audit(tx, quote.id, { tipo: "solicitud", estadoNuevo: "recibida", nota: "Solicitud enviada desde el sitio.", actor: "cliente" });

    // Mismo criterio que el checkout (06-checkout 7.1): el carrito se vacía
    // y queda activo. Como no hubo reserva, el stock público no cambia.
    await tx.cartItem.deleteMany({ where: { cartId: cart.cartId } });
    await tx.cart.update({ where: { id: cart.cartId }, data: { estado: "activo" } });
    return quote;
  });

  logger.info({ quoteId: created.id, numero: created.numero }, "Solicitud de cotización recibida.");

  const url = publicQuoteUrl(created.numero, publicToken);
  try {
    await sendQuoteReceivedEmail(created.contactoEmail, created.contactoNombre, created.numero, url);
  } catch (error) {
    logger.error({ err: error, quoteId: created.id }, "No se pudo enviar el acuse de la cotización.");
  }
  if (env.quoteAlertRecipients.length > 0) {
    try {
      await sendQuoteAlertEmail(env.quoteAlertRecipients, {
        numero: created.numero,
        nombre: created.contactoNombre,
        empresa: created.contactoEmpresa,
        telefono: created.contactoTelefono,
        email: created.contactoEmail,
        subtotal,
        adminUrl: adminQuoteUrl(created.id),
      });
    } catch (error) {
      logger.error({ err: error, quoteId: created.id }, "No se pudo enviar la alerta interna de cotización.");
    }
  } else {
    logger.warn({ numero: created.numero }, "QUOTE_ALERT_RECIPIENTS vacía: nadie recibe la alerta de nueva cotización por correo.");
  }

  return { numero: created.numero, accessToken: publicToken };
}

function tokenMatches(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function findPublicQuoteOr404(numero: string, token: string | undefined): Promise<QuoteWithItems> {
  const quote = await prisma.quote.findUnique({ where: { numero }, select: { id: true, publicToken: true } });
  // "No existe" y "token incorrecto" responden igual (mismo criterio que
  // los pedidos): no se filtra qué números de cotización existen.
  if (!quote || !tokenMatches(quote.publicToken, token)) {
    throw AppError.notFound("QUOTE_NOT_FOUND", "No encontramos esa cotización.");
  }
  await expireDueQuotes(new Date(), quote.id);
  return prisma.quote.findUniqueOrThrow({
    where: { id: quote.id },
    include: { items: { orderBy: { orden: "asc" } }, order: { select: { numero: true, estado: true, guiaEnvio: true } } },
  });
}

function isVigente(quote: { vigenteHasta: Date | null }, now = new Date()): boolean {
  return Boolean(quote.vigenteHasta && quote.vigenteHasta.getTime() >= now.getTime());
}

export async function getPublicQuote(numero: string, token: string | undefined): Promise<QuotePublicView> {
  const quote = await findPublicQuoteOr404(numero, token);
  const porPagar = QUOTE_PAYABLE_STATUSES.includes(quote.estado);
  const settings = porPagar ? await getQuoteSettings() : null;

  return {
    numero: quote.numero,
    estado: quote.estado,
    createdAt: quote.createdAt.toISOString(),
    contactoNombre: quote.contactoNombre,
    contactoEmpresa: quote.contactoEmpresa,
    recogerEnTienda: quote.recogerEnTienda,
    direccionEntrega: (quote.direccionEntrega as unknown as QuoteDeliveryAddress | null) ?? null,
    comentarios: quote.comentarios,
    items: quote.items.map((item) => ({
      id: item.id,
      variantId: item.variantId,
      nombreProducto: item.nombreProducto,
      sku: item.sku,
      imagenUrl: item.imagenUrl,
      atributos: (item.atributos as unknown as { tipo: string; valor: string }[] | null) ?? [],
      cantidad: item.cantidad,
      precioCatalogo: item.precioCatalogo.toFixed(2),
      precioUnitario: item.precioUnitario.toFixed(2),
      subtotal: item.subtotal.toFixed(2),
    })),
    subtotal: quote.subtotal.toFixed(2),
    costoEnvio: toMoney(quote.costoEnvio),
    total: quote.total.toFixed(2),
    vigenciaDias: quote.vigenciaDias,
    vigenteHasta: quote.vigenteHasta ? quote.vigenteHasta.toISOString() : null,
    enviadaEn: quote.enviadaEn ? quote.enviadaEn.toISOString() : null,
    linkPagoUrl: porPagar ? quote.linkPagoUrl : null,
    cuentasBancarias: settings?.cuentasBancarias ?? [],
    instruccionesPago: settings?.instruccionesPago ?? "",
    puedeAceptar: quote.estado === "cotizada" && isVigente(quote),
    pedido: quote.order ? { numero: quote.order.numero, estado: quote.order.estado, guiaEnvio: quote.order.guiaEnvio } : null,
  };
}

export async function acceptQuotePublic(numero: string, token: string | undefined): Promise<QuotePublicView> {
  const quote = await findPublicQuoteOr404(numero, token);
  if (quote.estado !== "cotizada" || !isVigente(quote)) {
    throw AppError.conflict("QUOTE_NOT_ACCEPTABLE", `Esta cotización ya no se puede aceptar (estado: ${QUOTE_STATUS_LABEL[quote.estado]}).`);
  }
  await prisma.$transaction(async (tx) => {
    await transitionGuarded(tx, quote.id, ["cotizada"], "aceptada");
    await audit(tx, quote.id, { tipo: "cambio_estado", estadoAnterior: "cotizada", estadoNuevo: "aceptada", nota: "Aceptada por el cliente desde su enlace.", actor: "cliente" });
  });
  if (env.quoteAlertRecipients.length > 0) {
    try {
      await sendQuoteAcceptedAlertEmail(env.quoteAlertRecipients, quote.numero, quote.contactoNombre, quote.total.toFixed(2), adminQuoteUrl(quote.id));
    } catch (error) {
      logger.error({ err: error, quoteId: quote.id }, "No se pudo avisar al personal de la aceptación.");
    }
  }
  return getPublicQuote(numero, token);
}

export async function getPublicQuotePdf(numero: string, token: string | undefined): Promise<{ filename: string; pdf: Buffer }> {
  const quote = await findPublicQuoteOr404(numero, token);
  if (!SENT_STATUSES.includes(quote.estado) || quote.costoEnvio === null || !quote.enviadaEn) {
    throw AppError.conflict("QUOTE_NOT_SENT", "La cotización todavía está en revisión; te la enviaremos por correo en cuanto esté lista.");
  }
  return { filename: `Cotizacion-${quote.numero}.pdf`, pdf: await buildPdf(quote) };
}

async function buildPdf(quote: Prisma.QuoteGetPayload<{ include: { items: true } }>, vigenteHastaOverride?: Date): Promise<Buffer> {
  const settings = await getQuoteSettings();
  const vigenteHasta = vigenteHastaOverride ?? quote.vigenteHasta ?? new Date(Date.now() + quote.vigenciaDias * DAY_MS);
  return renderQuotePdf({
    numero: quote.numero,
    fechaEmision: quote.enviadaEn ?? new Date(),
    vigenteHasta,
    vigenciaDias: quote.vigenciaDias,
    cliente: {
      nombre: quote.contactoNombre,
      empresa: quote.contactoEmpresa,
      nit: quote.contactoNit,
      telefono: quote.contactoTelefono,
      email: quote.contactoEmail,
    },
    recogerEnTienda: quote.recogerEnTienda,
    direccion: (quote.direccionEntrega as unknown as QuoteDeliveryAddress | null) ?? null,
    items: [...quote.items]
      .sort((a, b) => a.orden - b.orden)
      .map((item) => ({
        nombreProducto: item.nombreProducto,
        sku: item.sku,
        cantidad: item.cantidad,
        precioCatalogo: item.precioCatalogo.toFixed(2),
        precioUnitario: item.precioUnitario.toFixed(2),
        subtotal: item.subtotal.toFixed(2),
      })),
    subtotal: quote.subtotal.toFixed(2),
    costoEnvio: (quote.costoEnvio ?? new Prisma.Decimal(0)).toFixed(2),
    total: quote.total.toFixed(2),
    cuentasBancarias: settings.cuentasBancarias,
    instruccionesPago: settings.instruccionesPago,
    linkPagoUrl: quote.linkPagoUrl,
    publicUrl: publicQuoteUrl(quote.numero, quote.publicToken),
  });
}

// ---------------------------------------------------------------------------
// Panel admin
// ---------------------------------------------------------------------------

function toAdminSummary(quote: Prisma.QuoteGetPayload<{ include: { order: { select: { numero: true } } } }>): AdminQuoteSummaryView {
  return {
    id: quote.id,
    numero: quote.numero,
    estado: quote.estado,
    contactoNombre: quote.contactoNombre,
    contactoEmpresa: quote.contactoEmpresa,
    contactoEmail: quote.contactoEmail,
    total: quote.total.toFixed(2),
    costoEnvioDefinido: quote.costoEnvio !== null,
    vigenteHasta: quote.vigenteHasta ? quote.vigenteHasta.toISOString() : null,
    createdAt: quote.createdAt.toISOString(),
    pedidoNumero: quote.order?.numero ?? null,
  };
}

function toAdminDetail(quote: AdminQuoteRow): AdminQuoteDetailView {
  const { costoEnvioDefinido: _omit, ...summary } = toAdminSummary(quote);
  void _omit;
  return {
    ...summary,
    contactoNit: quote.contactoNit,
    contactoTelefono: quote.contactoTelefono,
    recogerEnTienda: quote.recogerEnTienda,
    direccionEntrega: (quote.direccionEntrega as unknown as QuoteDeliveryAddress | null) ?? null,
    comentarios: quote.comentarios,
    items: quote.items.map((item) => ({
      id: item.id,
      variantId: item.variantId,
      nombreProducto: item.nombreProducto,
      sku: item.sku,
      imagenUrl: item.imagenUrl,
      atributos: (item.atributos as unknown as { tipo: string; valor: string }[] | null) ?? [],
      cantidad: item.cantidad,
      precioCatalogo: item.precioCatalogo.toFixed(2),
      precioUnitario: item.precioUnitario.toFixed(2),
      subtotal: item.subtotal.toFixed(2),
      stockVendible: item.variant ? stockVendible(item.variant.inventory) : null,
    })),
    subtotal: quote.subtotal.toFixed(2),
    costoEnvio: toMoney(quote.costoEnvio),
    vigenciaDias: quote.vigenciaDias,
    enviadaEn: quote.enviadaEn ? quote.enviadaEn.toISOString() : null,
    linkPagoUrl: quote.linkPagoUrl,
    motivoRechazo: quote.motivoRechazo,
    publicUrl: publicQuoteUrl(quote.numero, quote.publicToken),
    pago:
      quote.pagoMetodo && quote.pagoMonto && quote.pagoFecha && quote.pagoRegistradoEn
        ? {
            metodo: quote.pagoMetodo,
            referencia: quote.pagoReferencia ?? "",
            monto: quote.pagoMonto.toFixed(2),
            fecha: quote.pagoFecha.toISOString(),
            registradoEn: quote.pagoRegistradoEn.toISOString(),
            boletas: quote.attachments.map((a) => ({ id: a.id, nombreArchivo: a.nombreArchivo, contentType: a.contentType, tamanoBytes: a.tamanoBytes })),
          }
        : null,
    pedido: quote.order ? { id: quote.order.id, numero: quote.order.numero, estado: quote.order.estado } : null,
    bitacora: quote.auditLogs.map((log) => ({
      id: log.id,
      tipo: log.tipo,
      estadoAnterior: log.estadoAnterior,
      estadoNuevo: log.estadoNuevo,
      nota: log.nota,
      autor: log.adminUser?.nombre ?? (log.actor === "cliente" ? "Cliente" : "Sistema"),
      createdAt: log.createdAt.toISOString(),
    })),
  };
}

export interface QuoteAdminListFilters {
  estado?: QuoteStatus;
  desde?: Date;
  hasta?: Date;
  q?: string;
}

export async function listQuotesAdmin(filters: QuoteAdminListFilters, pagination: PaginationParams): Promise<PaginatedResult<AdminQuoteSummaryView>> {
  await expireDueQuotes();
  const where: Prisma.QuoteWhereInput = {
    ...(filters.estado ? { estado: filters.estado } : {}),
    ...(filters.desde || filters.hasta
      ? { createdAt: { ...(filters.desde ? { gte: filters.desde } : {}), ...(filters.hasta ? { lte: filters.hasta } : {}) } }
      : {}),
    ...(filters.q
      ? {
          OR: [
            { numero: { contains: filters.q, mode: "insensitive" } },
            { contactoNombre: { contains: filters.q, mode: "insensitive" } },
            { contactoEmpresa: { contains: filters.q, mode: "insensitive" } },
            { contactoEmail: { contains: filters.q, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.quote.findMany({
      where,
      include: { order: { select: { numero: true } } },
      orderBy: { createdAt: "desc" },
      skip: pagination.skip,
      take: pagination.limit,
    }),
    prisma.quote.count({ where }),
  ]);
  return buildPaginatedResult(rows.map(toAdminSummary), total, pagination);
}

async function findAdminQuoteOr404(id: string): Promise<AdminQuoteRow> {
  await expireDueQuotes(new Date(), id).catch(() => 0);
  const quote = await prisma.quote.findUnique({ where: { id }, include: adminQuoteInclude });
  if (!quote) throw AppError.notFound("QUOTE_NOT_FOUND", "No existe esa cotización.");
  return quote;
}

export async function getQuoteAdminDetail(id: string): Promise<AdminQuoteDetailView> {
  return toAdminDetail(await findAdminQuoteOr404(id));
}

export async function getQuotePdfAdmin(id: string): Promise<{ filename: string; pdf: Buffer }> {
  const quote = await findAdminQuoteOr404(id);
  return { filename: `Cotizacion-${quote.numero}.pdf`, pdf: await buildPdf(quote) };
}

export async function getQuoteAttachment(quoteId: string, attachmentId: string) {
  const attachment = await prisma.quoteAttachment.findFirst({ where: { id: attachmentId, quoteId } });
  if (!attachment) throw AppError.notFound("ATTACHMENT_NOT_FOUND", "No existe ese adjunto.");
  return attachment;
}

/// Edición de líneas, precios, envío, vigencia y link de pago. Solo en
/// `recibida`/`en_revision` (una enviada se devuelve a revisión primero).
/// Editar una `recibida` la pasa a `en_revision`.
export async function updateQuote(id: string, input: UpdateQuoteInput, adminUserId: string): Promise<AdminQuoteDetailView> {
  const quote = await findAdminQuoteOr404(id);
  assertState(quote.estado, QUOTE_EDITABLE_STATUSES as QuoteStatus[], "editar");

  const existentes = new Map(quote.items.map((item) => [item.id, item]));
  const cambios: string[] = [];
  const nuevasPorSku = input.items.filter((item) => !item.id);
  const variantesNuevas = nuevasPorSku.length
    ? await prisma.productVariant.findMany({
        where: { sku: { in: nuevasPorSku.map((item) => item.sku ?? "") } },
        include: { product: { include: { images: { orderBy: { orden: "asc" }, take: 1 } } }, images: { orderBy: { orden: "asc" }, take: 1 } },
      })
    : [];

  const finales: {
    id?: string;
    variantId: string | null;
    nombreProducto: string;
    sku: string;
    imagenUrl: string | null;
    cantidad: number;
    precioCatalogo: string;
    precioUnitario: string;
    subtotal: string;
  }[] = [];

  for (const linea of input.items) {
    if (linea.id) {
      const actual = existentes.get(linea.id);
      if (!actual) throw AppError.badRequest("QUOTE_ITEM_NOT_FOUND", "Una de las líneas ya no pertenece a esta cotización. Recarga la página.");
      if (actual.cantidad !== linea.cantidad) cambios.push(`${actual.sku}: cantidad ${actual.cantidad} → ${linea.cantidad}`);
      if (actual.precioUnitario.toFixed(2) !== linea.precioUnitario) {
        cambios.push(`${actual.sku}: precio ${formatQ(actual.precioUnitario.toFixed(2))} → ${formatQ(linea.precioUnitario)}`);
      }
      finales.push({
        id: actual.id,
        variantId: actual.variantId,
        nombreProducto: actual.nombreProducto,
        sku: actual.sku,
        imagenUrl: actual.imagenUrl,
        cantidad: linea.cantidad,
        precioCatalogo: actual.precioCatalogo.toFixed(2),
        precioUnitario: linea.precioUnitario,
        subtotal: multiplyMoney(linea.precioUnitario, linea.cantidad),
      });
    } else {
      const variant = variantesNuevas.find((v) => v.sku === linea.sku);
      if (!variant) throw AppError.badRequest("SKU_NOT_FOUND", `No existe un producto con SKU "${linea.sku ?? ""}".`);
      if (finales.some((f) => f.variantId === variant.id) || quote.items.some((i) => i.variantId === variant.id && input.items.some((l) => l.id === i.id))) {
        throw AppError.badRequest("DUPLICATE_LINE", `El SKU ${variant.sku} ya está en la cotización; ajusta su cantidad.`);
      }
      cambios.push(`Agregó ${variant.sku} × ${linea.cantidad} a ${formatQ(linea.precioUnitario)}`);
      finales.push({
        variantId: variant.id,
        nombreProducto: variant.product.nombre,
        sku: variant.sku,
        imagenUrl: variant.images[0]?.url ?? variant.product.images[0]?.url ?? null,
        cantidad: linea.cantidad,
        precioCatalogo: variant.precio.toFixed(2),
        precioUnitario: linea.precioUnitario,
        subtotal: multiplyMoney(linea.precioUnitario, linea.cantidad),
      });
    }
  }

  const idsFinales = new Set(finales.map((f) => f.id).filter(Boolean));
  const eliminadas = quote.items.filter((item) => !idsFinales.has(item.id));
  for (const item of eliminadas) cambios.push(`Quitó ${item.sku} (${item.nombreProducto})`);

  const envioAnterior = toMoney(quote.costoEnvio);
  if (envioAnterior !== input.costoEnvio) {
    cambios.push(`Envío ${envioAnterior === null ? "sin definir" : formatQ(envioAnterior)} → ${input.costoEnvio === null ? "sin definir" : formatQ(input.costoEnvio)}`);
  }
  if (quote.vigenciaDias !== input.vigenciaDias) cambios.push(`Vigencia ${quote.vigenciaDias} → ${input.vigenciaDias} días`);
  const linkNuevo = input.linkPagoUrl === undefined ? quote.linkPagoUrl : input.linkPagoUrl;
  if (linkNuevo !== quote.linkPagoUrl) cambios.push(linkNuevo ? "Agregó/cambió el link de pago" : "Quitó el link de pago");

  const { subtotal, total } = computeTotals(
    finales.map((f) => f.subtotal),
    input.costoEnvio,
  );

  await prisma.$transaction(async (tx) => {
    if (quote.estado === "recibida") {
      await transitionGuarded(tx, quote.id, ["recibida"], "en_revision");
      await audit(tx, quote.id, { tipo: "cambio_estado", estadoAnterior: "recibida", estadoNuevo: "en_revision", adminUserId, nota: "Tomada en revisión al editar." });
    } else {
      // Guarda optimista: sigue en revisión (nadie la envió mientras tanto).
      const { count } = await tx.quote.updateMany({ where: { id: quote.id, estado: "en_revision" }, data: {} });
      if (count === 0) throw AppError.conflict("QUOTE_STATE_CHANGED", "La cotización cambió de estado mientras la editabas. Recarga e intenta de nuevo.");
    }

    if (eliminadas.length > 0) await tx.quoteItem.deleteMany({ where: { id: { in: eliminadas.map((e) => e.id) } } });
    for (const [orden, f] of finales.entries()) {
      if (f.id) {
        await tx.quoteItem.update({
          where: { id: f.id },
          data: { cantidad: f.cantidad, precioUnitario: f.precioUnitario, subtotal: f.subtotal, orden },
        });
      } else {
        await tx.quoteItem.create({
          data: {
            quoteId: quote.id,
            variantId: f.variantId,
            nombreProducto: f.nombreProducto,
            sku: f.sku,
            imagenUrl: f.imagenUrl,
            cantidad: f.cantidad,
            precioCatalogo: f.precioCatalogo,
            precioUnitario: f.precioUnitario,
            subtotal: f.subtotal,
            orden,
          },
        });
      }
    }
    await tx.quote.update({
      where: { id: quote.id },
      data: { subtotal, total, costoEnvio: input.costoEnvio, vigenciaDias: input.vigenciaDias, linkPagoUrl: linkNuevo },
    });
    if (cambios.length > 0 || input.nota) {
      await audit(tx, quote.id, {
        tipo: "edicion",
        adminUserId,
        nota: [cambios.join("; "), input.nota].filter(Boolean).join(" — ") || null,
      });
    }
  });

  return getQuoteAdminDetail(id);
}

/// Envía la cotización formal por correo con PDF. Desde `recibida`/
/// `en_revision` la pasa a `cotizada` y fija la vigencia desde hoy; desde
/// un estado ya enviado es un reenvío (misma vigencia, sin cambio de estado).
export async function sendQuote(id: string, adminUserId: string, nota?: string): Promise<AdminQuoteDetailView> {
  const quote = await findAdminQuoteOr404(id);
  const esReenvio = RESENDABLE_STATUSES.includes(quote.estado);
  if (!esReenvio) assertState(quote.estado, QUOTE_EDITABLE_STATUSES as QuoteStatus[], "enviar la cotización");
  if (quote.costoEnvio === null) {
    throw AppError.badRequest("SHIPPING_COST_REQUIRED", "Define el costo de envío (puede ser 0) antes de enviar la cotización.");
  }
  if (quote.items.length === 0) throw AppError.badRequest("EMPTY_QUOTE", "La cotización no tiene líneas.");

  const ahora = new Date();
  const vigenteHasta = esReenvio && quote.vigenteHasta ? quote.vigenteHasta : new Date(ahora.getTime() + quote.vigenciaDias * DAY_MS);
  const pdf = await buildPdf({ ...quote, enviadaEn: esReenvio ? quote.enviadaEn : ahora }, vigenteHasta);

  // Correo primero: si el proveedor falla, la cotización no queda marcada
  // como enviada sin que el cliente la haya recibido.
  await sendQuoteEmail(
    quote.contactoEmail,
    {
      nombre: quote.contactoNombre,
      numero: quote.numero,
      total: quote.total.toFixed(2),
      vigenteHasta: formatFecha(vigenteHasta),
      publicUrl: publicQuoteUrl(quote.numero, quote.publicToken),
      linkPagoUrl: quote.linkPagoUrl,
    },
    pdf,
  );

  await prisma.$transaction(async (tx) => {
    if (esReenvio) {
      await audit(tx, quote.id, { tipo: "envio", adminUserId, nota: [`Reenviada a ${quote.contactoEmail} con PDF.`, nota].filter(Boolean).join(" — ") });
      return;
    }
    await transitionGuarded(tx, quote.id, [quote.estado], "cotizada", { enviadaEn: ahora, vigenteHasta });
    await audit(tx, quote.id, {
      tipo: "envio",
      estadoAnterior: quote.estado,
      estadoNuevo: "cotizada",
      adminUserId,
      nota: [
        `Enviada a ${quote.contactoEmail} con PDF. Total ${formatQ(quote.total.toFixed(2))}, vigente hasta ${formatFecha(vigenteHasta)} (${quote.vigenciaDias} días).`,
        nota,
      ]
        .filter(Boolean)
        .join(" — "),
    });
  });

  return getQuoteAdminDetail(id);
}

const MANUAL_TRANSITIONS: Partial<Record<QuoteStatus, QuoteStatus[]>> = {
  en_revision: ["recibida", ...REOPENABLE_STATUSES],
  aceptada: ["cotizada"],
  pago_pendiente: ["cotizada", "aceptada"],
};

/// Cambios de estado manuales que no son enviar/pagar/rechazar/reactivar:
/// tomar en revisión (o devolver a revisión para editar), marcar aceptada
/// (el cliente aceptó por teléfono/WhatsApp) y marcar pago pendiente.
export async function changeQuoteStatus(id: string, to: QuoteStatus, adminUserId: string, nota?: string): Promise<AdminQuoteDetailView> {
  const allowedFrom = MANUAL_TRANSITIONS[to];
  if (!allowedFrom) throw AppError.badRequest("INVALID_TARGET_STATUS", "Ese estado no se cambia a mano desde aquí.");
  const quote = await findAdminQuoteOr404(id);
  assertState(quote.estado, allowedFrom, `pasar a "${QUOTE_STATUS_LABEL[to]}"`);
  if (to !== "en_revision" && !isVigente(quote)) {
    throw AppError.conflict("QUOTE_EXPIRED", "La cotización ya venció. Reactívala con una nueva vigencia primero.");
  }

  await prisma.$transaction(async (tx) => {
    // Devolver a revisión anula la vigencia: se vuelve a fijar al reenviar.
    const extra: Prisma.QuoteUpdateManyMutationInput = to === "en_revision" && quote.estado !== "recibida" ? { vigenteHasta: null } : {};
    await transitionGuarded(tx, quote.id, [quote.estado], to, extra);
    await audit(tx, quote.id, { tipo: "cambio_estado", estadoAnterior: quote.estado, estadoNuevo: to, adminUserId, nota: nota ?? null });
  });
  return getQuoteAdminDetail(id);
}

/// Link de pago externo (generado a mano en el portal del banco/pasarela).
/// Se puede poner o cambiar mientras la cotización está por pagarse.
export async function setPaymentLink(id: string, linkPagoUrl: string | null, adminUserId: string, nota?: string): Promise<AdminQuoteDetailView> {
  const quote = await findAdminQuoteOr404(id);
  assertState(quote.estado, [...(QUOTE_EDITABLE_STATUSES as QuoteStatus[]), ...QUOTE_PAYABLE_STATUSES as QuoteStatus[]], "cambiar el link de pago");
  await prisma.$transaction(async (tx) => {
    await tx.quote.update({ where: { id: quote.id }, data: { linkPagoUrl } });
    await audit(tx, quote.id, {
      tipo: "edicion",
      adminUserId,
      nota: [linkPagoUrl ? `Link de pago: ${linkPagoUrl}` : "Quitó el link de pago", nota].filter(Boolean).join(" — "),
    });
  });
  return getQuoteAdminDetail(id);
}

export async function rejectQuote(id: string, motivo: string, adminUserId: string): Promise<AdminQuoteDetailView> {
  const quote = await findAdminQuoteOr404(id);
  assertState(quote.estado, REJECTABLE_STATUSES, "rechazar");
  await prisma.$transaction(async (tx) => {
    await transitionGuarded(tx, quote.id, [quote.estado], "rechazada", { motivoRechazo: motivo });
    await audit(tx, quote.id, { tipo: "cambio_estado", estadoAnterior: quote.estado, estadoNuevo: "rechazada", adminUserId, nota: motivo });
  });
  return getQuoteAdminDetail(id);
}

/// Reactivación explícita de una vencida (criterio del plan: una vencida no
/// se paga sin esto). Vuelve a `cotizada` con una vigencia nueva desde hoy;
/// los precios no cambian (para cambiarlos: devolver a revisión y reenviar).
export async function reactivateQuote(id: string, vigenciaDias: number, nota: string, adminUserId: string): Promise<AdminQuoteDetailView> {
  const quote = await findAdminQuoteOr404(id);
  assertState(quote.estado, ["vencida"], "reactivar");
  const vigenteHasta = new Date(Date.now() + vigenciaDias * DAY_MS);
  await prisma.$transaction(async (tx) => {
    await transitionGuarded(tx, quote.id, ["vencida"], "cotizada", { vigenciaDias, vigenteHasta });
    await audit(tx, quote.id, {
      tipo: "cambio_estado",
      estadoAnterior: "vencida",
      estadoNuevo: "cotizada",
      adminUserId,
      nota: `Reactivada por ${vigenciaDias} días (hasta ${formatFecha(vigenteHasta)}): ${nota}`,
    });
  });
  return getQuoteAdminDetail(id);
}

export interface ReceiptFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/// Registro MANUAL del pago (transferencia, depósito con boleta o link de
/// pago externo) + conversión a pedido. Todo en una transacción:
///   1. la cotización pasa a `pagada` (solo si sigue por pagarse);
///   2. se descuenta el stock de cada línea, condicionado al stock vendible;
///   3. se crea el `Order` ya `pagado` (entra al flujo de despacho del 08).
/// Si cualquier línea no tiene stock, se revierte todo y el pago NO queda
/// registrado: el panel muestra qué producto falta para resolverlo.
/// FEL: por decisión del 2026-12-04 se factura por fuera del sistema, así
/// que el pedido queda con `felEstado = pendiente` y no se llama a FEL.
export async function registerPayment(
  id: string,
  input: RegisterPaymentInput,
  receipt: ReceiptFile | undefined,
  adminUserId: string,
): Promise<AdminQuoteDetailView> {
  const quote = await findAdminQuoteOr404(id);
  if (quote.estado === "vencida") {
    throw AppError.conflict("QUOTE_EXPIRED", "La cotización está vencida. Reactívala explícitamente antes de registrar el pago.");
  }
  assertState(quote.estado, QUOTE_PAYABLE_STATUSES as QuoteStatus[], "registrar el pago");
  if (quote.costoEnvio === null) {
    throw AppError.conflict("SHIPPING_COST_REQUIRED", "La cotización no tiene costo de envío definido.");
  }
  const total = quote.total.toFixed(2);
  if (input.totalConfirmado !== total) {
    throw AppError.conflict("QUOTE_TOTAL_CHANGED", `El total de la cotización cambió a Q${total}. Revisa y confirma de nuevo.`);
  }
  if (input.monto !== total) {
    throw AppError.conflict(
      "PAYMENT_AMOUNT_MISMATCH",
      `El monto recibido (Q${input.monto}) no coincide con el total de la cotización (Q${total}). Los pagos parciales no se registran aquí.`,
    );
  }
  if (input.metodo === "deposito" && !receipt) {
    throw AppError.badRequest("RECEIPT_REQUIRED", "Adjunta la foto o el PDF de la boleta de depósito.");
  }

  const fechaPago = new Date(`${input.fechaPago}T12:00:00-06:00`);
  const ahora = new Date();
  if (Number.isNaN(fechaPago.getTime()) || fechaPago.getTime() > ahora.getTime() + DAY_MS) {
    throw AppError.badRequest("INVALID_PAYMENT_DATE", "La fecha del pago no puede ser futura.");
  }

  const sinVariante = quote.items.filter((item) => !item.variantId);
  if (sinVariante.length > 0) {
    throw AppError.conflict(
      "ITEM_NO_LONGER_EXISTS",
      `Estos productos ya no existen en el catálogo y no se pueden descontar: ${sinVariante.map((i) => i.sku).join(", ")}. Devuelve la cotización a revisión y quítalos o reemplázalos.`,
    );
  }

  const metodoLabel = QUOTE_PAYMENT_METHOD_LABEL[input.metodo];
  const direccion = (quote.direccionEntrega as unknown as QuoteDeliveryAddress | null) ?? null;
  const direccionEnvio: OrderAddressSnapshot | null = direccion
    ? {
        nombreDestinatario: quote.contactoNombre,
        telefono: quote.contactoTelefono,
        departamento: direccion.departamento,
        municipio: direccion.municipio,
        direccion: direccion.direccion,
        referencia: direccion.referencia,
      }
    : null;
  const subtotalCents = toCents(quote.subtotal.toFixed(2));
  const ivaIncluidoInformativo = fromCents(subtotalCents - Math.round(subtotalCents / 1.12));

  const order = await prisma.$transaction(async (tx) => {
    await transitionGuarded(tx, quote.id, QUOTE_PAYABLE_STATUSES as QuoteStatus[], "pagada", {
      pagoMetodo: input.metodo,
      pagoReferencia: input.referencia,
      pagoMonto: input.monto,
      pagoFecha: fechaPago,
      pagoRegistradoEn: ahora,
    });

    // Descuento condicionado línea por línea (mismo patrón atómico que la
    // reserva del checkout): nunca deja `cantidadDisponible` por debajo de
    // lo reservado por otros checkouts en curso.
    const faltantes: string[] = [];
    for (const item of quote.items) {
      const affected = await tx.$executeRaw`
        UPDATE inventory
        SET "cantidadDisponible" = "cantidadDisponible" - ${item.cantidad}
        WHERE "variantId" = ${item.variantId}
          AND ("cantidadDisponible" - "cantidadReservada") >= ${item.cantidad}
      `;
      if (affected === 0) {
        const inv = await tx.inventory.findUnique({ where: { variantId: item.variantId! } });
        faltantes.push(`${item.nombreProducto} (${item.sku}): pide ${item.cantidad}, hay ${stockVendible(inv)}`);
      }
    }
    if (faltantes.length > 0) {
      throw AppError.conflict(
        "INSUFFICIENT_STOCK",
        `No hay stock suficiente para convertir la cotización en pedido. El pago NO se registró. Falta: ${faltantes.join("; ")}. Ajusta el inventario o devuelve la cotización a revisión para cambiar cantidades.`,
      );
    }

    const numero = await nextOrderNumber(tx);
    const created = await tx.order.create({
      data: {
        numero,
        userId: quote.userId,
        invitadoEmail: quote.userId ? null : quote.contactoEmail,
        invitadoTelefono: quote.userId ? null : quote.contactoTelefono,
        estado: "pagado",
        pagadoEn: fechaPago,
        pagoTransactionId: `cotizacion:${quote.numero}`,
        facturacionNit: quote.contactoNit ?? "CF",
        facturacionNombre: quote.contactoEmpresa ?? quote.contactoNombre,
        metodoEnvioCodigo: quote.recogerEnTienda ? "recoger_tienda" : "envio_coordinado",
        metodoEnvioNombre: quote.recogerEnTienda ? "Recoger en tienda" : `Envío coordinado (cotización ${quote.numero})`,
        direccionEnvio: direccionEnvio ? (direccionEnvio as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
        subtotal: quote.subtotal,
        costoEnvio: quote.costoEnvio!,
        total: quote.total,
        ivaIncluidoInformativo,
        reservaLiberada: true,
        fechaExpiracionReserva: null,
        items: {
          create: quote.items.map((item) => ({
            variantId: item.variantId,
            nombreProducto: item.nombreProducto,
            sku: item.sku,
            imagenUrl: item.imagenUrl,
            atributos: (item.atributos ?? Prisma.JsonNull) as Prisma.InputJsonValue,
            cantidad: item.cantidad,
            precioUnitario: item.precioUnitario,
            subtotal: item.subtotal,
          })),
        },
      },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId: created.id,
        estadoAnterior: null,
        estadoNuevo: "pagado",
        motivo: `Pago de cotización ${quote.numero}: ${metodoLabel}, ref. ${input.referencia}`,
        adminUserId,
      },
    });
    await tx.quote.update({ where: { id: quote.id }, data: { orderId: created.id } });

    if (receipt) {
      await tx.quoteAttachment.create({
        data: {
          quoteId: quote.id,
          nombreArchivo: receipt.originalname.slice(0, 200),
          contentType: receipt.mimetype,
          tamanoBytes: receipt.size,
          datos: receipt.buffer,
          subidoPorId: adminUserId,
        },
      });
    }

    await audit(tx, quote.id, {
      tipo: "pago",
      estadoAnterior: quote.estado,
      estadoNuevo: "pagada",
      adminUserId,
      nota: [
        `${metodoLabel} por Q${input.monto}, ref. ${input.referencia}, del ${formatFecha(fechaPago)}${receipt ? `, boleta "${receipt.originalname}"` : ""}. Confirmado por doble verificación.`,
        input.nota,
      ]
        .filter(Boolean)
        .join(" — "),
    });
    await audit(tx, quote.id, {
      tipo: "conversion",
      adminUserId,
      nota: `Convertida en el pedido ${created.numero}; stock descontado (${quote.items.map((i) => `${i.sku} −${i.cantidad}`).join(", ")}).`,
    });
    return created;
  });

  logger.info({ quoteId: quote.id, numero: quote.numero, orderNumero: order.numero, adminUserId }, "Cotización pagada y convertida en pedido.");

  try {
    await sendQuotePaidEmail(quote.contactoEmail, quote.contactoNombre, quote.numero, order.numero, publicQuoteUrl(quote.numero, quote.publicToken));
  } catch (error) {
    logger.error({ err: error, quoteId: quote.id }, "No se pudo enviar el correo de pago recibido.");
  }

  return getQuoteAdminDetail(id);
}

/// Mantiene la cotización al paso del pedido operativo que nació de ella
/// (Módulo 08): `enviado` → `despachada`, `entregado` → `cerrada`. Nunca
/// lanza: el avance del pedido no depende de esto.
export async function syncQuoteFromOrder(orderId: string, nuevoEstadoPedido: OrderStatus, adminUserId: string | null): Promise<void> {
  try {
    const quote = await prisma.quote.findUnique({ where: { orderId }, include: { order: { select: { numero: true } } } });
    if (!quote) return;
    const pedido = quote.order?.numero ?? "";

    let destino: QuoteStatus | null = null;
    let desde: QuoteStatus[] = [];
    if (nuevoEstadoPedido === "enviado") {
      destino = "despachada";
      desde = ["pagada"];
    } else if (nuevoEstadoPedido === "entregado") {
      destino = "cerrada";
      desde = ["pagada", "despachada"];
    }

    await prisma.$transaction(async (tx) => {
      if (destino && desde.includes(quote.estado)) {
        await tx.quote.update({ where: { id: quote.id }, data: { estado: destino } });
        await audit(tx, quote.id, {
          tipo: "cambio_estado",
          estadoAnterior: quote.estado,
          estadoNuevo: destino,
          adminUserId,
          nota: `El pedido ${pedido} pasó a "${nuevoEstadoPedido}".`,
        });
      } else if (nuevoEstadoPedido === "cancelado") {
        await audit(tx, quote.id, { tipo: "nota", adminUserId, nota: `El pedido ${pedido} fue cancelado desde el panel de pedidos.` });
      }
    });
  } catch (error) {
    logger.error({ err: error, orderId }, "No se pudo sincronizar la cotización con su pedido.");
  }
}
