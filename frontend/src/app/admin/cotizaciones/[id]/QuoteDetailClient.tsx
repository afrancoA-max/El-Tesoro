"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  QUOTE_EDITABLE_STATUSES,
  QUOTE_PAYABLE_STATUSES,
  QUOTE_PAYMENT_METHOD_LABEL,
  QUOTE_STATUS_LABEL,
  type AdminQuoteDetailView,
  type QuotePaymentMethod,
} from "@el-tesoro/shared";
import { Badge, Button, Input, Modal, Select, Skeleton, Textarea, Toast } from "@/components/ui";
import { formatCurrency } from "@/lib/format";
import { ApiError } from "@/services/api";
import * as adminApi from "@/services/adminApi";
import { useAdminPermissions } from "../../AdminShell";
import { formatDateTime, QUOTE_BADGE } from "../quoteUi";
import shared from "../../shared.module.css";
import styles from "./detail.module.css";

// Módulo 10 — detalle y gestión de una cotización: edición de líneas,
// precios y envío; envío por correo con PDF; cambios de estado; link de
// pago; registro MANUAL del pago con doble confirmación (convierte a pedido
// y descuenta stock en ese momento) y bitácora de auditoría.

interface EditableLine {
  key: string;
  id?: string;
  sku: string;
  nombreProducto: string;
  cantidad: string;
  precioUnitario: string;
  precioCatalogo: string | null;
  stockVendible: number | null;
}

function toMoney(value: string): string | null {
  const trimmed = value.trim().replace(",", ".");
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(trimmed)) return null;
  return Number(trimmed).toFixed(2);
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function QuoteDetailClient({ id }: { id: string }) {
  const permissions = useAdminPermissions();
  const canManage = permissions.includes("quotes:manage");
  const canRegisterPayment = permissions.includes("quotes:register_payment");

  const [quote, setQuote] = useState<AdminQuoteDetailView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Edición.
  const [lines, setLines] = useState<EditableLine[]>([]);
  const [costoEnvio, setCostoEnvio] = useState("");
  const [vigenciaDias, setVigenciaDias] = useState("8");
  const [notaEdicion, setNotaEdicion] = useState("");
  const [nuevoSku, setNuevoSku] = useState("");
  const [nuevaCantidad, setNuevaCantidad] = useState("1");
  const [nuevoPrecio, setNuevoPrecio] = useState("");
  const [dirty, setDirty] = useState(false);

  // Acciones.
  const [linkPago, setLinkPago] = useState("");
  const [motivoRechazo, setMotivoRechazo] = useState("");
  const [reactivarDias, setReactivarDias] = useState("8");
  const [reactivarNota, setReactivarNota] = useState("");

  // Pago.
  const [metodo, setMetodo] = useState<QuotePaymentMethod>("transferencia");
  const [referencia, setReferencia] = useState("");
  const [monto, setMonto] = useState("");
  const [fechaPago, setFechaPago] = useState(today());
  const [notaPago, setNotaPago] = useState("");
  const [boleta, setBoleta] = useState<File | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [verificado, setVerificado] = useState(false);

  const hydrate = useCallback((q: AdminQuoteDetailView) => {
    setQuote(q);
    setLines(
      q.items.map((item) => ({
        key: item.id,
        id: item.id,
        sku: item.sku,
        nombreProducto: item.nombreProducto,
        cantidad: String(item.cantidad),
        precioUnitario: item.precioUnitario,
        precioCatalogo: item.precioCatalogo,
        stockVendible: item.stockVendible,
      })),
    );
    setCostoEnvio(q.costoEnvio ?? "");
    setVigenciaDias(String(q.vigenciaDias));
    setLinkPago(q.linkPagoUrl ?? "");
    setNotaEdicion("");
    setDirty(false);
  }, []);

  const load = useCallback(() => {
    adminApi
      .getQuote(id)
      .then(hydrate)
      .catch((err) => setError(err instanceof ApiError ? err.message : "No se pudo cargar la cotización."));
  }, [id, hydrate]);

  useEffect(load, [load]);

  async function run(action: () => Promise<AdminQuoteDetailView>, ok: string) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      hydrate(await action());
      setMessage(ok);
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo completar la acción.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const preview = useMemo(() => {
    let subtotal = 0;
    for (const l of lines) {
      const p = toMoney(l.precioUnitario);
      const c = Number(l.cantidad);
      if (p && Number.isInteger(c)) subtotal += Math.round(Number(p) * 100) * c;
    }
    const envio = toMoney(costoEnvio);
    return { subtotal: (subtotal / 100).toFixed(2), total: ((subtotal + (envio ? Math.round(Number(envio) * 100) : 0)) / 100).toFixed(2) };
  }, [lines, costoEnvio]);

  if (error && !quote) return <Toast variant="error" message={error} />;
  if (!quote) return <Skeleton style={{ height: 300 }} />;

  const editable = canManage && QUOTE_EDITABLE_STATUSES.includes(quote.estado);
  const payable = QUOTE_PAYABLE_STATUSES.includes(quote.estado);
  const sentStates = ["cotizada", "aceptada", "pago_pendiente"].includes(quote.estado);

  function updateLine(key: string, patch: Partial<EditableLine>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setDirty(true);
  }

  function addLine() {
    const precio = toMoney(nuevoPrecio);
    if (!nuevoSku.trim() || !precio || !(Number(nuevaCantidad) >= 1)) {
      setError("Para agregar una línea indica SKU, cantidad y precio unitario.");
      return;
    }
    setLines((prev) => [
      ...prev,
      {
        key: `nuevo-${Date.now()}`,
        sku: nuevoSku.trim(),
        nombreProducto: "(se completa al guardar)",
        cantidad: nuevaCantidad,
        precioUnitario: precio,
        precioCatalogo: null,
        stockVendible: null,
      },
    ]);
    setNuevoSku("");
    setNuevaCantidad("1");
    setNuevoPrecio("");
    setDirty(true);
  }

  async function handleSave() {
    const items: adminApi.UpdateQuoteInput["items"] = [];
    for (const l of lines) {
      const precio = toMoney(l.precioUnitario);
      const cantidad = Number(l.cantidad);
      if (!precio || !Number.isInteger(cantidad) || cantidad < 1) {
        setError(`Revisa cantidad y precio de ${l.sku}.`);
        return;
      }
      items.push(l.id ? { id: l.id, cantidad, precioUnitario: precio } : { sku: l.sku, cantidad, precioUnitario: precio });
    }
    const envio = costoEnvio.trim() === "" ? null : toMoney(costoEnvio);
    if (costoEnvio.trim() !== "" && envio === null) {
      setError("El costo de envío no es un monto válido.");
      return;
    }
    await run(
      () => adminApi.updateQuote(id, { items, costoEnvio: envio, vigenciaDias: Number(vigenciaDias), nota: notaEdicion.trim() || undefined }),
      "Cambios guardados.",
    );
  }

  function openPaymentConfirm() {
    setError(null);
    const m = toMoney(monto);
    if (!referencia.trim() || !m || !fechaPago) {
      setError("Completa método, referencia, monto y fecha del pago.");
      return;
    }
    if (metodo === "deposito" && !boleta) {
      setError("Adjunta la boleta del depósito.");
      return;
    }
    setVerificado(false);
    setConfirmOpen(true);
  }

  async function handleRegisterPayment() {
    const ok = await run(
      () =>
        adminApi.registerQuotePayment(id, {
          metodo,
          referencia: referencia.trim(),
          monto: toMoney(monto)!,
          fechaPago,
          nota: notaPago.trim() || undefined,
          totalConfirmado: quote!.total,
          boleta,
        }),
      "Pago registrado: la cotización se convirtió en pedido y el stock se descontó.",
    );
    setConfirmOpen(false);
    if (ok) {
      setReferencia("");
      setMonto("");
      setNotaPago("");
      setBoleta(null);
    }
  }

  const montoNormalizado = toMoney(monto);
  const montoNoCoincide = montoNormalizado !== null && montoNormalizado !== quote.total;
  const lineasSinStock = quote.items.filter((i) => i.stockVendible !== null && i.stockVendible < i.cantidad);

  return (
    <div>
      <Link href="/admin/cotizaciones" className={shared.backLink}>
        ← Volver a cotizaciones
      </Link>
      <div className={shared.header}>
        <h1 className={shared.title}>Cotización {quote.numero}</h1>
        <Badge variant={QUOTE_BADGE[quote.estado]}>{QUOTE_STATUS_LABEL[quote.estado]}</Badge>
      </div>
      <div className={styles.linkBar}>
        {quote.costoEnvio !== null && (
          <a href={adminApi.quotePdfUrl(id)} target="_blank" rel="noopener">
            Ver PDF
          </a>
        )}
        <button type="button" className={styles.linkButton} onClick={() => navigator.clipboard?.writeText(quote.publicUrl).then(() => setMessage("Enlace público copiado."))}>
          Copiar enlace del cliente
        </button>
        {quote.pedido && <Link href={`/admin/pedidos/${quote.pedido.id}`}>Ver pedido {quote.pedido.numero}</Link>}
      </div>

      {message && <Toast variant="success" message={message} />}
      {error && <Toast variant="error" message={error} />}

      <div className={styles.grid}>
        <div className={shared.section}>
          <h2 className={shared.sectionTitle}>Cliente</h2>
          <p>
            <strong>{quote.contactoNombre}</strong>
            {quote.contactoEmpresa && ` — ${quote.contactoEmpresa}`}
          </p>
          <p>NIT: {quote.contactoNit ?? "CF"}</p>
          <p>
            Tel./WhatsApp: <a href={`https://wa.me/502${quote.contactoTelefono.replace(/\D/g, "")}`}>{quote.contactoTelefono}</a>
          </p>
          <p>
            Correo: <a href={`mailto:${quote.contactoEmail}`}>{quote.contactoEmail}</a>
          </p>
          <p className={styles.muted}>Solicitada el {formatDateTime(quote.createdAt)}</p>
        </div>
        <div className={shared.section}>
          <h2 className={shared.sectionTitle}>Entrega</h2>
          {quote.recogerEnTienda || !quote.direccionEntrega ? (
            <p>Recoge en tienda</p>
          ) : (
            <>
              <p>{quote.direccionEntrega.direccion}</p>
              <p>
                {quote.direccionEntrega.municipio}, {quote.direccionEntrega.departamento}
              </p>
              {quote.direccionEntrega.referencia && <p className={styles.muted}>Ref.: {quote.direccionEntrega.referencia}</p>}
            </>
          )}
          {quote.comentarios && (
            <>
              <h3 className={styles.subTitle}>Comentarios del cliente</h3>
              <p className={styles.comment}>{quote.comentarios}</p>
            </>
          )}
        </div>
      </div>

      <div className={shared.section}>
        <h2 className={shared.sectionTitle}>Productos, precios y envío</h2>
        {lineasSinStock.length > 0 && payable && (
          <Toast
            variant="error"
            message={`Sin stock suficiente hoy: ${lineasSinStock.map((i) => `${i.sku} (pide ${i.cantidad}, hay ${i.stockVendible})`).join("; ")}. El pago no podrá registrarse hasta resolverlo.`}
          />
        )}
        <div className={shared.tableWrap}>
          <table className={shared.table}>
            <thead>
              <tr>
                <th>Producto</th>
                <th>SKU</th>
                <th>Stock</th>
                <th>Cantidad</th>
                <th>Precio unit.</th>
                <th>Subtotal</th>
                {editable && <th />}
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const precio = toMoney(l.precioUnitario);
                const sub = precio && Number.isInteger(Number(l.cantidad)) ? (Math.round(Number(precio) * 100) * Number(l.cantidad)) / 100 : null;
                const sinStock = l.stockVendible !== null && l.stockVendible < Number(l.cantidad);
                return (
                  <tr key={l.key}>
                    <td>
                      {l.nombreProducto}
                      {l.precioCatalogo && precio && l.precioCatalogo !== precio && (
                        <div className={styles.muted}>Lista {formatCurrency(l.precioCatalogo)}</div>
                      )}
                    </td>
                    <td>{l.sku}</td>
                    <td className={sinStock ? styles.danger : undefined}>{l.stockVendible ?? "—"}</td>
                    <td>
                      {editable ? (
                        <input
                          className={styles.cellInput}
                          type="number"
                          min={1}
                          aria-label={`Cantidad de ${l.sku}`}
                          value={l.cantidad}
                          onChange={(e) => updateLine(l.key, { cantidad: e.target.value })}
                        />
                      ) : (
                        l.cantidad
                      )}
                    </td>
                    <td>
                      {editable ? (
                        <input
                          className={styles.cellInput}
                          inputMode="decimal"
                          aria-label={`Precio de ${l.sku}`}
                          value={l.precioUnitario}
                          onChange={(e) => updateLine(l.key, { precioUnitario: e.target.value })}
                        />
                      ) : (
                        formatCurrency(l.precioUnitario)
                      )}
                    </td>
                    <td>{sub === null ? "—" : formatCurrency(sub.toFixed(2))}</td>
                    {editable && (
                      <td>
                        <button
                          type="button"
                          className={styles.linkButton}
                          onClick={() => {
                            setLines((prev) => prev.filter((x) => x.key !== l.key));
                            setDirty(true);
                          }}
                        >
                          Quitar
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {editable && (
          <div className={styles.addRow}>
            <Input label="Agregar por SKU" value={nuevoSku} onChange={(e) => setNuevoSku(e.target.value)} />
            <Input label="Cantidad" type="number" min={1} value={nuevaCantidad} onChange={(e) => setNuevaCantidad(e.target.value)} />
            <Input label="Precio unit." inputMode="decimal" value={nuevoPrecio} onChange={(e) => setNuevoPrecio(e.target.value)} />
            <Button type="button" variant="outline" size="sm" onClick={addLine}>
              Agregar línea
            </Button>
          </div>
        )}

        <div className={styles.totals}>
          <div className={styles.totalsFields}>
            {editable ? (
              <>
                <Input
                  label="Costo de envío (Q)"
                  inputMode="decimal"
                  placeholder="Requerido para enviar (0 si no aplica)"
                  value={costoEnvio}
                  onChange={(e) => {
                    setCostoEnvio(e.target.value);
                    setDirty(true);
                  }}
                />
                <Input
                  label="Vigencia (días)"
                  type="number"
                  min={1}
                  max={90}
                  value={vigenciaDias}
                  onChange={(e) => {
                    setVigenciaDias(e.target.value);
                    setDirty(true);
                  }}
                />
                <Input label="Nota para la bitácora (opcional)" value={notaEdicion} onChange={(e) => setNotaEdicion(e.target.value)} />
              </>
            ) : (
              <p className={styles.muted}>
                Vigencia: {quote.vigenciaDias} días{quote.vigenteHasta ? ` — hasta ${formatDateTime(quote.vigenteHasta)}` : ""}
                {quote.enviadaEn ? ` · enviada ${formatDateTime(quote.enviadaEn)}` : ""}
              </p>
            )}
          </div>
          <dl className={styles.summary}>
            <dt>Subtotal</dt>
            <dd>{formatCurrency(editable ? preview.subtotal : quote.subtotal)}</dd>
            <dt>Envío</dt>
            <dd>{(editable ? costoEnvio.trim() === "" : quote.costoEnvio === null) ? "Sin definir" : formatCurrency(editable ? (toMoney(costoEnvio) ?? "0") : quote.costoEnvio!)}</dd>
            <dt className={styles.totalLabel}>Total</dt>
            <dd className={styles.totalLabel}>{formatCurrency(editable ? preview.total : quote.total)}</dd>
          </dl>
        </div>

        {editable && (
          <div className={shared.actions}>
            <Button onClick={handleSave} disabled={busy || !dirty}>
              Guardar cambios
            </Button>
            <Button
              variant="secondary"
              onClick={() => run(() => adminApi.sendQuote(id), "Cotización enviada al cliente con PDF.")}
              disabled={busy || dirty || quote.costoEnvio === null}
              title={dirty ? "Guarda los cambios antes de enviar" : quote.costoEnvio === null ? "Define el costo de envío" : undefined}
            >
              Enviar cotización por correo
            </Button>
            {quote.estado === "recibida" && (
              <Button variant="outline" onClick={() => run(() => adminApi.changeQuoteStatus(id, "en_revision"), "Cotización en revisión.")} disabled={busy}>
                Tomar en revisión
              </Button>
            )}
          </div>
        )}
      </div>

      {canManage && (sentStates || quote.estado === "vencida" || quote.estado === "rechazada" || editable) && (
        <div className={shared.section}>
          <h2 className={shared.sectionTitle}>Seguimiento</h2>
          {sentStates && (
            <div className={shared.actions} style={{ flexWrap: "wrap", marginBottom: "1rem" }}>
              {quote.estado === "cotizada" && (
                <Button variant="outline" onClick={() => run(() => adminApi.changeQuoteStatus(id, "aceptada", "Aceptada por el cliente (contacto directo)"), "Marcada como aceptada.")} disabled={busy}>
                  Marcar aceptada
                </Button>
              )}
              {(quote.estado === "cotizada" || quote.estado === "aceptada") && (
                <Button variant="outline" onClick={() => run(() => adminApi.changeQuoteStatus(id, "pago_pendiente"), "Marcada con pago pendiente.")} disabled={busy}>
                  Marcar pago pendiente
                </Button>
              )}
              <Button variant="outline" onClick={() => run(() => adminApi.sendQuote(id), "Cotización reenviada.")} disabled={busy}>
                Reenviar correo con PDF
              </Button>
              <Button
                variant="outline"
                onClick={() => run(() => adminApi.changeQuoteStatus(id, "en_revision", "Devuelta a revisión para editar"), "Devuelta a revisión: edita y vuelve a enviarla.")}
                disabled={busy}
              >
                Devolver a revisión
              </Button>
            </div>
          )}

          {(editable || payable) && (
            <div className={styles.inlineForm}>
              <Input label="Link de pago externo (https://…)" value={linkPago} onChange={(e) => setLinkPago(e.target.value)} placeholder="Generado en el portal del banco o pasarela" />
              <Button
                variant="outline"
                size="sm"
                onClick={() => run(() => adminApi.setQuotePaymentLink(id, linkPago.trim() || null), linkPago.trim() ? "Link de pago guardado." : "Link de pago quitado.")}
                disabled={busy || (linkPago.trim() || null) === quote.linkPagoUrl}
              >
                Guardar link
              </Button>
            </div>
          )}

          {quote.estado === "vencida" && (
            <div className={styles.inlineForm}>
              <Input label="Nueva vigencia (días)" type="number" min={1} max={90} value={reactivarDias} onChange={(e) => setReactivarDias(e.target.value)} />
              <Input label="Motivo de la reactivación" value={reactivarNota} onChange={(e) => setReactivarNota(e.target.value)} />
              <Button
                size="sm"
                onClick={() => run(() => adminApi.reactivateQuote(id, Number(reactivarDias), reactivarNota.trim()), "Cotización reactivada.")}
                disabled={busy || reactivarNota.trim().length < 3}
              >
                Reactivar
              </Button>
            </div>
          )}

          {quote.estado !== "rechazada" && !quote.pedido && (
            <div className={styles.inlineForm}>
              <Input label="Motivo de rechazo" value={motivoRechazo} onChange={(e) => setMotivoRechazo(e.target.value)} />
              <Button variant="danger" size="sm" onClick={() => run(() => adminApi.rejectQuote(id, motivoRechazo.trim()), "Cotización rechazada.")} disabled={busy || motivoRechazo.trim().length < 3}>
                Rechazar cotización
              </Button>
            </div>
          )}
          {quote.motivoRechazo && <p className={styles.muted}>Motivo de rechazo: {quote.motivoRechazo}</p>}
        </div>
      )}

      {canRegisterPayment && payable && (
        <div className={shared.section}>
          <h2 className={shared.sectionTitle}>Registrar pago recibido</h2>
          <p className={styles.muted}>
            Registra el pago solo después de verificarlo en el banco. Al confirmar, la cotización pasa a <strong>Pagada</strong>, se crea el pedido y se descuenta el stock en ese momento.
          </p>
          <div className={styles.payGrid}>
            <Select label="Método" value={metodo} onChange={(e) => setMetodo(e.target.value as QuotePaymentMethod)}>
              {(Object.keys(QUOTE_PAYMENT_METHOD_LABEL) as QuotePaymentMethod[]).map((m) => (
                <option key={m} value={m}>
                  {QUOTE_PAYMENT_METHOD_LABEL[m]}
                </option>
              ))}
            </Select>
            <Input label="Referencia / No. de boleta" value={referencia} onChange={(e) => setReferencia(e.target.value)} />
            <Input
              label={`Monto recibido (total: ${formatCurrency(quote.total)})`}
              inputMode="decimal"
              value={monto}
              onChange={(e) => setMonto(e.target.value)}
              errorText={montoNoCoincide ? "No coincide con el total de la cotización." : undefined}
            />
            <Input label="Fecha del pago" type="date" max={today()} value={fechaPago} onChange={(e) => setFechaPago(e.target.value)} />
          </div>
          <div className={styles.payGrid}>
            <label className={styles.fileLabel}>
              Boleta / comprobante {metodo === "deposito" ? "(requerida)" : "(opcional)"}
              <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setBoleta(e.target.files?.[0] ?? null)} />
            </label>
            <Textarea label="Nota (opcional)" rows={2} value={notaPago} onChange={(e) => setNotaPago(e.target.value)} />
          </div>
          <div className={shared.actions}>
            <Button onClick={openPaymentConfirm} disabled={busy || montoNoCoincide}>
              Registrar pago…
            </Button>
          </div>
        </div>
      )}

      <Modal open={confirmOpen} onClose={() => setConfirmOpen(false)} title="Confirmar pago recibido">
        <div className={styles.confirmBody}>
          <p className={styles.confirmQuestion}>
            ¿Confirmas que recibiste <strong>{formatCurrency(toMoney(monto) ?? "0")}</strong> por {QUOTE_PAYMENT_METHOD_LABEL[metodo].toLowerCase()} ref.{" "}
            <strong>{referencia.trim()}</strong> para la cotización {quote.numero}?
          </p>
          <p className={styles.muted}>
            Esta acción no se puede deshacer desde el panel: crea el pedido, descuenta {quote.items.reduce((s, i) => s + i.cantidad, 0)} unidades del inventario y queda en la bitácora a tu nombre.
          </p>
          <label className={styles.checkLine}>
            <input type="checkbox" checked={verificado} onChange={(e) => setVerificado(e.target.checked)} />
            Verifiqué el pago en la cuenta del banco.
          </label>
          <div className={shared.actions}>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={busy}>
              Cancelar
            </Button>
            <Button onClick={handleRegisterPayment} disabled={busy || !verificado}>
              {busy ? "Registrando…" : "Sí, registrar pago"}
            </Button>
          </div>
        </div>
      </Modal>

      {quote.pago && (
        <div className={shared.section}>
          <h2 className={shared.sectionTitle}>Pago registrado</h2>
          <p>
            {QUOTE_PAYMENT_METHOD_LABEL[quote.pago.metodo]} por <strong>{formatCurrency(quote.pago.monto)}</strong>, ref. {quote.pago.referencia}
          </p>
          <p className={styles.muted}>
            Fecha del pago {new Date(quote.pago.fecha).toLocaleDateString("es-GT")} · registrado {formatDateTime(quote.pago.registradoEn)}
          </p>
          {quote.pago.boletas.map((b) => (
            <p key={b.id}>
              <a href={adminApi.quoteAttachmentUrl(id, b.id)} target="_blank" rel="noopener">
                Ver boleta: {b.nombreArchivo}
              </a>
            </p>
          ))}
          <p className={styles.muted}>Factura FEL: se emite por fuera del sistema.</p>
        </div>
      )}

      <div className={shared.section}>
        <h2 className={shared.sectionTitle}>Bitácora</h2>
        <div className={shared.historyList}>
          {quote.bitacora.map((h) => (
            <div key={h.id} className={shared.historyItem}>
              <span>
                {h.estadoNuevo ? (
                  <strong>
                    {h.estadoAnterior ? `${QUOTE_STATUS_LABEL[h.estadoAnterior]} → ` : ""}
                    {QUOTE_STATUS_LABEL[h.estadoNuevo]}
                  </strong>
                ) : (
                  <strong>{h.tipo === "edicion" ? "Edición" : h.tipo === "conversion" ? "Conversión a pedido" : h.tipo === "envio" ? "Envío" : "Nota"}</strong>
                )}
                {h.nota ? ` — ${h.nota}` : ""}
              </span>
              <span>
                {formatDateTime(h.createdAt)} · {h.autor}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
