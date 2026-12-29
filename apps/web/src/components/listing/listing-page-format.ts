// F13: lo que la página pública y su bloque del panel calculan sin React, en un `.ts` aparte
// porque un archivo de componente solo exporta componentes.

/** `-33.812, -70.735` → `{ lat, lng }`; `null` si no son dos números separados por coma. */
export function parseLatLng(text: string): { lat: number; lng: number } | null {
  const parts = text.split(",").map((part) => part.trim());
  if (parts.length !== 2 || parts.some((part) => part === "")) return null;
  const [lat, lng] = parts.map(Number);
  return lat !== undefined && lng !== undefined && Number.isFinite(lat) && Number.isFinite(lng)
    ? { lat, lng }
    : null;
}

/** `56911112222` → `+56 9 1111 2222`; otro número, con el `+` delante. */
export function displayWhatsapp(number: string): string {
  const chile = /^569(\d{4})(\d{4})$/.exec(number);
  return chile ? `+56 9 ${chile[1]} ${chile[2]}` : `+${number}`;
}

/** El enlace de WhatsApp con el mensaje que nombra la propiedad (lo arma la API). */
export const whatsappLink = ({ number, text }: { number: string; text: string }): string =>
  `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
