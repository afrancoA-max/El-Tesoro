"use client";

import { useEffect, useState } from "react";
import { fetchCheckoutConfig } from "@/services/checkoutApi";

/// Interruptor `pagos_en_linea_habilitado` (Módulo 07). `null` mientras
/// carga; si la consulta falla se asume `false` — el estado real del
/// lanzamiento (solo cotización), nunca ofrecer "Pagar" sin pasarela.
export function useOnlinePaymentsEnabled(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    fetchCheckoutConfig()
      .then((config) => alive && setEnabled(config.pagosEnLineaHabilitado))
      .catch(() => alive && setEnabled(false));
    return () => {
      alive = false;
    };
  }, []);
  return enabled;
}
