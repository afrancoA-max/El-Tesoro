"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { BankAccount, QuoteSettingsView } from "@el-tesoro/shared";
import { Button, Input, Skeleton, Textarea, Toast } from "@/components/ui";
import { ApiError } from "@/services/api";
import * as adminApi from "@/services/adminApi";
import { useAdminPermissions } from "../../AdminShell";
import shared from "../../shared.module.css";

// Módulo 10 — datos bancarios del PDF y vigencia por defecto (decisión del
// 2026-12-04: editables desde el panel, no en variables de entorno).

const emptyAccount: BankAccount = { banco: "", tipoCuenta: "Monetaria", numeroCuenta: "", nombreCuenta: "" };

export default function QuoteSettingsPage() {
  const canWrite = useAdminPermissions().includes("settings:write");
  const [settings, setSettings] = useState<QuoteSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    adminApi
      .getQuoteSettings()
      .then(setSettings)
      .catch((err) => setError(err instanceof ApiError ? err.message : "No se pudieron cargar los ajustes."));
  }, []);

  if (!settings) return error ? <Toast variant="error" message={error} /> : <Skeleton style={{ height: 240 }} />;

  function patchAccount(index: number, patch: Partial<BankAccount>) {
    setSettings((s) => s && { ...s, cuentasBancarias: s.cuentasBancarias.map((c, i) => (i === index ? { ...c, ...patch } : c)) });
  }

  async function handleSave() {
    if (!settings) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      setSettings(await adminApi.updateQuoteSettings(settings));
      setMessage("Ajustes guardados. Las próximas cotizaciones y PDFs ya los usan.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron guardar los ajustes.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Link href="/admin/cotizaciones" className={shared.backLink}>
        ← Volver a cotizaciones
      </Link>
      <div className={shared.header}>
        <h1 className={shared.title}>Ajustes de cotizaciones</h1>
      </div>
      {message && <Toast variant="success" message={message} />}
      {error && <Toast variant="error" message={error} />}

      <div className={shared.section}>
        <h2 className={shared.sectionTitle}>Vigencia por defecto</h2>
        <div className={shared.form}>
          <Input
            label="Días de vigencia para cotizaciones nuevas"
            type="number"
            min={1}
            max={90}
            disabled={!canWrite}
            value={settings.vigenciaDiasPorDefecto}
            onChange={(e) => setSettings({ ...settings, vigenciaDiasPorDefecto: Number(e.target.value) })}
            helpText="Cada cotización se puede ajustar individualmente antes de enviarla."
          />
        </div>
      </div>

      <div className={shared.section}>
        <h2 className={shared.sectionTitle}>Cuentas para transferencia o depósito (salen en el PDF)</h2>
        {settings.cuentasBancarias.length === 0 && <p className={shared.empty}>Todavía no hay cuentas: el PDF dirá que el equipo compartirá los datos.</p>}
        {settings.cuentasBancarias.map((cuenta, index) => (
          <div key={index} className={shared.formRow} style={{ marginBottom: "1rem", flexWrap: "wrap", alignItems: "flex-end" }}>
            <Input label="Banco" disabled={!canWrite} value={cuenta.banco} onChange={(e) => patchAccount(index, { banco: e.target.value })} />
            <Input label="Tipo de cuenta" disabled={!canWrite} value={cuenta.tipoCuenta} onChange={(e) => patchAccount(index, { tipoCuenta: e.target.value })} />
            <Input label="Número de cuenta" disabled={!canWrite} value={cuenta.numeroCuenta} onChange={(e) => patchAccount(index, { numeroCuenta: e.target.value })} />
            <Input label="A nombre de" disabled={!canWrite} value={cuenta.nombreCuenta} onChange={(e) => patchAccount(index, { nombreCuenta: e.target.value })} />
            {canWrite && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSettings({ ...settings, cuentasBancarias: settings.cuentasBancarias.filter((_, i) => i !== index) })}
              >
                Quitar
              </Button>
            )}
          </div>
        ))}
        {canWrite && settings.cuentasBancarias.length < 6 && (
          <Button variant="outline" size="sm" onClick={() => setSettings({ ...settings, cuentasBancarias: [...settings.cuentasBancarias, { ...emptyAccount }] })}>
            Agregar cuenta
          </Button>
        )}
        <div className={shared.form} style={{ marginTop: "1.5rem" }}>
          <Textarea
            label="Instrucciones de pago (opcional)"
            rows={3}
            disabled={!canWrite}
            value={settings.instruccionesPago}
            onChange={(e) => setSettings({ ...settings, instruccionesPago: e.target.value })}
            placeholder="Ej.: Envía tu boleta por WhatsApp al 5555-5555 indicando tu número de cotización."
          />
        </div>
      </div>

      {canWrite && (
        <div className={shared.actions}>
          <Button onClick={handleSave} disabled={busy}>
            {busy ? "Guardando…" : "Guardar ajustes"}
          </Button>
        </div>
      )}
    </div>
  );
}
