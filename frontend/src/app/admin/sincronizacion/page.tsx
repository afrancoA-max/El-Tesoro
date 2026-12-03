"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MOTIVO_PENDIENTE_ETIQUETAS, type MotivoPendiente, type SyncRunView, type SyncStatusView } from "@el-tesoro/shared";
import { Badge, Button, Input, Modal, Toast } from "@/components/ui";
import type { BadgeVariant } from "@/components/ui";
import { ApiError } from "@/services/api";
import * as adminApi from "@/services/adminApi";
import { useAdminPermissions } from "../AdminShell";
import shared from "../shared.module.css";

const ESTADO_LABEL: Record<SyncRunView["estado"], string> = {
  en_curso: "En curso",
  completada: "Completada",
  abortada: "No aplicada",
  fallida: "Falló",
};
const ESTADO_BADGE: Record<SyncRunView["estado"], BadgeVariant> = {
  en_curso: "navy",
  completada: "success",
  abortada: "gold",
  fallida: "danger",
};
const ORIGEN_LABEL: Record<SyncRunView["origen"], string> = { programada: "Programada", manual: "Manual", cli: "Línea de comandos" };

const RESUMEN_LABEL: Record<string, string> = {
  productosDescargados: "Productos descargados del ERP",
  inactivosErpIgnorados: "Inactivos del ERP (no se crean)",
  excelAdoptados: "Productos del Excel emparejados",
  adoptadosAplicados: "Productos del Excel adoptados",
  publicadosAntes: "Publicados antes",
  publicadosDespues: "Publicados después",
  publicadosEstimados: "Publicados (estimado)",
  porDespublicar: "Se despublicarían",
  categoriasCreadas: "Categorías creadas",
  categoriasAdoptadas: "Categorías existentes enlazadas",
  categoriasRenombradas: "Categorías renombradas",
  imagenesSubidas: "Fotos copiadas al bucket",
  existenciasActualizadas: "Existencias actualizadas",
  sinProductoEnTienda: "Existencias de productos que no están en la tienda",
  ajustadosPorVentasWeb: "Existencias ajustadas por ventas web recientes",
  descargados: "Registros descargados",
  solicitudesApi: "Solicitudes al API",
  paginas: "Páginas descargadas",
  filasCatalogo: "Filas de /catalogs",
  duracionSegundos: "Duración (s)",
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("es-GT", { dateStyle: "medium", timeStyle: "short" });
}

function RunReport({ run }: { run: SyncRunView }) {
  const pendientes = Object.entries(run.pendientesPorMotivo).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  const resumen = Object.entries(run.resumen).filter(([k]) => k !== "conteosEstimados" && k !== "sinImagenes");

  return (
    <div className={shared.section}>
      <h2 className={shared.sectionTitle}>
        {run.tipo === "catalogo" ? "Última corrida del catálogo" : "Última corrida de existencias"}{" "}
        <Badge variant={ESTADO_BADGE[run.estado]}>{ESTADO_LABEL[run.estado]}</Badge>{" "}
        {run.dryRun && <Badge variant="neutral">Vista previa: no se aplicó nada</Badge>}{" "}
        {!run.dryRun && run.resumen.conteosEstimados && <Badge variant="neutral">Conteos estimados: no se aplicó nada</Badge>}{" "}
        {run.forzada && <Badge variant="gold">Autorizada a mano</Badge>}
      </h2>
      <p style={{ color: "var(--color-text-secondary)", marginBottom: "1rem" }}>
        {ORIGEN_LABEL[run.origen]}
        {run.iniciadaPor ? ` por ${run.iniciadaPor}` : ""} · {formatDate(run.iniciadaEn)} → {formatDate(run.terminadaEn)} · Descarga{" "}
        {run.descargaCompleta ? "completa" : "incompleta"}
      </p>

      {run.alertas.map((a, i) => (
        <Toast key={i} variant="error" message={a} />
      ))}

      <div className={shared.statGrid}>
        {[
          ["Creados", run.creados],
          ["Actualizados", run.actualizados],
          ["Sin cambios", run.sinCambios],
          ["Desactivados", run.desactivados],
          ["Pasaron a borrador", run.despublicados],
          ["Errores", run.errores.length],
        ].map(([label, value]) => (
          <div key={label} className={shared.statCard}>
            <div className={shared.statLabel}>{label}</div>
            <div className={shared.statValue}>{value}</div>
          </div>
        ))}
      </div>

      {pendientes.length > 0 && (
        <>
          <h3 className={shared.sectionTitle} style={{ marginTop: "1.5rem" }}>
            Pendientes de completar
          </h3>
          <div className={shared.tableWrap}>
            <table className={shared.table}>
              <thead>
                <tr>
                  <th>Motivo</th>
                  <th>Productos</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pendientes.map(([motivo, total]) => (
                  <tr key={motivo}>
                    <td>{MOTIVO_PENDIENTE_ETIQUETAS[motivo as MotivoPendiente] ?? motivo}</td>
                    <td>{total}</td>
                    <td>
                      <Link className={shared.rowLink} href={`/admin/productos?pendiente=${motivo}`}>
                        Ver productos
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {resumen.length > 0 && (
        <div className={shared.tableWrap} style={{ marginTop: "1.5rem" }}>
          <table className={shared.table}>
            <tbody>
              {resumen.map(([k, v]) => (
                <tr key={k}>
                  <th scope="row">{RESUMEN_LABEL[k] ?? k}</th>
                  <td>{String(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {run.errores.length > 0 && (
        <>
          <h3 className={shared.sectionTitle} style={{ marginTop: "1.5rem" }}>
            Errores ({run.errores.length})
          </h3>
          <div className={shared.tableWrap}>
            <table className={shared.table}>
              <thead>
                <tr>
                  <th>Referencia</th>
                  <th>Detalle</th>
                </tr>
              </thead>
              <tbody>
                {run.errores.slice(0, 100).map((e, i) => (
                  <tr key={i}>
                    <td>{e.ref}</td>
                    <td>{e.mensaje}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export default function AdminSyncPage() {
  const permissions = useAdminPermissions();
  const canSync = permissions.includes("catalog:sync");
  const canEditMinimum = permissions.includes("catalog:write");

  const [status, setStatus] = useState<SyncStatusView | null>(null);
  const [history, setHistory] = useState<SyncRunView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmForce, setConfirmForce] = useState(false);
  const [minimo, setMinimo] = useState<string>("");
  const [savingMinimo, setSavingMinimo] = useState(false);
  const [precioTemporal, setPrecioTemporalInput] = useState<string>("");
  const [savingTemporal, setSavingTemporal] = useState(false);
  const [savingOcultar, setSavingOcultar] = useState(false);

  // Cambiar `reloadKey` vuelve a pedir estado + historial.
  const [reloadKey, setReloadKey] = useState(0);
  const reload = () => setReloadKey((k) => k + 1);

  useEffect(() => {
    let cancelled = false;
    Promise.all([adminApi.getSyncStatus(), adminApi.listSyncRuns({ limit: 15 })])
      .then(([s, h]) => {
        if (cancelled) return;
        setStatus(s);
        setHistory(h);
        setPrecioTemporalInput((prev) => (prev === "" && s.precioTemporal ? s.precioTemporal : prev));
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "No se pudo cargar el estado de la sincronización.");
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    adminApi
      .getDefaultSaleMinimum()
      .then((r) => setMinimo(String(r.valor)))
      .catch(() => undefined);
  }, []);

  // Mientras haya una corrida en curso, refrescar cada 5 s.
  const hayEnCurso = Boolean(status?.enCurso);
  useEffect(() => {
    if (!hayEnCurso) return;
    const timer = setInterval(() => setReloadKey((k) => k + 1), 5000);
    return () => clearInterval(timer);
  }, [hayEnCurso]);

  async function trigger(input: { tipo: "catalogo" | "existencias"; dryRun?: boolean; forzar?: boolean }) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await adminApi.triggerSync(input);
      setInfo(
        input.tipo === "existencias"
          ? "Existencias sincronizadas."
          : input.dryRun
            ? "Vista previa iniciada: no se aplicará ningún cambio."
            : "Sincronización iniciada. Puede tardar varios minutos; esta página se actualiza sola.",
      );
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo iniciar la sincronización.");
    } finally {
      setBusy(false);
      setConfirmForce(false);
    }
  }

  async function savePrecioTemporal(valor: number | null) {
    if (valor !== null && !(valor > 0)) {
      setError("El precio temporal debe ser un monto mayor a 0.");
      return;
    }
    setSavingTemporal(true);
    setError(null);
    try {
      const r = await adminApi.setPrecioTemporal(valor);
      setInfo(
        r.valor
          ? `Precio temporal Q${r.valor} guardado. Se aplica en la próxima sincronización del catálogo.`
          : "Precio temporal apagado. En la próxima sincronización esos productos vuelven a borrador.",
      );
      if (!r.valor) setPrecioTemporalInput("");
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo guardar el precio temporal.");
    } finally {
      setSavingTemporal(false);
    }
  }

  async function saveOcultarSinExistencia(valor: boolean) {
    setSavingOcultar(true);
    setError(null);
    try {
      const r = await adminApi.setOcultarSinExistencia(valor);
      setInfo(r.valor ? "Listo: la tienda ya no muestra los productos sin existencia." : "Listo: la tienda vuelve a mostrar los productos sin existencia (como agotados).");
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo guardar el ajuste.");
    } finally {
      setSavingOcultar(false);
    }
  }

  async function saveMinimo() {
    const valor = Number(minimo);
    if (!Number.isInteger(valor) || valor < 1) {
      setError("La venta mínima debe ser un número entero mayor o igual a 1.");
      return;
    }
    setSavingMinimo(true);
    setError(null);
    try {
      await adminApi.setDefaultSaleMinimum(valor);
      setInfo("Venta mínima por defecto guardada.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo guardar la venta mínima.");
    } finally {
      setSavingMinimo(false);
    }
  }

  const last = status?.ultimaCatalogo ?? null;
  const frenada = last?.estado === "abortada" && last.descargaCompleta && !last.dryRun;
  const enCurso = Boolean(status?.enCurso);

  return (
    <div>
      <div className={shared.header}>
        <h1 className={shared.title}>Sincronización con el ERP</h1>
      </div>

      <div className={shared.section}>
        <p style={{ marginBottom: "1rem", color: "var(--color-text-secondary)" }}>
          El catálogo (productos, categorías, precios y fotos) se sincroniza solo una vez al día y las existencias cada 10 minutos. Un producto
          se publica solo si está activo en el ERP, tiene precio, unidad de venta válida y al menos una foto; si no, queda en borrador con sus
          pendientes. Si una corrida fuera a despublicar más del 10% del catálogo, no se aplica y queda la alerta aquí.
        </p>
        {enCurso && status?.enCurso && (
          <Toast
            variant="info"
            message={`Hay una sincronización de ${status.enCurso.tipo === "catalogo" ? "catálogo" : "existencias"} en curso desde ${formatDate(status.enCurso.iniciadaEn)}.`}
          />
        )}
        {canSync ? (
          <div className={shared.actions}>
            <Button onClick={() => trigger({ tipo: "catalogo" })} disabled={busy || enCurso}>
              Sincronizar ahora
            </Button>
            <Button variant="outline" onClick={() => trigger({ tipo: "catalogo", dryRun: true })} disabled={busy || enCurso}>
              Vista previa
            </Button>
            <Button variant="secondary" onClick={() => trigger({ tipo: "existencias" })} disabled={busy || enCurso}>
              Actualizar existencias
            </Button>
            {frenada && (
              <Button variant="danger" onClick={() => setConfirmForce(true)} disabled={busy || enCurso}>
                Aplicar de todos modos
              </Button>
            )}
          </div>
        ) : (
          <p className={shared.empty}>Tu rol puede ver el reporte, pero no iniciar sincronizaciones.</p>
        )}
      </div>

      {error && <Toast variant="error" message={error} />}
      {info && <Toast variant="success" message={info} />}
      {status?.precioTemporal && (
        <Toast
          variant="error"
          message={`Precio temporal ACTIVO: los productos que el ERP trae sin precio se venden a Q${status.precioTemporal}. Es provisional: apágalo cuando el ERP tenga precios reales.`}
        />
      )}

      {last && <RunReport run={last} />}
      {status?.ultimaExistencias && <RunReport run={status.ultimaExistencias} />}
      {status && !last && !status.ultimaExistencias && <p className={shared.empty}>Todavía no hay ninguna sincronización.</p>}

      {canSync && (
        <div className={shared.section}>
          <h2 className={shared.sectionTitle}>Precio temporal para productos sin precio</h2>
          <p style={{ marginBottom: "1rem", color: "var(--color-text-secondary)" }}>
            Provisional para pruebas: si el ERP trae un producto con precio 0, se publica con este precio (queda como pendiente &quot;Precio
            temporal&quot;). Vacío o apagado = esos productos quedan en borrador. Se aplica en la siguiente sincronización del catálogo.
          </p>
          <div className={shared.formRow}>
            <Input label="Precio (Q)" type="number" min={1} step="0.01" value={precioTemporal} onChange={(e) => setPrecioTemporalInput(e.target.value)} />
          </div>
          <div className={shared.actions}>
            <Button size="sm" onClick={() => savePrecioTemporal(Number(precioTemporal))} disabled={savingTemporal}>
              Guardar
            </Button>
            {status?.precioTemporal && (
              <Button size="sm" variant="outline" onClick={() => savePrecioTemporal(null)} disabled={savingTemporal}>
                Apagar
              </Button>
            )}
          </div>
        </div>
      )}

      {status && (
        <div className={shared.section}>
          <h2 className={shared.sectionTitle}>Productos sin existencia</h2>
          <p style={{ marginBottom: "1rem", color: "var(--color-text-secondary)" }}>
            {status.ocultarSinExistencia
              ? "La tienda OCULTA los productos sin existencia: no salen en listados, búsqueda ni ficha. Siguen activos aquí en el panel y vuelven a aparecer solos cuando reciben existencia."
              : "La tienda muestra los productos sin existencia como \"Agotado\"."}
          </p>
          {canEditMinimum && (
            <div className={shared.actions}>
              <Button
                size="sm"
                variant={status.ocultarSinExistencia ? "outline" : "primary"}
                onClick={() => saveOcultarSinExistencia(!status.ocultarSinExistencia)}
                disabled={savingOcultar}
              >
                {status.ocultarSinExistencia ? "Mostrarlos como agotados" : "Ocultarlos de la tienda"}
              </Button>
            </div>
          )}
        </div>
      )}

      <div className={shared.section}>
        <h2 className={shared.sectionTitle}>Venta mínima por defecto</h2>
        <p style={{ marginBottom: "1rem", color: "var(--color-text-secondary)" }}>
          El ERP no define venta mínima. Este valor aplica a todos los productos que no tengan una propia (se edita en la ficha de cada
          producto). El carrito no deja comprar menos.
        </p>
        <div className={shared.formRow}>
          <Input label="Unidades" type="number" min={1} value={minimo} onChange={(e) => setMinimo(e.target.value)} disabled={!canEditMinimum} />
        </div>
        {canEditMinimum && (
          <div className={shared.actions}>
            <Button size="sm" onClick={saveMinimo} disabled={savingMinimo}>
              Guardar
            </Button>
          </div>
        )}
      </div>

      {history.length > 0 && (
        <div className={shared.section}>
          <h2 className={shared.sectionTitle}>Historial</h2>
          <div className={shared.tableWrap}>
            <table className={shared.table}>
              <thead>
                <tr>
                  <th>Inicio</th>
                  <th>Tipo</th>
                  <th>Origen</th>
                  <th>Estado</th>
                  <th>Creados</th>
                  <th>Actualizados</th>
                  <th>Sin cambios</th>
                  <th>Desactivados</th>
                  <th>Errores</th>
                </tr>
              </thead>
              <tbody>
                {history.map((r) => (
                  <tr key={r.id}>
                    <td>{formatDate(r.iniciadaEn)}</td>
                    <td>
                      {r.tipo === "catalogo" ? "Catálogo" : "Existencias"}
                      {r.dryRun ? " (vista previa)" : ""}
                    </td>
                    <td>{ORIGEN_LABEL[r.origen]}</td>
                    <td>
                      <Badge variant={ESTADO_BADGE[r.estado]}>{ESTADO_LABEL[r.estado]}</Badge>
                    </td>
                    <td>{r.creados}</td>
                    <td>{r.actualizados}</td>
                    <td>{r.sinCambios}</td>
                    <td>{r.desactivados + r.despublicados}</td>
                    <td>{r.errores.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal open={confirmForce} onClose={() => setConfirmForce(false)} title="¿Aplicar de todos modos?">
        <p style={{ marginBottom: "1rem" }}>
          La última corrida se detuvo por el freno de seguridad: {last?.alertas.find((a) => a.startsWith("Freno")) ?? "despublicaría muchos productos."}
        </p>
        <p style={{ marginBottom: "1rem" }}>
          Si es lo esperado (por ejemplo, la primera carga desde el ERP), puedes autorizarla. Revisa primero la vista previa: los productos
          despublicados no se borran, quedan en borrador o descontinuados.
        </p>
        <div className={shared.actions}>
          <Button variant="danger" onClick={() => trigger({ tipo: "catalogo", forzar: true })} disabled={busy}>
            Sí, aplicar
          </Button>
          <Button variant="outline" onClick={() => setConfirmForce(false)}>
            Cancelar
          </Button>
        </div>
      </Modal>
    </div>
  );
}
