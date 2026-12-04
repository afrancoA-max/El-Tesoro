import type { BankAccount, QuoteSettingsView } from "@el-tesoro/shared";
import { prisma } from "../config/prisma";
import { logger } from "../config/logger";

// Módulo 10 — ajustes de cotización editables desde el panel (decisión del
// 2026-12-04: los datos bancarios viven en `settings`, no en variables de
// entorno, para poder cambiarlos sin desplegar). Mismo patrón clave/valor
// que paymentConfig.service.ts.
const VIGENCIA_KEY = "cotizacion_vigencia_dias";
const CUENTAS_KEY = "cotizacion_cuentas_bancarias";
const INSTRUCCIONES_KEY = "cotizacion_instrucciones_pago";

/// Decisión del cliente (2026-12-04): 8 días por defecto (el plan proponía 15).
export const DEFAULT_QUOTE_VALIDITY_DAYS = 8;

export async function getQuoteSettings(): Promise<QuoteSettingsView> {
  const rows = await prisma.setting.findMany({ where: { clave: { in: [VIGENCIA_KEY, CUENTAS_KEY, INSTRUCCIONES_KEY] } } });
  const byKey = new Map(rows.map((row) => [row.clave, row.valor]));

  const vigencia = Number(byKey.get(VIGENCIA_KEY));
  let cuentas: BankAccount[] = [];
  const rawCuentas = byKey.get(CUENTAS_KEY);
  if (rawCuentas) {
    try {
      const parsed = JSON.parse(rawCuentas) as unknown;
      if (Array.isArray(parsed)) cuentas = parsed as BankAccount[];
    } catch (error) {
      logger.error({ err: error }, "El ajuste de cuentas bancarias de cotización no es JSON válido.");
    }
  }

  return {
    vigenciaDiasPorDefecto: Number.isInteger(vigencia) && vigencia > 0 ? vigencia : DEFAULT_QUOTE_VALIDITY_DAYS,
    cuentasBancarias: cuentas,
    instruccionesPago: byKey.get(INSTRUCCIONES_KEY) ?? "",
  };
}

export async function updateQuoteSettings(input: QuoteSettingsView): Promise<QuoteSettingsView> {
  const pares: [string, string][] = [
    [VIGENCIA_KEY, String(input.vigenciaDiasPorDefecto)],
    [CUENTAS_KEY, JSON.stringify(input.cuentasBancarias)],
    [INSTRUCCIONES_KEY, input.instruccionesPago],
  ];
  await prisma.$transaction(
    pares.map(([clave, valor]) => prisma.setting.upsert({ where: { clave }, create: { clave, valor }, update: { valor } })),
  );
  return getQuoteSettings();
}
