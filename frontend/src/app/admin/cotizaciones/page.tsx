"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { QUOTE_STATUS_LABEL, QUOTE_STATUSES, type AdminQuoteSummaryView, type QuoteStatus } from "@el-tesoro/shared";
import { Badge, Input, LinkButton, Select, Skeleton, Toast } from "@/components/ui";
import { formatCurrency } from "@/lib/format";
import { ApiError } from "@/services/api";
import * as adminApi from "@/services/adminApi";
import { useAdminPermissions } from "../AdminShell";
import { formatDate, QUOTE_BADGE } from "./quoteUi";
import shared from "../shared.module.css";

export default function AdminQuotesPage() {
  const permissions = useAdminPermissions();
  const [items, setItems] = useState<AdminQuoteSummaryView[] | null>(null);
  const [q, setQ] = useState("");
  const [estado, setEstado] = useState<QuoteStatus | "">("");
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    adminApi
      .listQuotes({ q: q || undefined, estado: estado || undefined, desde: desde || undefined, hasta: hasta || undefined, limit: 50 })
      .then((res) => setItems(res.items))
      .catch((err) => setError(err instanceof ApiError ? err.message : "No se pudieron cargar las cotizaciones."));
  }, [q, estado, desde, hasta]);

  useEffect(() => {
    const timer = setTimeout(load, 250);
    return () => clearTimeout(timer);
  }, [load]);

  return (
    <div>
      <div className={shared.header}>
        <h1 className={shared.title}>Cotizaciones</h1>
        {permissions.includes("settings:read") && (
          <LinkButton href="/admin/cotizaciones/configuracion" variant="outline" size="sm">
            Datos bancarios y vigencia
          </LinkButton>
        )}
      </div>

      <div className={shared.toolbar}>
        <div className={shared.toolbarField}>
          <Input placeholder="Buscar por número, cliente, empresa o correo…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className={shared.toolbarField}>
          <Select value={estado} onChange={(e) => setEstado(e.target.value as QuoteStatus | "")} aria-label="Estado">
            <option value="">Todos los estados</option>
            {QUOTE_STATUSES.map((value) => (
              <option key={value} value={value}>
                {QUOTE_STATUS_LABEL[value]}
              </option>
            ))}
          </Select>
        </div>
        <div className={shared.toolbarField}>
          <Input type="date" aria-label="Desde" value={desde} onChange={(e) => setDesde(e.target.value)} />
        </div>
        <div className={shared.toolbarField}>
          <Input type="date" aria-label="Hasta" value={hasta} onChange={(e) => setHasta(e.target.value)} />
        </div>
      </div>

      {error && <Toast variant="error" message={error} />}
      {!items && !error && <Skeleton style={{ height: 200 }} />}
      {items && items.length === 0 && (
        <div className={shared.tableWrap}>
          <p className={shared.empty}>No hay cotizaciones con esos filtros.</p>
        </div>
      )}

      {items && items.length > 0 && (
        <div className={shared.tableWrap}>
          <table className={shared.table}>
            <thead>
              <tr>
                <th>Número</th>
                <th>Cliente</th>
                <th>Solicitada</th>
                <th>Total</th>
                <th>Vigente hasta</th>
                <th>Estado</th>
                <th>Pedido</th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id}>
                  <td>
                    <Link href={`/admin/cotizaciones/${row.id}`} className={shared.rowLink}>
                      {row.numero}
                    </Link>
                  </td>
                  <td>
                    {row.contactoNombre}
                    {row.contactoEmpresa ? ` · ${row.contactoEmpresa}` : ""}
                  </td>
                  <td>{formatDate(row.createdAt)}</td>
                  <td>
                    {formatCurrency(row.total)}
                    {!row.costoEnvioDefinido && " + envío"}
                  </td>
                  <td>{row.vigenteHasta ? formatDate(row.vigenteHasta) : "—"}</td>
                  <td>
                    <Badge variant={QUOTE_BADGE[row.estado]}>{QUOTE_STATUS_LABEL[row.estado]}</Badge>
                  </td>
                  <td>{row.pedidoNumero ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
