import { env } from "../config/env";
import { logger } from "../config/logger";
import { AppError } from "../utils/AppError";

/// Único punto de contacto con el proveedor de correo transaccional
/// (Brevo). Si el negocio cambia de proveedor más adelante, solo este
/// archivo se reescribe — el resto del código llama estas funciones, nunca
/// la API de Brevo directamente.
export interface EmailAttachment {
  name: string;
  content: Buffer;
}

async function sendEmail(to: string | string[], subject: string, htmlContent: string, attachments: EmailAttachment[] = []): Promise<void> {
  const recipients = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (recipients.length === 0) return;
  if (!env.brevoApiKey) {
    logger.warn(
      { to: recipients, subject, adjuntos: attachments.map((a) => a.name) },
      "BREVO_API_KEY no configurada: correo no enviado (solo se registra).",
    );
    return;
  }

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "api-key": env.brevoApiKey,
    },
    body: JSON.stringify({
      sender: { name: env.emailFromName, email: env.emailFrom },
      to: recipients.map((email) => ({ email })),
      subject,
      htmlContent,
      ...(attachments.length > 0
        ? { attachment: attachments.map((a) => ({ name: a.name, content: a.content.toString("base64") })) }
        : {}),
    }),
  }).catch((error) => {
    logger.error({ err: error, to }, "No se pudo contactar al proveedor de correo.");
    throw AppError.badRequest("EMAIL_SEND_FAILED", "No se pudo enviar el correo. Intenta de nuevo.");
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    logger.error({ status: response.status, body, to }, "El proveedor de correo respondió con error.");
    throw AppError.badRequest("EMAIL_SEND_FAILED", "No se pudo enviar el correo. Intenta de nuevo.");
  }
}

export async function sendVerificationEmail(to: string, nombre: string, verifyUrl: string): Promise<void> {
  await sendEmail(
    to,
    "Confirma tu correo — Almacén El Tesoro",
    `<p>Hola ${escapeHtml(nombre)},</p>
     <p>Gracias por crear tu cuenta en Almacén El Tesoro. Confirma tu correo para activarla:</p>
     <p><a href="${verifyUrl}">Confirmar mi correo</a></p>
     <p>Este enlace expira en ${env.emailVerificationTtlHours} horas. Si no creaste esta cuenta, ignora este mensaje.</p>`,
  );
}

export async function sendPasswordResetEmail(to: string, nombre: string, resetUrl: string): Promise<void> {
  await sendEmail(
    to,
    "Recupera tu contraseña — Almacén El Tesoro",
    `<p>Hola ${escapeHtml(nombre)},</p>
     <p>Recibimos una solicitud para restablecer tu contraseña. Haz clic para crear una nueva:</p>
     <p><a href="${resetUrl}">Restablecer mi contraseña</a></p>
     <p>Este enlace es de un solo uso y expira en ${env.passwordResetTtlHours} hora(s). Si no fuiste tú, ignora este mensaje.</p>`,
  );
}

/// Módulo 07 — pagos: correo de confirmación al pagarse la orden (webhook
/// de CyberSource, ver order.service.ts `markOrderAsPaid`). `total` ya
/// viene formateado como texto decimal fijo (CAR-05) — nunca number.
export async function sendOrderConfirmationEmail(to: string, nombre: string, numeroOrden: string, total: string): Promise<void> {
  await sendEmail(
    to,
    `Pedido confirmado ${numeroOrden} — Almacén El Tesoro`,
    `<p>Hola ${escapeHtml(nombre)},</p>
     <p>Tu pago fue confirmado y tu pedido <strong>${escapeHtml(numeroOrden)}</strong> por Q${escapeHtml(total)} ya está en preparación.</p>
     <p>Puedes ver el detalle y el estado de tu pedido en "Mis pedidos" dentro de tu cuenta.</p>`,
  );
}

/// Módulo 08 — panel admin: correo al cliente cuando el pedido pasa a
/// `enviado` desde el panel, con el número de guía del transportista (ver
/// orderAdmin.service.ts `advanceOrderStatus`).
export async function sendOrderShippedEmail(to: string, nombre: string, numeroOrden: string, guiaEnvio: string): Promise<void> {
  await sendEmail(
    to,
    `Tu pedido ${numeroOrden} va en camino — Almacén El Tesoro`,
    `<p>Hola ${escapeHtml(nombre)},</p>
     <p>Tu pedido <strong>${escapeHtml(numeroOrden)}</strong> ya fue despachado.</p>
     <p>Número de guía: <strong>${escapeHtml(guiaEnvio)}</strong></p>
     <p>Puedes ver el detalle en "Mis pedidos" dentro de tu cuenta.</p>`,
  );
}

// ---------------------------------------------------------------------------
// Módulo 10 — Cotizaciones. Montos ya vienen como texto decimal fijo.
// ---------------------------------------------------------------------------

/// Acuse de recibo al cliente al enviar la solicitud.
export async function sendQuoteReceivedEmail(to: string, nombre: string, numero: string, publicUrl: string): Promise<void> {
  await sendEmail(
    to,
    `Recibimos tu solicitud de cotización ${numero} — Almacén El Tesoro`,
    `<p>Hola ${escapeHtml(nombre)},</p>
     <p>Recibimos tu solicitud de cotización <strong>${escapeHtml(numero)}</strong>. Nuestro equipo la revisará, calculará el costo de envío y te enviará la cotización formal por este medio.</p>
     <p>Puedes consultar su estado en cualquier momento aquí: <a href="${publicUrl}">ver mi cotización</a>.</p>
     <p>Recuerda que los precios se confirman en la cotización formal y que solicitarla no aparta los productos.</p>`,
  );
}

/// Alerta al personal por cada nueva solicitud (QUOTE_ALERT_RECIPIENTS).
export async function sendQuoteAlertEmail(
  recipients: string[],
  datos: { numero: string; nombre: string; empresa: string | null; telefono: string; email: string; subtotal: string; adminUrl: string },
): Promise<void> {
  await sendEmail(
    recipients,
    `Nueva solicitud de cotización ${datos.numero}`,
    `<p>Entró una nueva solicitud de cotización por el sitio.</p>
     <ul>
       <li><strong>Número:</strong> ${escapeHtml(datos.numero)}</li>
       <li><strong>Cliente:</strong> ${escapeHtml(datos.nombre)}${datos.empresa ? ` (${escapeHtml(datos.empresa)})` : ""}</li>
       <li><strong>Teléfono:</strong> ${escapeHtml(datos.telefono)}</li>
       <li><strong>Correo:</strong> ${escapeHtml(datos.email)}</li>
       <li><strong>Subtotal de productos:</strong> Q${escapeHtml(datos.subtotal)} (sin envío)</li>
     </ul>
     <p><a href="${datos.adminUrl}">Abrir en el panel</a></p>`,
  );
}

/// Aviso al personal: el cliente aceptó la cotización desde su enlace.
export async function sendQuoteAcceptedAlertEmail(recipients: string[], numero: string, nombre: string, total: string, adminUrl: string): Promise<void> {
  await sendEmail(
    recipients,
    `Cotización ${numero} aceptada por el cliente`,
    `<p><strong>${escapeHtml(nombre)}</strong> aceptó la cotización <strong>${escapeHtml(numero)}</strong> por Q${escapeHtml(total)}.</p>
     <p>Coordina el pago y regístralo en el panel cuando se confirme: <a href="${adminUrl}">abrir cotización</a>.</p>`,
  );
}

/// Cotización formal con PDF adjunto.
export async function sendQuoteEmail(
  to: string,
  datos: { nombre: string; numero: string; total: string; vigenteHasta: string; publicUrl: string; linkPagoUrl: string | null },
  pdf: Buffer,
): Promise<void> {
  await sendEmail(
    to,
    `Tu cotización ${datos.numero} — Almacén El Tesoro`,
    `<p>Hola ${escapeHtml(datos.nombre)},</p>
     <p>Adjuntamos tu cotización <strong>${escapeHtml(datos.numero)}</strong> por un total de <strong>Q${escapeHtml(datos.total)}</strong> (envío incluido), válida hasta el <strong>${escapeHtml(datos.vigenteHasta)}</strong>.</p>
     <p>En el PDF encontrarás el detalle y los datos bancarios para pagar por transferencia o depósito.${
       datos.linkPagoUrl ? ` También puedes pagar con tarjeta en este enlace: <a href="${datos.linkPagoUrl}">pagar en línea</a>.` : ""
     }</p>
     <p>Puedes ver tu cotización y aceptarla aquí: <a href="${datos.publicUrl}">ver mi cotización</a>.</p>
     <p>La cotización no aparta los productos: se confirman al recibir tu pago.</p>`,
    [{ name: `Cotizacion-${datos.numero}.pdf`, content: pdf }],
  );
}

/// Pago registrado: la cotización ya es un pedido en preparación.
export async function sendQuotePaidEmail(to: string, nombre: string, numeroCotizacion: string, numeroPedido: string, publicUrl: string): Promise<void> {
  await sendEmail(
    to,
    `Pago recibido — pedido ${numeroPedido} — Almacén El Tesoro`,
    `<p>Hola ${escapeHtml(nombre)},</p>
     <p>Confirmamos el pago de tu cotización <strong>${escapeHtml(numeroCotizacion)}</strong>. Tu pedido <strong>${escapeHtml(numeroPedido)}</strong> ya está en preparación.</p>
     <p>Puedes seguir su estado aquí: <a href="${publicUrl}">ver mi pedido</a>.</p>`,
  );
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}
