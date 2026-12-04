"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { QUOTE_STATUS_LABEL, QuotePublicView, QuoteStatus } from "@el-tesoro/shared";
import { Badge, Button, LinkButton, Toast } from "@/components/ui";
import { acceptPublicQuote, fetchPublicQuote, publicQuotePdfUrl } from "@/services/quotesApi";
import { ApiError } from "@/services/api";
import { formatCurrency } from "@/lib/format";
import styles from "./page.module.css";

// Módulo 10 — página pública de consulta: el cliente ve estado, vigencia y
// detalle de su cotización sin cuenta, con el token del enlace del correo.

const BADGE: Record<QuoteStatus, "neutral" | "gold" | "navy" | "success" | "danger"> = {
  recibida: "neutral",
  en_revision: "neutral",
  cotizada: "gold",
  aceptada: "gold",
  pago_pendiente: "gold",
  pagada: "navy",
  despachada: "navy",
  cerrada: "success",
  vencida: "danger",
  rechazada: "danger",
};

const ORDER_STATUS_LABEL: Record<string, string> = {
  pagado: "Pagado — en cola de preparación",
  en_preparacion: "En preparación",
  enviado: "Enviado",
  entregado: "Entregado",
  cancelado: "Cancelado",
};

function fecha(iso: string): string {
  return new Date(iso).toLocaleDateString("es-GT", { day: "numeric", month: "long", year: "numeric" });
}

function mensajeEstado(q: QuotePublicView): string {
  switch (q.estado) {
    case "recibida":
    case "en_revision":
      return "Recibimos tu solicitud. Nuestro equipo está revisando precios y el costo de envío; te enviaremos la cotización formal por correo.";
    case "cotizada":
      return `Tu cotización está lista. Es válida hasta el ${q.vigenteHasta ? fecha(q.vigenteHasta) : "—"}. Acéptala y realiza el pago para que preparemos tu pedido.`;
    case "aceptada":
    case "pago_pendiente":
      return `¡Gracias por aceptar! Realiza el pago antes del ${q.vigenteHasta ? fecha(q.vigenteHasta) : "—"} y envíanos tu comprobante; confirmaremos tu pedido en cuanto lo recibamos.`;
    case "pagada":
      return "Recibimos tu pago. Tu pedido está en preparación.";
    case "despachada":
      return "Tu pedido va en camino.";
    case "cerrada":
      return "Tu pedido fue entregado. ¡Gracias por tu compra!";
    case "vencida":
      return "Esta cotización venció sin pago. Si aún te interesa, contáctanos y la reactivamos o te preparamos una nueva.";
    case "rechazada":
      return "Esta cotización fue cancelada. Si tienes dudas, contáctanos.";
  }
}

export function PublicQuoteView({ numero }: { numero: string }) {
  const searchParams = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const esNueva = searchParams.get("nueva") === "1";

  const [quote, setQuote] = useState<QuotePublicView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [aceptadaAhora, setAceptadaAhora] = useState(false);

  useEffect(() => {
    if (!token) {
      Promise.resolve().then(() => setError("El enlace está incompleto. Ábrelo desde el correo que te enviamos."));
      return;
    }
    fetchPublicQuote(numero, token)
      .then(({ quote: q }) => setQuote(q))
      .catch((err) => setError(err instanceof ApiError ? err.message : "No pudimos cargar tu cotización."));
  }, [numero, token]);

  async function handleAccept() {
    setAccepting(true);
    setError(null);
    try {
      const { quote: q } = await acceptPublicQuote(numero, token);
      setQuote(q);
      setAceptadaAhora(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No pudimos aceptar la cotización.");
    } finally {
      setAccepting(false);
    }
  }

  if (error && !quote) {
    return (
      <main className={styles.main}>
        <Toast variant="error" message={error} />
        <LinkButton href="/" variant="outline" size="md">
          Volver al catálogo
        </LinkButton>
      </main>
    );
  }
  if (!quote) {
    return (
      <main className={styles.main}>
        <p>Cargando tu cotización…</p>
      </main>
    );
  }

  const porPagar = ["cotizada", "aceptada", "pago_pendiente"].includes(quote.estado);
  const enviada = Boolean(quote.enviadaEn) && quote.costoEnvio !== null && !["recibida", "en_revision", "rechazada"].includes(quote.estado);

  return (
    <main className={styles.main}>
      {esNueva && quote.estado === "recibida" && (
        <Toast variant="success" message={`¡Solicitud enviada! Tu número de cotización es ${quote.numero}. Te enviamos un correo de confirmación.`} />
      )}
      {aceptadaAhora && <Toast variant="success" message="¡Cotización aceptada! Te esperamos con tu pago." />}
      {error && <Toast variant="error" message={error} />}

      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>Cotización</p>
          <h1 className={styles.title}>{quote.numero}</h1>
        </div>
        <Badge variant={BADGE[quote.estado]}>{QUOTE_STATUS_LABEL[quote.estado]}</Badge>
      </header>

      <section className={styles.notice}>
        <p>{mensajeEstado(quote)}</p>
        {quote.vigenteHasta && porPagar && (
          <p className={styles.meta}>
            Vigencia: {quote.vigenciaDias} días — hasta el <strong>{fecha(quote.vigenteHasta)}</strong>
          </p>
        )}
        <div className={styles.actions}>
          {quote.puedeAceptar && (
            <Button onClick={handleAccept} disabled={accepting}>
              {accepting ? "Aceptando…" : "Aceptar cotización"}
            </Button>
          )}
          {porPagar && quote.linkPagoUrl && (
            <a className={styles.payLink} href={quote.linkPagoUrl} target="_blank" rel="noopener noreferrer">
              Pagar con tarjeta
            </a>
          )}
          {enviada && (
            <a className={styles.pdfLink} href={publicQuotePdfUrl(quote.numero, token)} target="_blank" rel="noopener">
              Descargar PDF
            </a>
          )}
        </div>
      </section>

      {quote.pedido && (
        <section className={styles.card}>
          <h2 className={styles.cardTitle}>Tu pedido {quote.pedido.numero}</h2>
          <p>Estado: {ORDER_STATUS_LABEL[quote.pedido.estado] ?? quote.pedido.estado}</p>
          {quote.pedido.guiaEnvio && <p>Número de guía: {quote.pedido.guiaEnvio}</p>}
        </section>
      )}

      <section className={styles.card}>
        <h2 className={styles.cardTitle}>Detalle</h2>
        <ul className={styles.items}>
          {quote.items.map((item) => (
            <li key={item.id} className={styles.item}>
              <span>
                {item.nombreProducto} × {item.cantidad}
                {item.precioUnitario !== item.precioCatalogo && (
                  <span className={styles.discount}>
                    {" "}
                    — precio especial {formatCurrency(item.precioUnitario)} <s>{formatCurrency(item.precioCatalogo)}</s>
                  </span>
                )}
              </span>
              <span>{formatCurrency(item.subtotal)}</span>
            </li>
          ))}
        </ul>
        <div className={styles.row}>
          <span>Subtotal</span>
          <span>{formatCurrency(quote.subtotal)}</span>
        </div>
        <div className={styles.row}>
          <span>{quote.recogerEnTienda ? "Envío (recoges en tienda)" : "Envío"}</span>
          <span>{quote.costoEnvio === null ? "Por definir" : formatCurrency(quote.costoEnvio)}</span>
        </div>
        <div className={styles.totalRow}>
          <span>Total (IVA incluido)</span>
          <span className={styles.totalValue}>{formatCurrency(quote.total)}</span>
        </div>
        <p className={styles.meta}>
          {quote.recogerEnTienda || !quote.direccionEntrega
            ? "Entrega: recoges en tienda."
            : `Entrega en ${quote.direccionEntrega.direccion}, ${quote.direccionEntrega.municipio}, ${quote.direccionEntrega.departamento}.`}
        </p>
      </section>

      {porPagar && quote.cuentasBancarias.length > 0 && (
        <section className={styles.card}>
          <h2 className={styles.cardTitle}>Datos para transferencia o depósito</h2>
          <ul className={styles.accounts}>
            {quote.cuentasBancarias.map((c) => (
              <li key={`${c.banco}-${c.numeroCuenta}`}>
                <strong>{c.banco}</strong> — {c.tipoCuenta} No. {c.numeroCuenta}
                <br />A nombre de: {c.nombreCuenta}
              </li>
            ))}
          </ul>
          <p className={styles.meta}>Indica el número {quote.numero} en la descripción de tu pago.</p>
          {quote.instruccionesPago && <p className={styles.meta}>{quote.instruccionesPago}</p>}
        </section>
      )}

      <p className={styles.meta}>Guarda este enlace: es la forma de volver a consultar tu cotización sin crear una cuenta.</p>
    </main>
  );
}
