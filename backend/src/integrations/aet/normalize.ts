/// Normalización de todo texto que llega del ERP: trim + espacios múltiples
/// (incluye tabs y saltos de línea) colapsados a uno. Se aplica aunque el
/// proveedor ya lo corrija: en el ambiente de pruebas unos 2,000 nombres
/// todavía traen espacios dobles o al final.
export function cleanText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

/// Igual que `cleanText`, pero "" se vuelve null (campo ausente).
export function cleanOptional(value: unknown): string | null {
  const text = cleanText(value);
  return text === "" ? null : text;
}
