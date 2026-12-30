import { z } from "zod";
import type { Currency, ListingStatus, Operation } from "./enums.js";
import type { Listing } from "./listing.js";
import { formatListingPrice, formatNumber, formatPrice } from "./price.js";
import type { TourCamera } from "./tour-scene.js";

// La página pública de una propiedad (spec F13 §2 y §4, ADR-0047): nace apagada, la enciende el
// corredor, y lo que muestra lo decide `publicListingView`, una función pura que arma la respuesta
// campo por campo (nunca copia la propiedad entera): así `internalNotes`, `unitNumber` y la
// dirección sin `showExactAddress` no pueden salir por descuido.

/** El nombre de la página: minúsculas, números y guiones sueltos entre palabras (`casa-paine-2`). */
export const LISTING_PAGE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const LISTING_PAGE_SLUG_MIN = 3;
export const LISTING_PAGE_SLUG_MAX = 60;

/** Si `slug` sirve como nombre de página (3 a 60 caracteres, `LISTING_PAGE_SLUG_PATTERN`). */
export const isValidPageSlug = (slug: string): boolean =>
  slug.length >= LISTING_PAGE_SLUG_MIN &&
  slug.length <= LISTING_PAGE_SLUG_MAX &&
  LISTING_PAGE_SLUG_PATTERN.test(slug);

/** La ruta pública de la página en el panel (`/p/<nombre>`). */
export const listingPagePath = (slug: string): string => `/p/${slug}`;

/** Radio mínimo de la ubicación aproximada sin `showExactAddress` (D3 del spec F13). */
export const APPROX_AREA_MIN_RADIUS_M = 400;
/** Radio por defecto: «un círculo de unos 500 m» (spec F13 §2). */
export const APPROX_AREA_DEFAULT_RADIUS_M = 500;
/** El radio más grande que se acepta (un círculo de 10 km ya no dice nada de la zona). */
export const APPROX_AREA_MAX_RADIUS_M = 5000;
/** El más chico (solo se muestra así con `showExactAddress`; si no, sube a 400 m). */
export const APPROX_AREA_MIN_INPUT_RADIUS_M = 100;

/** Coordenada redondeada a 3 decimales (unos 110 m), como se guarda y se muestra. */
export const roundCoordinate = (value: number): number => Math.round(value * 1000) / 1000;

/** `page_area`: el centro (ya redondeado) y el radio del círculo, en metros. */
export const listingPageAreaSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radiusM: z.number().int().min(APPROX_AREA_MIN_INPUT_RADIUS_M).max(APPROX_AREA_MAX_RADIUS_M),
});
export type ListingPageArea = z.infer<typeof listingPageAreaSchema>;

/** El enlace de un recorrido 3D externo (Matterport u otro): solo `https://`, hasta 500 caracteres. */
export const LISTING_PAGE_TOUR_URL_MAX = 500;
const TOUR_URL_PATTERN =
  /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?(?:[/?#][^\s<>"'`]*)?$/i;

/** Si `url` sirve como enlace del recorrido 3D (`https://` con un dominio, sin espacios ni comillas). */
export const isValidTourUrl = (url: string): boolean =>
  url.length <= LISTING_PAGE_TOUR_URL_MAX && TOUR_URL_PATTERN.test(url);

/**
 * Las columnas `page_*` de una propiedad (migración 0031). `aerialMediaId` es un video original de
 * la misma propiedad (lo revisa `setListingPage`); `area`, la ubicación aproximada.
 */
export const listingPageSchema = z.object({
  enabled: z.boolean(),
  slug: z.string().nullable(),
  tourUrl: z.string().nullable(),
  aerialMediaId: z.string().nullable(),
  area: listingPageAreaSchema.nullable(),
});
export type ListingPage = z.infer<typeof listingPageSchema>;

/** La página de una propiedad que nunca la tuvo: apagada y sin nada. */
export const EMPTY_LISTING_PAGE: ListingPage = {
  enabled: false,
  slug: null,
  tourUrl: null,
  aerialMediaId: null,
  area: null,
};

/**
 * Estados en que la página dice «Esta propiedad ya no está disponible» sin datos: borrador,
 * cerrada y archivada (spec F13 §2) y, por lo mismo, pausada (decisión del lote 1, spec §7: una
 * propiedad pausada no se está ofreciendo).
 */
export const LISTING_PAGE_UNAVAILABLE_STATUSES: readonly ListingStatus[] = [
  "draft",
  "paused",
  "closed",
  "archived",
];

const OPERATION_WORD: Readonly<Record<Operation, string>> = { sale: "venta", rent: "arriendo" };

/** Texto → palabras en minúsculas sin tildes, separadas por guiones (`Ñuñoa` → `nunoa`). */
function slugWords(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * La base del nombre sugerido (D5): tipo y comuna (`casa-paine`), cortada en palabra completa para
 * dejar lugar al número; `propiedad` si no alcanza para un nombre válido.
 */
export function pageSlugBase(listing: Pick<Listing, "propertyType" | "comuna">): string {
  const words = slugWords([listing.propertyType, listing.comuna].filter(Boolean).join(" "));
  let base = words;
  if (base.length > LISTING_PAGE_SLUG_MAX - 4) {
    base = base.slice(0, LISTING_PAGE_SLUG_MAX - 4).replace(/-[^-]*$/, "");
  }
  return isValidPageSlug(base) ? base : "propiedad";
}

/**
 * El nombre sugerido (D5): la base y, si ya está tomado, la base con `-2`, `-3`… (`taken` son los
 * nombres que empiezan con la base, de toda la instancia).
 */
export function suggestPageSlug(
  listing: Pick<Listing, "propertyType" | "comuna">,
  taken: ReadonlySet<string>,
): string {
  const base = pageSlugBase(listing);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * El número del botón de WhatsApp (`wa.me/<número>`): solo dígitos, con el 56 delante si es un
 * celular chileno de 9 dígitos sin código de país. `null` si no parece un número (menos de 8 o más
 * de 15 dígitos): entonces la página no tiene contacto.
 */
export function whatsappNumber(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const digits = raw.replace(/\D/g, "");
  const withCountry = /^9\d{8}$/.test(digits) ? `56${digits}` : digits;
  return withCountry.length >= 8 && withCountry.length <= 15 ? withCountry : null;
}

/** Atributos que la página muestra, con su etiqueta (los demás nunca salen: lista cerrada). */
const PUBLIC_ATTRIBUTES: ReadonlyArray<{ key: string; label: string; kind: AttributeKind }> = [
  { key: "dormitorios", label: "Dormitorios", kind: "number" },
  { key: "banos", label: "Baños", kind: "number" },
  { key: "sup_util_m2", label: "Superficie útil", kind: "area" },
  { key: "sup_total_m2", label: "Superficie total", kind: "area" },
  { key: "sup_terreno_m2", label: "Superficie de terreno", kind: "area" },
  { key: "estacionamientos", label: "Estacionamientos", kind: "number" },
  { key: "bodegas", label: "Bodegas", kind: "number" },
  { key: "gastos_comunes_clp", label: "Gastos comunes", kind: "clp" },
  { key: "ano_construccion", label: "Año de construcción", kind: "number" },
  { key: "orientacion", label: "Orientación", kind: "text" },
  { key: "amoblado", label: "Amoblado", kind: "boolean" },
  { key: "acepta_mascotas", label: "Acepta mascotas", kind: "boolean" },
  { key: "amenities", label: "Amenities", kind: "list" },
];
type AttributeKind = "number" | "area" | "clp" | "text" | "boolean" | "list";

const TEXT_MAX = 200;

/** El valor de un atributo como se muestra, o `null` si no es del tipo esperado. */
function attributeText(kind: AttributeKind, value: unknown): string | null {
  switch (kind) {
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? formatNumber(value) : null;
    case "area":
      return typeof value === "number" && Number.isFinite(value) && value > 0
        ? `${formatNumber(value)} m²`
        : null;
    case "clp":
      return typeof value === "number" && Number.isFinite(value) && value > 0
        ? formatPrice(value, "CLP")
        : null;
    case "boolean":
      return typeof value === "boolean" ? (value ? "Sí" : "No") : null;
    case "text":
      return typeof value === "string" && value.trim() !== ""
        ? value.trim().slice(0, TEXT_MAX)
        : null;
    case "list": {
      if (!Array.isArray(value)) return null;
      const items = value.filter(
        (item): item is string => typeof item === "string" && item.trim() !== "",
      );
      return items.length === 0
        ? null
        : items
            .map((item) => item.trim())
            .join(", ")
            .slice(0, TEXT_MAX);
    }
  }
}

export type PublicListingAttribute = { key: string; label: string; value: string };

/** El título de la página: `Casa en venta en Paine` (sin tipo, `Propiedad`). */
export function publicListingTitle(
  listing: Pick<Listing, "propertyType" | "operation" | "comuna">,
): string {
  const type = listing.propertyType?.trim() || "Propiedad";
  const operation = listing.operation === null ? "" : ` en ${OPERATION_WORD[listing.operation]}`;
  const comuna = listing.comuna?.trim() ? ` en ${listing.comuna.trim()}` : "";
  return `${type}${operation}${comuna}`;
}

export type PublicListingPhoto = {
  url: string;
  width: number | null;
  height: number | null;
  alt: string;
};

/** Una vista del recorrido 3D propio en la página (spec F13 §4.5): la URL ya firmada. */
export type PublicTourScene = {
  id: string;
  name: string;
  url: string;
  startCamera: TourCamera | null;
  flip: boolean;
};

/** Lo que entrega `GET /public/listings/:slug` (spec F13 §4.2). */
export type PublicListing =
  | { available: false }
  | {
      available: true;
      title: string;
      operation: Operation | null;
      propertyType: string | null;
      price: { amount: number; currency: Currency; formatted: string };
      comuna: string | null;
      region: string | null;
      /** Solo con `showExactAddress`; nunca el número de departamento. */
      address: string | null;
      attributes: PublicListingAttribute[];
      highlights: string | null;
      photos: PublicListingPhoto[];
      tourUrl: string | null;
      /** El recorrido 3D propio (spec F13 §4.5): las vistas listas, en su orden. */
      tour3d: PublicTourScene[];
      aerialVideoUrl: string | null;
      area: { lat: number; lng: number; radiusM: number } | null;
      whatsapp: { number: string; text: string } | null;
    };

export type PublicListingInput = {
  listing: Listing;
  page: ListingPage;
  /** `brokers.whatsapp` del corredor dueño (el único dato del corredor que sale, ADR-0047). */
  brokerWhatsapp: string | null;
  /** Las fotos ya firmadas (la API firma las variantes `pi_4x3`), en el orden en que se muestran. */
  photos: ReadonlyArray<{ url: string; width: number | null; height: number | null }>;
  /** El video aéreo ya firmado, o `null`. */
  aerialVideoUrl: string | null;
  /** Las vistas listas del recorrido 3D, ya firmadas y en su orden (sin el campo, ninguna). */
  tour3d?: readonly PublicTourScene[];
};

/**
 * Qué muestra la página pública (spec F13 §2, ADR-0047): una propiedad en borrador, pausada,
 * cerrada o archivada (o una página apagada) es `{ available: false }` sin ningún otro dato. Si
 * no, los datos públicos campo por campo: el precio con formato chileno, la dirección solo con
 * `showExactAddress` (sin el número de departamento), los atributos de una lista cerrada y la
 * ubicación con el centro a 3 decimales y, sin `showExactAddress`, un radio de al menos 400 m.
 */
export function publicListingView(input: PublicListingInput): PublicListing {
  const { listing, page } = input;
  if (!page.enabled || LISTING_PAGE_UNAVAILABLE_STATUSES.includes(listing.status)) {
    return { available: false };
  }
  const title = publicListingTitle(listing);
  const attributes: PublicListingAttribute[] = [];
  for (const { key, label, kind } of PUBLIC_ATTRIBUTES) {
    if (!Object.hasOwn(listing.attributes, key)) continue;
    const value = attributeText(kind, listing.attributes[key]);
    if (value !== null) attributes.push({ key, label, value });
  }
  const number = whatsappNumber(input.brokerWhatsapp);
  const area =
    page.area === null
      ? null
      : {
          lat: roundCoordinate(page.area.lat),
          lng: roundCoordinate(page.area.lng),
          radiusM: listing.showExactAddress
            ? page.area.radiusM
            : Math.max(page.area.radiusM, APPROX_AREA_MIN_RADIUS_M),
        };
  const address = listing.showExactAddress ? listing.address?.trim() || null : null;
  return {
    available: true,
    title,
    operation: listing.operation,
    propertyType: listing.propertyType,
    price: {
      amount: listing.priceAmount,
      currency: listing.priceCurrency,
      formatted: formatListingPrice(listing),
    },
    comuna: listing.comuna,
    region: listing.region,
    address,
    attributes,
    highlights: listing.highlights?.trim() || null,
    photos: input.photos.map((photo, index) => ({
      url: photo.url,
      width: photo.width,
      height: photo.height,
      alt: `${title}, foto ${index + 1}`,
    })),
    tourUrl: page.tourUrl !== null && isValidTourUrl(page.tourUrl) ? page.tourUrl : null,
    tour3d: (input.tour3d ?? []).map((scene) => ({
      id: scene.id,
      name: scene.name,
      url: scene.url,
      startCamera: scene.startCamera,
      flip: scene.flip,
    })),
    aerialVideoUrl: input.aerialVideoUrl,
    area,
    whatsapp:
      number === null
        ? null
        : {
            number,
            text: `Hola, me interesa la propiedad «${title}»${page.slug === null ? "" : ` (ref. ${page.slug})`}.`,
          },
  };
}
