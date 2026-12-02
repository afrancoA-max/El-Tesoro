import { cleanText } from "../../integrations/aet/normalize";

// `specifications.atributos_tecnicos` del ERP es texto libre "CLAVE: valor"
// separado por \r\n, ej. "MEDIDA: 16 CMS\r\nCAPACIDAD: 3 LITROS\r\nUNI.
// EMPAQUE: 18 UNIDADES\r\nMATERIAL: PELTRE". En pruebas solo 175 productos
// lo traen, con las claves MEDIDA, CAPACIDAD, UNI. EMPAQUE y MATERIAL; a
// veces el valor viene vacío ("UNI. EMPAQUE: ") o sin espacio tras los dos
// puntos ("CAPACIDAD:16 latas").

export interface ParsedAtributos {
  /// Texto original (solo trim), para no perder nada.
  texto: string;
  /// CLAVE (mayúsculas, espacios normalizados) → valor, sin valores vacíos.
  valores: Record<string, string>;
  /// Líneas no vacías que no tienen "CLAVE:".
  lineasSinClave: string[];
}

export function parseAtributosTecnicos(raw: string | null | undefined): ParsedAtributos | null {
  const texto = (raw ?? "").trim();
  if (!texto) return null;

  const valores: Record<string, string> = {};
  const lineasSinClave: string[] = [];

  for (const line of texto.split(/\r\n|\r|\n/)) {
    const clean = cleanText(line);
    if (!clean) continue;
    const colon = clean.indexOf(":");
    if (colon <= 0) {
      lineasSinClave.push(clean);
      continue;
    }
    const key = cleanText(clean.slice(0, colon)).toUpperCase();
    const value = cleanText(clean.slice(colon + 1));
    if (!value) continue;
    // Clave repetida: se concatenan en vez de perder una.
    valores[key] = valores[key] ? `${valores[key]}; ${value}` : value;
  }

  return { texto, valores, lineasSinClave };
}

const KNOWN_LABELS: Record<string, string> = {
  MEDIDA: "Medida",
  MEDIDAS: "Medida",
  CAPACIDAD: "Capacidad",
  "UNI. EMPAQUE": "Unidades por empaque",
  "UNI EMPAQUE": "Unidades por empaque",
  MATERIAL: "Material",
  COLOR: "Color",
};

/// Etiqueta visible para una clave del ERP ("UNI. EMPAQUE" → "Unidades por
/// empaque"; desconocidas → "Primera letra en mayúscula").
export function labelForAtributo(key: string): string {
  const known = KNOWN_LABELS[key];
  if (known) return known;
  const lower = key.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}
