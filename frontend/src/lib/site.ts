export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
export const SITE_NAME = "Almacén El Tesoro";

// Redes oficiales de la tienda (las mismas que enlaza almaceneltesoro-aetcorp.com/ventas).
export const SOCIAL_LINKS = [
  { red: "instagram", nombre: "Instagram", url: "https://www.instagram.com/almaceneltesoro8/" },
  { red: "facebook", nombre: "Facebook", url: "https://www.facebook.com/almaceneltesorogt/" },
  { red: "tiktok", nombre: "TikTok", url: "https://www.tiktok.com/@almaceneltesoro" },
] as const;
