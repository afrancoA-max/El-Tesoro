// Logos de marca para la sección "Nuestras marcas" del home.
//
// Los archivos viven en public/marcas/<clave>.jpg y salen del carrusel de
// marcas del sitio actual de la tienda (almaceneltesoro-aetcorp.com/ventas),
// reducidos a 320 px. La marca de cada producto viene del ERP como texto
// libre, así que se normaliza (mayúsculas, sin espacios sobrantes, sin
// acentos) antes de buscarla. Una marca sin logo aquí se sigue mostrando con
// su nombre en una placa neutra: nunca se inventa un logo.
const LOGOS: Record<string, string> = {
  ALDURA: "aldura",
  ALINTER: "alinter",
  ALSASA: "alsasa",
  ALUS: "alus",
  "BLACK&DECKER": "black-decker",
  "BLACK & DECKER": "black-decker",
  "BLACK+DECKER": "black-decker",
  "BLACK DECKER": "black-decker",
  CINSA: "cinsa",
  CORONA: "corona",
  CRISA: "crisa",
  CRISTAR: "cristar",
  DIAMANTINA: "diamantina",
  EKCO: "ekco",
  EXCALIBUR: "excalibur",
  FULGOR: "fulgor",
  GLASSIA: "glassia",
  GUATEPLAST: "guateplast",
  JAGUAR: "jaguar",
  "ALUMINIOS JAGUAR": "jaguar",
  LIBBEY: "libbey",
  LUCA: "luca",
  MARGARITA: "margarita",
  "PRODUCTOS MARGARITA": "margarita",
  MAYA: "maya",
  MAYFAIR: "mayfair",
  MEGA: "mega",
  NADIR: "nadir",
  NAVIA: "navia",
  NORPRO: "norpro",
  OSTER: "oster",
  PASABACHE: "pasabache",
  PASABAHCE: "pasabache",
  PELTRUM: "peltrum",
  PICCA: "picca",
  ROCHEDO: "rochedo",
  TAURUS: "taurus",
  TUXTON: "tuxton",
  UMCO: "umco",
  VICRILA: "vicrila",
  VICTORIA: "victoria",
  VOLCAN: "volcan",
  WHIRLPOOL: "whirlpool",
  WINCO: "winco",
};

function normalize(brand: string): string {
  return brand
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

export function brandLogo(brand: string): string | null {
  const key = LOGOS[normalize(brand)];
  return key ? `/marcas/${key}.jpg` : null;
}
