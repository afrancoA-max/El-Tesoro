"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import Script from "next/script";
import { useRouter } from "next/navigation";
import { DEPARTAMENTOS_GT, normalizeTelefonoGt } from "@el-tesoro/shared";
import { Button, Card, Input, LinkButton, Textarea, Toast } from "@/components/ui";
import { EmptyState } from "@/components/catalog/EmptyState";
import { useCart } from "@/context/CartContext";
import { useUser } from "@/context/UserContext";
import { createQuote } from "@/services/quotesApi";
import { ApiError } from "@/services/api";
import { formatCurrency } from "@/lib/format";
import { trackEvent } from "@/lib/analytics";
import formStyles from "@/components/account/Form.module.css";
import styles from "../../checkout/page.module.css";

// Módulo 10 — "Solicitar cotización" (reemplaza "Proceder al pago" mientras
// el pago en línea esté apagado). Invitado permitido. No hay selector de
// envío: el personal lo determina y lo agrega a la cotización.

const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

interface TurnstileApi {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export function QuoteRequestView() {
  const router = useRouter();
  const { cart, status: cartStatus, refresh: refreshCart } = useCart();
  const { user } = useUser();

  const [nombre, setNombre] = useState("");
  const [empresa, setEmpresa] = useState("");
  const [nit, setNit] = useState("");
  const [telefono, setTelefono] = useState("");
  const [email, setEmail] = useState("");
  const [recogerEnTienda, setRecogerEnTienda] = useState(false);
  const [departamento, setDepartamento] = useState("");
  const [municipio, setMunicipio] = useState("");
  const [direccion, setDireccion] = useState("");
  const [referencia, setReferencia] = useState("");
  const [comentarios, setComentarios] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Precarga con los datos de la cuenta (sin pisar lo que ya escribió).
  useEffect(() => {
    if (!user) return;
    Promise.resolve().then(() => {
      setNombre((prev) => prev || user.nombre || "");
      setEmail((prev) => prev || user.email || "");
      setTelefono((prev) => prev || user.telefono || "");
      setNit((prev) => prev || (user.nit && user.nit !== "CF" ? user.nit : ""));
    });
  }, [user]);

  const municipios = useMemo(() => DEPARTAMENTOS_GT.find((d) => d.nombre === departamento)?.municipios ?? [], [departamento]);

  // Cloudflare Turnstile (captcha invisible): solo si hay site key.
  const turnstileRef = useRef<HTMLDivElement>(null);
  const turnstileWidgetId = useRef<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | undefined>(undefined);
  const [turnstileReady, setTurnstileReady] = useState(false);
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !turnstileReady || !turnstileRef.current || !window.turnstile || turnstileWidgetId.current) return;
    turnstileWidgetId.current = window.turnstile.render(turnstileRef.current, {
      sitekey: TURNSTILE_SITE_KEY,
      appearance: "interaction-only",
      callback: (token: string) => setTurnstileToken(token),
      "expired-callback": () => setTurnstileToken(undefined),
    });
  }, [turnstileReady]);

  if (cartStatus === "ready" && cart.items.length === 0) {
    return (
      <main className={styles.main}>
        <EmptyState
          title="Tu carrito está vacío"
          description="Agrega los productos que quieres cotizar y vuelve aquí."
          action={
            <LinkButton href="/" variant="outline" size="sm">
              Ver catálogo
            </LinkButton>
          }
        />
      </main>
    );
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError("Estamos verificando el formulario, intenta de nuevo en un segundo.");
      return;
    }
    setSubmitting(true);
    try {
      const { quote } = await createQuote({
        contacto: {
          nombre: nombre.trim(),
          empresa: empresa.trim() || undefined,
          nit: nit.trim() || undefined,
          telefono: normalizeTelefonoGt(telefono),
          email: email.trim(),
        },
        recogerEnTienda,
        entrega: recogerEnTienda
          ? undefined
          : { departamento, municipio, direccion: direccion.trim(), referencia: referencia.trim() || undefined },
        comentarios: comentarios.trim() || undefined,
        turnstileToken,
      });
      trackEvent("generate_lead", { currency: "GTQ", value: Number(cart.subtotal), lead_source: "cotizacion", quote_id: quote.numero });
      await refreshCart();
      router.push(`/cotizacion/${encodeURIComponent(quote.numero)}?token=${encodeURIComponent(quote.accessToken)}&nueva=1`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No pudimos enviar tu solicitud. Intenta de nuevo.");
      setSubmitting(false);
      if (turnstileWidgetId.current) {
        window.turnstile?.reset(turnstileWidgetId.current);
        setTurnstileToken(undefined);
      }
    }
  }

  return (
    <main className={styles.main}>
      {TURNSTILE_SITE_KEY && (
        <Script
          src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
          strategy="afterInteractive"
          onReady={() => setTurnstileReady(true)}
        />
      )}
      <h1 className={styles.title}>Solicitar cotización</h1>

      <div className={styles.layout}>
        <form className={styles.content} onSubmit={handleSubmit} noValidate={false}>
          <Card className={styles.card}>
            <h2 className={styles.cardTitle}>Tus datos</h2>
            <div className={formStyles.row}>
              <Input label="Nombre completo" required autoComplete="name" value={nombre} onChange={(e) => setNombre(e.target.value)} />
              <Input label="Empresa (opcional)" autoComplete="organization" value={empresa} onChange={(e) => setEmpresa(e.target.value)} />
            </div>
            <div className={formStyles.row}>
              <Input
                label="Teléfono / WhatsApp"
                type="tel"
                placeholder="5512-3456"
                required
                autoComplete="tel"
                value={telefono}
                onChange={(e) => setTelefono(e.target.value)}
              />
              <Input label="Correo" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <Input
              label="NIT (opcional)"
              placeholder="Déjalo vacío para facturar como CF"
              value={nit}
              onChange={(e) => setNit(e.target.value)}
            />
          </Card>

          <Card className={styles.card}>
            <h2 className={styles.cardTitle}>Entrega</h2>
            <label className={formStyles.checkboxRow}>
              <input type="checkbox" checked={recogerEnTienda} onChange={(e) => setRecogerEnTienda(e.target.checked)} />
              Recogeré en tienda
            </label>
            {!recogerEnTienda && (
              <div className={formStyles.form}>
                <div className={formStyles.row}>
                  <div className={formStyles.form}>
                    <label className={styles.selectLabel} htmlFor="cotizacion-departamento">
                      Departamento
                    </label>
                    <select
                      id="cotizacion-departamento"
                      required
                      className={styles.select}
                      value={departamento}
                      onChange={(e) => {
                        setDepartamento(e.target.value);
                        setMunicipio("");
                      }}
                    >
                      <option value="" disabled>
                        Selecciona un departamento
                      </option>
                      {DEPARTAMENTOS_GT.map((d) => (
                        <option key={d.nombre} value={d.nombre}>
                          {d.nombre}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className={formStyles.form}>
                    <label className={styles.selectLabel} htmlFor="cotizacion-municipio">
                      Municipio
                    </label>
                    <select
                      id="cotizacion-municipio"
                      required
                      disabled={!departamento}
                      className={styles.select}
                      value={municipio}
                      onChange={(e) => setMunicipio(e.target.value)}
                    >
                      <option value="" disabled>
                        {departamento ? "Selecciona un municipio" : "Elige un departamento primero"}
                      </option>
                      {municipios.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <Input label="Dirección de entrega" required autoComplete="street-address" value={direccion} onChange={(e) => setDireccion(e.target.value)} />
                <Input label="Referencia (opcional)" value={referencia} onChange={(e) => setReferencia(e.target.value)} />
              </div>
            )}
            <p className={styles.note}>
              No cobramos el envío en el sitio: nuestro equipo calcula el costo según tu ubicación y lo incluye en la cotización.
            </p>
          </Card>

          <Card className={styles.card}>
            <Textarea
              label="Comentarios (opcional)"
              rows={3}
              maxLength={1000}
              placeholder="Cantidades especiales, horario de entrega, datos de factura…"
              value={comentarios}
              onChange={(e) => setComentarios(e.target.value)}
            />
            <div ref={turnstileRef} />
            <Toast
              variant="info"
              message="Al enviar, te mandamos un correo de confirmación. Te enviaremos la cotización formal con el envío incluido; solicitarla no aparta los productos."
            />
          </Card>

          {error && <Toast variant="error" message={error} />}

          <div className={formStyles.actions}>
            <LinkButton href="/carrito" variant="outline" size="md">
              Volver al carrito
            </LinkButton>
            <Button type="submit" disabled={submitting || cartStatus !== "ready"}>
              {submitting ? "Enviando…" : "Enviar solicitud de cotización"}
            </Button>
          </div>
        </form>

        <aside className={styles.summary}>
          <h2 className={styles.summaryTitle}>Productos a cotizar</h2>
          <ul className={styles.summaryItems}>
            {cart.items.map((item) => (
              <li key={item.id} className={styles.summaryItem}>
                <span>
                  {item.nombre} × {item.cantidad}
                </span>
                <span>{formatCurrency(item.subtotal)}</span>
              </li>
            ))}
          </ul>
          <div className={styles.totalRow}>
            <span>Subtotal</span>
            <span className={styles.totalValue}>{formatCurrency(cart.subtotal)}</span>
          </div>
          <p className={styles.summaryNote}>Precios con IVA incluido. Envío por cotizar.</p>
        </aside>
      </div>
    </main>
  );
}
