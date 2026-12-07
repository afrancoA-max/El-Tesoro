export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
export const SITE_NAME = "Almacén El Tesoro";

// Redes oficiales de la tienda (las mismas que enlaza almaceneltesoro-aetcorp.com/ventas).
export const SOCIAL_LINKS = [
  { red: "instagram", nombre: "Instagram", url: "https://www.instagram.com/almaceneltesoro8/" },
  { red: "facebook", nombre: "Facebook", url: "https://www.facebook.com/almaceneltesorogt/" },
  { red: "tiktok", nombre: "TikTok", url: "https://www.tiktok.com/@almaceneltesoro" },
] as const;

// WhatsApp de ventas: el mismo número del botón "Cotizar por WhatsApp" de
// almaceneltesoro-aetcorp.com/ventas. Con código de país (502), sin "+" ni
// espacios, como lo pide wa.me.
export const WHATSAPP_NUMBER = "50255102214";

export function whatsappUrl(mensaje: string): string {
  return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(mensaje)}`;
}
